import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-extract-static-key';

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
  const call = async (path, { origin = SITE, method = 'GET', env = {}, headers = {}, body, auth = TEST_API_KEY } = {}) => {
    const mergedEnv = { CATALOG_EDGE_API_KEYS: TEST_API_KEY, ...env };
    const authHeaders = auth ? { authorization: `Bearer ${auth}` } : {};
    const res = await worker.fetch(new Request(BASE + path, {
      method,
      headers: { ...(origin !== null ? { origin } : {}), ...authHeaders, ...headers },
      ...(body !== undefined ? { body } : {}),
    }), mergedEnv, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending.splice(0));
    return res;
  };
  return { call, calls, cache };
}

function bytesFrom(parts) {
  const enc = new TextEncoder();
  const bufs = parts.map(p => typeof p === 'string' ? enc.encode(p) : Uint8Array.from(p));
  const out = new Uint8Array(bufs.reduce((s, b) => s + b.byteLength, 0));
  let off = 0;
  for (const b of bufs) { out.set(b, off); off += b.byteLength; }
  return out;
}

test('extract CORS preflight and SSRF defenses block private IPs, redirects, loops, and oversized bodies', async t => {
  let hop = 0;
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'redirect-ssrf.example') {
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
    }
    if (url.hostname === 'loop.example') {
      hop++;
      return new Response(null, { status: 302, headers: { location: `https://loop.example/step-${hop}` } });
    }
    if (url.hostname === 'huge.example') {
      return new Response('x'.repeat(1_536_100), { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response('<html><title>Should Not Reach</title></html>');
  });

  const okPre = await call('/v1/extract', {
    method: 'OPTIONS',
    headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'Accept, Content-Type' },
  });
  assert.equal(okPre.status, 204);
  assert.equal(okPre.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');

  assert.equal((await call('/v1/extract', {
    method: 'OPTIONS',
    headers: { 'access-control-request-method': 'DELETE' },
  })).status, 403);

  assert.equal((await call('/v1/extract', { method: 'DELETE' })).status, 405);

  const blockedUrls = [
    'http://localhost/admin',
    'http://127.0.0.1:8080/secret',
    'http://10.0.0.1/internal',
    'http://172.16.5.4/internal',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/',
    'http://[::1]/',
    'http://[fd00::1]/',
    'http://metadata.internal/',
    'http://user:pass@example.com/',
    'https://example.com:8443/work',
    'http://0x7f000001/',
    'http://2130706433/',
    'http://0177.0.0.1/',
    'ftp://example.com/file',
  ];
  for (const target of blockedUrls) {
    const res = await call(`/v1/extract?url=${encodeURIComponent(target)}`);
    assert.equal(res.status, 400, `Expected 400 for ${target}`);
    assert.equal((await res.json()).reason, 'invalid_url');
  }
  assert.equal(calls.length, 0);

  const redirSsrf = await call('/v1/extract?url=' + encodeURIComponent('https://redirect-ssrf.example/page'));
  assert.equal(redirSsrf.status, 400);
  assert.equal((await redirSsrf.json()).reason, 'blocked_redirect');

  const loopRes = await call('/v1/extract', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://loop.example/start' }),
  });
  assert.equal(loopRes.status, 400);
  assert.equal((await loopRes.json()).reason, 'too_many_redirects');

  const hugeRes = await call('/v1/extract?url=' + encodeURIComponent('https://huge.example/page'));
  assert.equal(hugeRes.status, 413);
  assert.equal((await hugeRes.json()).reason, 'body_too_large');
});

test('challenge_blocked detection never emits WAF/Cloudflare/login-wall titles and never caches errors', async t => {
  const { call, calls, cache } = setup(t, (url) => {
    if (url.pathname === '/cf-header') {
      return new Response('<html><title>Real Page?</title></html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    }
    if (url.pathname === '/cf-moment') {
      return new Response('<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>', { status: 403 });
    }
    if (url.pathname === '/access-denied') {
      return new Response('<html><head><title>Access Denied</title></head><body>403 Forbidden</body></html>', { status: 403 });
    }
    if (url.pathname === '/douban-sec') {
      return new Response('<html><title>请完成安全验证</title><script src="https://sec.douban.com/check.js"></script></html>', { status: 200 });
    }
    if (url.pathname === '/books-403') {
      return new Response('<html><title>欢迎光临博客来</title></html>', { status: 403 });
    }
    return new Response('Not found', { status: 404 });
  });

  for (const path of ['/cf-header', '/cf-moment', '/access-denied', '/douban-sec', '/books-403']) {
    const target = 'https://blocked.example' + path;
    const res = await call('/v1/extract?url=' + encodeURIComponent(target));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.status, 'challenge_blocked');
    assert.equal(body.candidate, undefined);
  }
  const cacheEntry = cache.get(BASE + '/__catalog-cache/v6/extract?url=' + encodeURIComponent('https://blocked.example/cf-moment') + '&locale=zh-CN');
  assert.equal(cacheEntry, undefined);

  const retry = await (await call('/v1/extract?url=' + encodeURIComponent('https://blocked.example/cf-moment'))).json();
  assert.equal(retry.status, 'challenge_blocked');
  assert.equal(retry.cached, false);
  assert.equal(calls.length, 6);
});

test('decoding GB18030/GBK/EUC-JP/Shift_JIS works cleanly for jjwxc, wenku8, and getchu', async t => {
  const { call } = setup(t, (url) => {
    if (url.hostname === 'www.jjwxc.net') {
      const htmlBytes = bytesFrom([
        '<html><head><meta charset="gb2312"><title>',
        [0xA1, 0xB6, 0xBD, 0xFA, 0xBD, 0xAD, 0xB2, 0xE2, 0xCA, 0xD4, 0xA1, 0xB7],
        '</title></head><body><span itemprop="author">AuthJ</span><img class="noveldefaultimage" src="//img.jjwxc.net/cov.jpg"></body></html>',
      ]);
      return new Response(htmlBytes, { headers: { 'content-type': 'text/html; charset=gb18030' } });
    }
    if (url.hostname === 'www.wenku8.net') {
      const htmlBytes = bytesFrom([
        '<html><head><title>',
        [0xBD, 0xFA, 0xBD, 0xAD, 0xB2, 0xE2, 0xCA, 0xD4],
        ' - Wenku8</title></head><body>',
        [0xD0, 0xA1, 0xCB, 0xB5, 0xD7, 0xF7, 0xD5, 0xDF, 0xA3, 0xBA],
        'WriterA<img src="http://img.wenku8.com/image/1/100/100s.jpg"></body></html>',
      ]);
      return new Response(htmlBytes, { headers: { 'content-type': 'text/html' } });
    }
    if (url.hostname === 'www.getchu.com') {
      const htmlBytes = bytesFrom([
        '<html><head><meta http-equiv="Content-Type" content="text/html; charset=EUC-JP"></head><body><h1 id="soft-title">',
        [0xA5, 0xC6, 0xA5, 0xB9, 0xA5, 0xC8],
        ' <span>(Brand)</span></h1><a id="brandsite">Key</a><div>',
        [0xC8, 0xAF, 0xC7, 0xE4, 0xC6, 0xFC],
        ': 2004/04/28</div><img src="/brandnew/12345/c12345package.jpg"></body></html>',
      ]);
      return new Response(htmlBytes, { headers: { 'content-type': 'text/html' } });
    }
    if (url.hostname === 'sjis.example') {
      const htmlBytes = bytesFrom([
        '<html><head><meta charset="shift_jis"><title>',
        [0x83, 0x65, 0x83, 0x58, 0x83, 0x67],
        '</title></head></html>',
      ]);
      return new Response(htmlBytes, { headers: { 'content-type': 'text/html' } });
    }
    throw new Error('unexpected host: ' + url.hostname);
  });

  const jj = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.jjwxc.net/onebook.php?novelid=42'))).json();
  assert.equal(jj.candidate.namespace, 'jjwxc');
  assert.equal(jj.candidate.title, '晋江测试');
  assert.equal(jj.candidate.creator, 'AuthJ');
  assert.equal(jj.candidate.coverUrl, 'https://img.jjwxc.net/cov.jpg');
  assert.equal(jj.candidate.isNsfw, false);

  const w8 = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.wenku8.net/book/100.htm'))).json();
  assert.equal(w8.candidate.namespace, 'wenku8');
  assert.equal(w8.candidate.title, '晋江测试');
  assert.equal(w8.candidate.creator, 'WriterA');
  assert.equal(w8.candidate.coverUrl, 'https://img.wenku8.com/image/1/100/100s.jpg');
  assert.equal(w8.candidate.subtype, 'light_novel');

  const gc = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.getchu.com/soft.phtml?id=12345'))).json();
  assert.equal(gc.candidate.namespace, 'getchu');
  assert.equal(gc.candidate.title, 'テスト');
  assert.equal(gc.candidate.creator, 'Key');
  assert.equal(gc.candidate.releaseYear, 2004);
  assert.equal(gc.candidate.coverUrl, 'https://www.getchu.com/brandnew/12345/c12345package.jpg');
  assert.equal(gc.candidate.isNsfw, true);

  const sj = await (await call('/v1/extract?url=' + encodeURIComponent('https://sjis.example/work'))).json();
  assert.equal(sj.candidate.title, 'テスト');
});

test('site extractors (erogamescape, 2dfan, fanqie, novelpia, ao3, kakuyomu, ndl, xiaoyuzhou, bandcamp) & NSFW rules', async t => {
  const { call } = setup(t, (url) => {
    if (url.hostname === 'erogamescape.dyndns.org') {
      return new Response('<html><div id="game_title">Sakura no Uta</div><tr id="brand"><td><a>Makura</a></td></tr><tr id="sellday"><td>2015-10-23</td></tr><img src="https://pics.dmm.co.jp/mono/game/sakura.jpg"></html>');
    }
    if (url.hostname === '2dfan.com' && url.pathname === '/subjects/101') {
      return new Response('<html><h1>White Album 2</h1><div>品牌：<a>Leaf</a></div><div>发售日期：2011-12-22</div><div class="subject-cover"><img src="https://img.2dfan.com/wa2.jpg"></div></html>');
    }
    if (url.hostname === '2dfan.com' && url.pathname === '/subjects/102') {
      return new Response('<html><h1>CLANNAD</h1><div>标签：全年龄</div></html>');
    }
    if (url.hostname === 'fanqienovel.com') {
      return new Response('<html><script type="application/ld+json">{"@type":"NewsArticle","headline":"十日终焉完整版在线免费阅读_番茄小说","author":[{"name":"杀虫队队员"}],"image":["https://p3.fqimg.com/1.jpg"]}</script></html>');
    }
    if (url.hostname === 'novelpia.com' && url.pathname === '/novel/1') {
      return new Response('<html><title>노벨피아 - 웹소설로 꿈꾸는 세상! - 안전한 소설</title><a class="writer-name">작가A</a><footer>19세 미만 이용불가 성인 인증</footer></html>');
    }
    if (url.hostname === 'novelpia.com' && url.pathname === '/novel/2') {
      return new Response('<html><div class="epnew-novel-title">성인 소설</div><span class="b_19">19</span><a class="writer-name">작가B</a></html>');
    }
    if (url.hostname === 'archiveofourown.org' && url.pathname === '/works/10') {
      return new Response('<html><h2 class="title heading">Safe Fic</h2><a rel="author">AuthA</a><dd class="rating tags">Teen And Up Audiences</dd><dd class="published">2023-05-01</dd></html>');
    }
    if (url.hostname === 'archiveofourown.org' && url.pathname === '/works/20') {
      return new Response('<html><h2 class="title heading">Adult Fic</h2><a rel="author">AuthB</a><dd class="rating tags">Explicit</dd><dd class="published">2024-02-01</dd></html>');
    }
    if (url.hostname === 'kakuyomu.jp') {
      const next = { props: { pageProps: { __APOLLO_STATE__: { 'Work:555': { title: 'カクヨム作品', author: { __ref: 'User:9' }, publishedAt: '2022-08-01T00:00:00Z' }, 'User:9': { name: '著者K' } } } } };
      return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script></html>`);
    }
    if (url.hostname === 'ndlsearch.ndl.go.jp') {
      return new Response('<html><meta name="citation_title" content="Raw NDL"><div>ISBN 978-4-04-123456-7</div></html>');
    }
    if (url.hostname === 'api.openbd.jp') {
      return Response.json([{ summary: { title: 'Clean Book NDL', author: 'Author N', pubdate: '20210401', cover: 'https://cover.openbd.jp/9784041234567.jpg' } }]);
    }
    if (url.hostname === 'www.xiaoyuzhoufm.com') {
      const next = { props: { pageProps: { podcast: { title: '故事FM', author: '爱哲', image: { picUrl: 'https://image.xyzcdn.net/pod.jpg' }, latestEpisodePubDate: '2025-01-10' } } } };
      return new Response(`<html><script id="__NEXT_DATA__">${JSON.stringify(next)}</script></html>`);
    }
    if (url.hostname === 'artist.bandcamp.com') {
      return new Response('<html><script type="application/ld+json">{"@type":"MusicAlbum","name":"Midnight LP","byArtist":{"name":"BandX"},"datePublished":"2020-11-01","image":"https://f4.bcbits.com/img/a1.jpg"}</script></html>');
    }
    throw new Error('unexpected host: ' + url.href);
  });

  const egs = await (await call('/v1/extract?url=' + encodeURIComponent('https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=19675'))).json();
  assert.equal(egs.candidate.title, 'Sakura no Uta');
  assert.equal(egs.candidate.creator, 'Makura');
  assert.equal(egs.candidate.releaseYear, 2015);
  assert.equal(egs.candidate.isNsfw, true);
  assert.equal(egs.candidate.extractorVersion, 2);

  const df1 = await (await call('/v1/extract?url=' + encodeURIComponent('https://2dfan.com/subjects/101'))).json();
  assert.equal(df1.candidate.isNsfw, true);
  assert.equal(df1.candidate.creator, 'Leaf');
  const df2 = await (await call('/v1/extract?url=' + encodeURIComponent('https://2dfan.com/subjects/102'))).json();
  assert.equal(df2.candidate.isNsfw, false);

  const fq = await (await call('/v1/extract?url=' + encodeURIComponent('https://fanqienovel.com/page/712345'))).json();
  assert.equal(fq.candidate.title, '十日终焉');
  assert.equal(fq.candidate.creator, '杀虫队队员');

  const npSafe = await (await call('/v1/extract?url=' + encodeURIComponent('https://novelpia.com/novel/1'))).json();
  assert.equal(npSafe.candidate.title, '안전한 소설');
  assert.equal(npSafe.candidate.isNsfw, false);
  const npAdult = await (await call('/v1/extract?url=' + encodeURIComponent('https://novelpia.com/novel/2'))).json();
  assert.equal(npAdult.candidate.isNsfw, true);

  const aoSafe = await (await call('/v1/extract?url=' + encodeURIComponent('https://archiveofourown.org/works/10'))).json();
  assert.equal(aoSafe.candidate.isNsfw, false);
  const aoExplicit = await (await call('/v1/extract?url=' + encodeURIComponent('https://archiveofourown.org/works/20'))).json();
  assert.equal(aoExplicit.candidate.isNsfw, true);

  const kak = await (await call('/v1/extract?url=' + encodeURIComponent('https://kakuyomu.jp/works/555'))).json();
  assert.equal(kak.candidate.title, 'カクヨム作品');
  assert.equal(kak.candidate.creator, '著者K');

  const ndl = await (await call('/v1/extract?url=' + encodeURIComponent('https://ndlsearch.ndl.go.jp/books/R100000002-I001'))).json();
  assert.equal(ndl.candidate.title, 'Clean Book NDL');
  assert.equal(ndl.candidate.coverUrl, 'https://cover.openbd.jp/9784041234567.jpg');

  const xyz = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.xiaoyuzhoufm.com/podcast/601'))).json();
  assert.equal(xyz.candidate.externalId, 'podcast/601');
  assert.equal(xyz.candidate.mediaType, 'audio');
  assert.equal(xyz.candidate.subtype, 'podcast');
  assert.equal(xyz.candidate.creator, '爱哲');

  const bc = await (await call('/v1/extract?url=' + encodeURIComponent('https://artist.bandcamp.com/album/midnight'))).json();
  assert.equal(bc.candidate.namespace, 'bandcamp');
  assert.equal(bc.candidate.mediaType, 'audio');
  assert.equal(bc.candidate.creator, 'BandX');
});

test('Tier 1 (ranobedb, syosetsu/novel18, mangaupdates base36), Tier 3 RSS/JSON-LD, and fresh HMAC cache signing', async t => {
  const secret = 'extract-hmac-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret };
  let now = 1_900_000_000_000;
  t.mock.method(Date, 'now', () => now);

  const { call, calls, cache } = setup(t, (url) => {
    if (url.hostname === 'ranobedb.org') {
      return Response.json({ series: { id: 77, title: 'Ranobe Series', title_orig: 'ラノベ', start_date: '2020-01-01', book: { image: { filename: 'b/77.jpg', nsfw: true } } } });
    }
    if (url.hostname === 'api.syosetsu.com' && url.pathname.includes('novel18api')) {
      return Response.json([{ allcount: 1 }, { title: 'R18 Web Novel', writer: 'R18Author', general_firstup: '2024-03-01' }]);
    }
    if (url.hostname === 'api.syosetsu.com') {
      return Response.json([{ allcount: 1 }, { title: 'Safe Web Novel', writer: 'SafeAuthor', general_firstup: '2023-03-01' }]);
    }
    if (url.hostname === 'api.mangaupdates.com') {
      assert.equal(url.pathname, '/v1/series/66296374554');
      return Response.json({ series_id: 66296374554, title: 'Base36 Manga', type: 'Manga', year: '2022', authors: [{ name: 'Mangaka' }] });
    }
    if (url.hostname === 'feeds.example') {
      return new Response('<?xml version="1.0"?><rss version="2.0"><channel><title>Indie Pod</title><itunes:author>Podcaster</itunes:author><itunes:explicit>yes</itunes:explicit><itunes:image href="https://feeds.example/art.jpg"/><item><title>Ep 1</title></item></channel></rss>', {
        headers: { 'content-type': 'application/rss+xml' },
      });
    }
    if (url.hostname === 'blog.example') {
      return new Response('<html><head><meta property="og:title" content="Generic Book"><meta property="og:type" content="book"><meta property="book:author" content="Anon"><meta property="og:image" content="https://blog.example/cov.png"></head></html>');
    }
    throw new Error('unexpected host: ' + url.href);
  });

  const rdb = await (await call('/v1/extract?url=' + encodeURIComponent('https://ranobedb.org/series/77'), { env })).json();
  assert.equal(rdb.tier, 1);
  assert.equal(rdb.candidate.isNsfw, true);
  assert.ok(rdb.candidate.catalogSig);

  const syoSafe = await (await call('/v1/extract?url=' + encodeURIComponent('https://ncode.syosetsu.com/n9999ab/'))).json();
  assert.equal(syoSafe.candidate.isNsfw, false);
  const syo18 = await (await call('/v1/extract?url=' + encodeURIComponent('https://novel18.syosetsu.com/n8888cd/'))).json();
  assert.equal(syo18.candidate.isNsfw, true);

  const mu = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.mangaupdates.com/series/ugf5dzu/slug'))).json();
  assert.equal(mu.tier, 1);
  assert.equal(mu.candidate.title, 'Base36 Manga');
  assert.equal(mu.candidate.creator, 'Mangaka');

  const rss = await (await call('/v1/extract?url=' + encodeURIComponent('https://feeds.example/rss.xml'))).json();
  assert.equal(rss.tier, 3);
  assert.equal(rss.candidate.namespace, 'podcast_rss');
  assert.equal(rss.candidate.title, 'Indie Pod');
  assert.equal(rss.candidate.isNsfw, true);

  const gen = await (await call('/v1/extract?url=' + encodeURIComponent('https://blog.example/work/1'), { env })).json();
  assert.equal(gen.tier, 3);
  assert.equal(gen.candidate.namespace, 'web');
  assert.equal(gen.source.verified, false);
  assert.equal(gen.candidate.extractorVersion, 2);
  const firstSig = gen.candidate.catalogSig;

  const cachedEntry = cache.get(BASE + '/__catalog-cache/v6/extract?url=' + encodeURIComponent('https://blog.example/work/1') + '&locale=zh-CN');
  assert.equal(cachedEntry.headers.get('cache-control'), 'public, max-age=10800');
  assert.equal((await cachedEntry.clone().json()).candidate.catalogSig, undefined);
  assert.equal((await cachedEntry.clone().json()).candidate.extractorVersion, 2);

  now += 610_000;
  const hit = await (await call('/v1/extract', {
    method: 'POST', env, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://blog.example/work/1' }),
  })).json();
  assert.equal(hit.cached, true);
  assert.equal(hit.candidate.extractorVersion, 2);
  assert.notEqual(hit.candidate.catalogSig, firstSig);
  const expiry = Math.floor(now / 1000) + 600;
  assert.equal(hit.candidate.catalogSig, expiry + '.' + createHmac('sha256', secret).update(JSON.stringify([
    expiry, 'web', 'blog.example/work/1', 'https://blog.example/work/1', 'Generic Book', [['en', ['Generic Book']]],
    'book', '', 'Anon', null, false,
  ])).digest('base64url'));
  assert.equal(calls.length, 6);
});

test('real-world regressions: qidian mobile SSR, numeric hostnames, giant RSS prefix, IMDb T1, OpenLibrary redirect, RanobeDB books/staff, NaverSeries author', async t => {
  const { call } = setup(t, url => {
    if (url.hostname === 'm.qidian.com') {
      return new Response('<meta property="og:novel:book_name" content="诡秘之主"><meta property="og:novel:author" content="爱潜水的乌贼"><meta property="og:image" content="//bookcover.yuewen.com/qdbimg/349573/1010868264/180">', {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (url.hostname === 'music.163.com') {
      return new Response('<title>网易云音乐</title>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (url.hostname === 'v3.sg.media-imdb.com') {
      return Response.json({ d: [{ id: 'tt1375666', l: 'Inception', qid: 'movie', y: 2010, s: 'Leonardo DiCaprio', i: { imageUrl: 'https://m.media-amazon.com/images/inc.jpg' } }] });
    }
    if (url.hostname === 'openlibrary.org' && url.pathname === '/works/OL893415W.json') {
      return Response.json({ type: { key: '/type/redirect' }, location: '/works/OL893414W' });
    }
    if (url.hostname === 'openlibrary.org' && url.pathname === '/works/OL893414W.json') {
      return Response.json({ title: 'Dune', covers: [11481354], authors: [{ author: { key: '/authors/OL79034A' } }] });
    }
    if (url.hostname === 'openlibrary.org' && url.pathname === '/authors/OL79034A.json') {
      return Response.json({ name: 'Frank Herbert' });
    }
    if (url.hostname === 'ranobedb.org' && url.pathname === '/api/v0/series/3336') {
      return Response.json({
        series: {
          id: 3336, title: 'Mushoku Tensei', title_orig: '無職転生', start_date: 20140124,
          staff: [{ role_type: 'author', name: '理不尽な孫の手' }],
          books: [{ image: { filename: 'pvwmfdMtLZn4dXkU.jpg', nsfw: false } }],
        },
      });
    }
    if (url.hostname === 'series.naver.com') {
      return new Response('<meta property="og:title" content="전지적 독자 시점"><meta property="og:description" content="글: 싱숑, 대작 판타지">', {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (url.hostname === 'giant.example') {
      const xml = '<rss><channel><title>Big Show</title><itunes:author>Host</itunes:author><itunes:image href="https://media.example/p.jpg"/>' + '<item><title>ep</title></item>'.repeat(70000) + '</channel></rss>';
      return new Response(xml, { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'content-length': String(xml.length) } });
    }
    throw new Error('unexpected ' + url.href);
  });

  const qd = await (await call('/v1/extract?url=' + encodeURIComponent('https://book.qidian.com/info/1010868264/'))).json();
  assert.equal(qd.ok, true);
  assert.equal(qd.candidate.title, '诡秘之主');
  assert.equal(qd.candidate.creator, '爱潜水的乌贼');
  assert.equal(qd.candidate.coverUrl, 'https://bookcover.yuewen.com/qdbimg/349573/1010868264/600');
  assert.equal(qd.candidate.canonicalUrl, 'https://book.qidian.com/info/1010868264/');

  const ncm = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.163.com/album?id=35023284'))).json();
  assert.equal(ncm.status, 'challenge_blocked');
  assert.equal(ncm.source.namespace, 'netease');

  const imdb = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.imdb.com/title/tt1375666/'))).json();
  assert.equal(imdb.tier, 1);
  assert.equal(imdb.candidate.title, 'Inception');
  assert.equal(imdb.candidate.releaseYear, 2010);

  const ol = await (await call('/v1/extract?url=' + encodeURIComponent('https://openlibrary.org/works/OL893415W'))).json();
  assert.equal(ol.tier, 1);
  assert.equal(ol.candidate.title, 'Dune');
  assert.equal(ol.candidate.creator, 'Frank Herbert');

  const rdb = await (await call('/v1/extract?url=' + encodeURIComponent('https://ranobedb.org/series/3336'))).json();
  assert.equal(rdb.tier, 1);
  assert.equal(rdb.candidate.creator, '理不尽な孫の手');
  assert.equal(rdb.candidate.releaseYear, 2014);
  assert.equal(rdb.candidate.coverUrl, 'https://images.ranobedb.org/pvwmfdMtLZn4dXkU.jpg');

  const ns = await (await call('/v1/extract?url=' + encodeURIComponent('https://series.naver.com/novel/detail.series?productNo=3400123'))).json();
  assert.equal(ns.ok, true);
  assert.equal(ns.candidate.creator, '싱숑');

  const giant = await (await call('/v1/extract?url=' + encodeURIComponent('https://giant.example/feed.xml'))).json();
  assert.equal(giant.ok, true);
  assert.equal(giant.candidate.namespace, 'podcast_rss');
  assert.equal(giant.candidate.title, 'Big Show');
});

test('apex douban.com/(book|movie|music)/subject/<id> canonicalizes and extracts identically to subdomain URLs', async t => {
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'book.douban.com' && url.pathname === '/subject/6082808/') {
      return new Response('<html><head><title>百年孤独 (豆瓣)</title><meta property="og:image" content="https://img9.doubanio.com/view/subject/l/public/s6384944.jpg"></head><body><h1><span>百年孤独</span></h1></body></html>');
    }
    if (url.hostname === 'movie.douban.com' && url.pathname === '/subject/1291557/') {
      return new Response('<html><head><title>花样年华 (豆瓣)</title><meta property="og:image" content="https://img9.doubanio.com/view/photo/s_ratio_poster/public/p1910908765.jpg"></head><body><h1><span>花样年华</span></h1></body></html>');
    }
    if (url.hostname === 'music.douban.com' && url.pathname === '/subject/1401853/') {
      return new Response('<html><head><title>七里香 (豆瓣)</title><meta property="og:image" content="https://img1.doubanio.com/view/subject/l/public/s3750422.jpg"></head><body><h1><span>七里香</span></h1></body></html>');
    }
    throw new Error('unexpected douban fetch: ' + url.href);
  });

  const book = await (await call('/v1/extract?url=' + encodeURIComponent('https://douban.com/book/subject/6082808/'))).json();
  assert.equal(book.ok, true);
  assert.equal(book.source.namespace, 'douban');
  assert.equal(book.source.externalId, '6082808');
  assert.equal(book.source.canonicalUrl, 'https://book.douban.com/subject/6082808/');
  assert.equal(book.candidate.mediaType, 'book');
  assert.equal(book.candidate.title, '百年孤独');

  const movie = await (await call('/v1/extract?url=' + encodeURIComponent('https://douban.com/movie/subject/1291557/'))).json();
  assert.equal(movie.ok, true);
  assert.equal(movie.source.namespace, 'douban');
  assert.equal(movie.source.externalId, '1291557');
  assert.equal(movie.source.canonicalUrl, 'https://movie.douban.com/subject/1291557/');
  assert.equal(movie.candidate.mediaType, 'film');
  assert.equal(movie.candidate.title, '花样年华');

  const music = await (await call('/v1/extract?url=' + encodeURIComponent('https://douban.com/music/subject/1401853/'))).json();
  assert.equal(music.ok, true);
  assert.equal(music.source.namespace, 'douban');
  assert.equal(music.source.externalId, '1401853');
  assert.equal(music.source.canonicalUrl, 'https://music.douban.com/subject/1401853/');
  assert.equal(music.candidate.mediaType, 'audio');
  assert.equal(music.candidate.title, '七里香');

  assert.deepEqual(
    calls.map(c => c.url.href),
    [
      'https://book.douban.com/subject/6082808/',
      'https://movie.douban.com/subject/1291557/',
      'https://music.douban.com/subject/1401853/',
    ],
  );
});

test('apple music song URLs (?i=trackId and /song/trackId) extract as song/<trackId> with subtype single, and bgg extracts as tabletop', async t => {
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'itunes.apple.com' && url.pathname === '/lookup' && url.searchParams.get('id') === '1845819875') {
      return Response.json({
        results: [{
          wrapperType: 'track',
          kind: 'song',
          trackId: 1845819875,
          collectionId: 1845819682,
          trackName: '私奔',
          collectionName: '长安长安',
          artistName: 'Jun Zheng',
          releaseDate: '2007-09-20T12:00:00Z',
          artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg',
        }],
      });
    }
    if (url.hostname === 'boardgamegeek.com' && url.pathname === '/xmlapi2/thing' && url.searchParams.get('id') === '174430') {
      return new Response('<items><item><name type="primary" value="Gloomhaven"/><yearpublished value="2017"/><link type="boardgamedesigner" value="Isaac Childres"/><image>https://cf.geekdo-images.com/gloomhaven.jpg</image></item></items>', {
        headers: { 'content-type': 'application/xml; charset=utf-8' },
      });
    }
    throw new Error('unexpected apple/bgg lookup: ' + url.href);
  });

  const viaQuery = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.apple.com/us/album/%E7%A7%81%E5%A5%94/1845819682?i=1845819875'))).json();
  assert.equal(viaQuery.ok, true);
  assert.equal(viaQuery.tier, 1);
  assert.equal(viaQuery.source.namespace, 'applemusic');
  assert.equal(viaQuery.source.externalId, 'song/1845819875');
  assert.equal(viaQuery.source.canonicalUrl, 'https://music.apple.com/song/1845819875');
  assert.equal(viaQuery.candidate.title, '私奔');
  assert.equal(viaQuery.candidate.subtype, 'single');
  assert.equal(viaQuery.candidate.creator, 'Jun Zheng');
  assert.equal(viaQuery.candidate.coverUrl, 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg');

  const viaPath = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.apple.com/us/song/%E7%A7%81%E5%A5%94/1845819875'))).json();
  assert.equal(viaPath.ok, true);
  assert.equal(viaPath.source.externalId, 'song/1845819875');
  assert.equal(viaPath.candidate.subtype, 'single');
  assert.equal(calls.length, 1);

  const bgg = await (await call('/v1/extract?url=' + encodeURIComponent('https://boardgamegeek.com/boardgame/174430/gloomhaven'))).json();
  assert.equal(bgg.ok, true);
  assert.equal(bgg.tier, 1);
  assert.equal(bgg.source.namespace, 'bgg');
  assert.equal(bgg.candidate.mediaType, 'game');
  assert.equal(bgg.candidate.subtype, 'tabletop');
  assert.equal(bgg.candidate.title, 'Gloomhaven');
  assert.equal(bgg.candidate.creator, 'Isaac Childres');
});
