import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from '../src/index.ts';
import { classifySourceUrl } from '../src/extract-source-map.ts';
import { extractTier2Media } from '../src/extract-tier2-media.ts';
import { findMirrorFallbackForSource, isKnownMirrorHost, matchMirrorSourceUrl } from '../src/shared/mirror-sources.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-egs-mirror-key';
const CANONICAL_13255 = 'https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=13255';

function setup(t, upstream) {
  const calls = [], pending = [], cache = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u, init });
    return upstream(u, init);
  });
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        match: async key => cache.get(key)?.clone(),
        put: async (key, response) => { cache.set(key, response.clone()); },
      },
    },
  });
  t.after(() => {
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  const call = async (path, { origin = SITE, env = {} } = {}) => {
    const mergedEnv = { CATALOG_EDGE_API_KEYS: TEST_API_KEY, ...env };
    const res = await worker.fetch(new Request(BASE + path, {
      method: 'GET',
      headers: { origin, authorization: `Bearer ${TEST_API_KEY}` },
    }), mergedEnv, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending.splice(0));
    return res;
  };
  return { call, calls, cache };
}

function egsHtml({
  titleTag = 'WHITE ALBUM2 -introductory chapter- - ErogameScape -エロゲー批評空間-',
  gameTitle = '<a href="game.php?game=13255">WHITE ALBUM2</a>',
  brandRow = '<th>ブランド</th><td><a href="brand.php?brand=1">Leaf</a></td>',
  selldayRow = '<th>発売日</th><td><a href="sellday.php?sellday=2010-03-26">2010-03-26</a></td>',
  imagesHtml = '<div id="main_image"><img src="/img/13255.jpg"></div><img src="http://pics.dmm.co.jp/mono/game/wa2.jpg">',
} = {}) {
  return `<!doctype html><html><head><title>${titleTag}</title></head><body>` +
    `<div id="game_title">${gameTitle}</div>` +
    `<table><tr id="brand">${brandRow}</tr><tr id="sellday">${selldayRow}</tr></table>` +
    `${imagesHtml}</body></html>`;
}

test('classifySourceUrl maps koko.kyara.top mirror URLs to canonical erogamescape without leaking mirror canonicalUrl', () => {
  for (const rawUrl of [
    'https://koko.kyara.top/game.php?game=13255',
    'http://koko.kyara.top/game.php?game=13255&extra=ignored',
  ]) {
    const meta = classifySourceUrl(rawUrl);
    assert.equal(meta.namespace, 'erogamescape');
    assert.equal(meta.externalId, '13255');
    assert.equal(meta.canonicalUrl, CANONICAL_13255);
    assert.equal(meta.url, CANONICAL_13255);
    assert.equal(meta.mediaTypeHint, 'game');
    assert.equal(meta.subtypeHint, 'visual_novel');
    assert.equal(meta.isAdultNamespace, true);
    assert.equal(meta.verified, true);
    assert.equal(meta.isMirror, true);
  }

  const official = classifySourceUrl(CANONICAL_13255);
  assert.equal(official.namespace, 'erogamescape');
  assert.equal(official.isMirror, undefined);

  const nonGameMirror = classifySourceUrl('https://koko.kyara.top/brand.php?brand=1');
  assert.equal(nonGameMirror.namespace, 'web');
  assert.equal(nonGameMirror.verified, false);
});

test('direct koko.kyara.top URL extracts canonical erogamescape:13255, prefers external image host, and signs catalogSig', async t => {
  const secret = 'egs-hmac-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret };
  const now = 1_900_000_000_000;
  t.mock.method(Date, 'now', () => now);

  const { call, calls } = setup(t, (url) => {
    assert.equal(url.href, 'https://koko.kyara.top/game.php?game=13255');
    return new Response(egsHtml(), { headers: { 'content-type': 'text/html; charset=utf-8' } });
  });

  const res = await call('/v1/extract?url=' + encodeURIComponent('http://koko.kyara.top/game.php?game=13255'), { env });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.tier, 2);
  assert.equal(calls.length, 1);
  assert.equal(body.source.namespace, 'erogamescape');
  assert.equal(body.source.externalId, '13255');
  assert.equal(body.source.url, CANONICAL_13255);
  assert.equal(body.source.canonicalUrl, CANONICAL_13255);
  assert.equal(body.candidate.namespace, 'erogamescape');
  assert.equal(body.candidate.externalId, '13255');
  assert.equal(body.candidate.canonicalUrl, CANONICAL_13255);
  assert.equal(body.candidate.title, 'WHITE ALBUM2');
  assert.equal(body.candidate.creator, 'Leaf');
  assert.equal(body.candidate.releaseYear, 2010);
  assert.equal(body.candidate.coverUrl, 'https://pics.dmm.co.jp/mono/game/wa2.jpg');
  assert.equal(body.candidate.isNsfw, true);

  const expiry = Math.floor(now / 1000) + 600;
  assert.equal(body.candidate.catalogSig, expiry + '.' + createHmac('sha256', secret).update(JSON.stringify([
    expiry, 'erogamescape', '13255', CANONICAL_13255, 'WHITE ALBUM2', [['ja', ['WHITE ALBUM2']]],
    'game', 'visual_novel', 'Leaf', 2010, true,
  ])).digest('base64url'));
});

test('official erogamescape falls back to koko.kyara.top on timeout, network error, and HTTP 5xx (not 404)', async t => {
  const secret = 'egs-fallback-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret };
  let mode = 'timeout';

  const { call, calls, cache } = setup(t, (url, init) => {
    if (url.hostname === 'erogamescape.dyndns.org') {
      assert.ok(init?.signal instanceof AbortSignal);
      if (mode === 'timeout') {
        return Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      }
      if (mode === 'network') {
        return Promise.reject(new TypeError('fetch failed'));
      }
      if (mode === '502') {
        return new Response('Bad Gateway', { status: 502 });
      }
      if (mode === '404') {
        return new Response('Not Found', { status: 404 });
      }
    }
    if (url.hostname === 'koko.kyara.top') {
      assert.equal(url.href, 'https://koko.kyara.top/game.php?game=13255');
      return new Response(egsHtml({
        imagesHtml: '<div id="main_image"><img src="/covers/13255.jpg"></div>',
        brandRow: '<td>ブランド</td><td><a>Makura</a></td>',
      }), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  });

  for (const currentMode of ['timeout', 'network', '502']) {
    mode = currentMode;
    cache.clear();
    const res = await (await call('/v1/extract?url=' + encodeURIComponent(CANONICAL_13255), { env })).json();
    assert.equal(res.ok, true, `Expected fallback ok for mode=${currentMode}`);
    assert.equal(res.tier, 2);
    assert.equal(res.source.canonicalUrl, CANONICAL_13255);
    assert.equal(res.source.url, CANONICAL_13255);
    assert.equal(res.candidate.namespace, 'erogamescape');
    assert.equal(res.candidate.externalId, '13255');
    assert.equal(res.candidate.canonicalUrl, CANONICAL_13255);
    assert.equal(res.candidate.creator, 'Makura');
    assert.equal(res.candidate.coverUrl, 'https://koko.kyara.top/covers/13255.jpg');
    assert.equal(res.candidate.isNsfw, true);
    assert.ok(res.candidate.catalogSig);
  }
  assert.equal(calls.length, 6);

  mode = '404';
  cache.clear();
  const nf = await (await call('/v1/extract?url=' + encodeURIComponent(CANONICAL_13255), { env })).json();
  assert.equal(nf.ok, false);
  assert.equal(nf.status, 'not_found');
  assert.equal(calls.length, 7);
});

test('anti-hijack mirror guard rejects mirror HTML missing ErogameScape in <title> without Tier 3 fallback', async t => {
  const hijackedHtml = '<html><head><title>Casino Promo</title><meta property="og:title" content="Hijacked Title"></head>' +
    '<body><div id="game_title">Spoofed Game</div></body></html>';

  const { call, cache } = setup(t, (url) => {
    if (url.hostname === 'erogamescape.dyndns.org') {
      return new Response('Upstream error', { status: 503 });
    }
    if (url.hostname === 'koko.kyara.top') {
      return new Response(hijackedHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  });

  const direct = await (await call('/v1/extract?url=' + encodeURIComponent('https://koko.kyara.top/game.php?game=13255'))).json();
  assert.equal(direct.ok, false);
  assert.equal(direct.status, 'error');
  assert.equal(direct.reason, 'mirror_verification_failed');
  assert.equal(direct.candidate, undefined);
  assert.equal(direct.source.canonicalUrl, CANONICAL_13255);

  cache.clear();
  const viaFallback = await (await call('/v1/extract?url=' + encodeURIComponent(CANONICAL_13255))).json();
  assert.equal(viaFallback.ok, false);
  assert.equal(viaFallback.status, 'error');
  assert.equal(viaFallback.reason, 'mirror_verification_failed');
  assert.equal(viaFallback.candidate, undefined);

  const meta = classifySourceUrl('https://koko.kyara.top/game.php?game=13255');
  assert.equal(extractTier2Media(meta, hijackedHtml, 'https://koko.kyara.top/game.php?game=13255'), null);
});

test('shared declarative mirror registry handles trailing-dot hosts, rejects credentials, and supplies fallback', () => {
  assert.equal(isKnownMirrorHost('koko.kyara.top.'), true);
  assert.equal(isKnownMirrorHost('https://user:pass@koko.kyara.top/game.php?game=13255'), false);
  const matched = matchMirrorSourceUrl('https://koko.kyara.top./game.php?game=13255');
  assert.equal(matched?.canonicalUrl, CANONICAL_13255);
  assert.equal(matched?.namespace, 'erogamescape');
  assert.equal(matched?.externalId, '13255');
  assert.equal(findMirrorFallbackForSource('erogamescape', '13255')?.mirrorFetchUrl, 'https://koko.kyara.top/game.php?game=13255');

  const meta = classifySourceUrl('https://koko.kyara.top./game.php?game=13255');
  assert.equal(meta.canonicalUrl, CANONICAL_13255);
  assert.equal(meta.isMirror, true);
});

test('extractErogamescape parses real <h2 id="game_title"> cleanly without leaking (brand) (date) from #soft-title', () => {
  const realShapeHtml = `<!doctype html><html><head><title>
    WHITE ALBUM2 ～closing chapter～    ErogameScape -エロゲー批評空間-
  </title></head><body>
    <h2 id="game_title" class="bottom-margin">
      <a href="https://leaf.aquaplus.jp/product/wa2cc/">WHITE ALBUM2 ～closing chapter～</a>
    </h2>
    <div id="soft-title">
      <span class="bold">WHITE ALBUM2 ～closing chapter～</span> (<a href="brand.php?brand=316">Leaf</a>) (<a href="toukei_hatubaibi_month.php?year=2011#2011-12-22">2011-12-22</a>)
    </div>
    <table><tr id="brand"><th>ブランド</th><td><a href="brand.php?brand=316">Leaf</a></td></tr>
    <tr id="sellday"><th>発売日</th><td><a href="sellday.php?sellday=2011-12-22">2011-12-22</a></td></tr></table>
  </body></html>`;
  const meta = classifySourceUrl('https://koko.kyara.top/game.php?game=13255');
  const candidate = extractTier2Media(meta, realShapeHtml, 'https://koko.kyara.top/game.php?game=13255');
  assert.equal(candidate?.title, 'WHITE ALBUM2 ～closing chapter～');
  assert.equal(candidate?.creator, 'Leaf');
  assert.equal(candidate?.releaseYear, 2011);
  assert.equal(candidate?.subtype, 'visual_novel');
});
