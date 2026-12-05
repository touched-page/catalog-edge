import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from '../src/index.ts';
import { shouldQueryErogamescape } from '../src/providers-erogamescape.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-egs-search-key';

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

test('shouldQueryErogamescape filters empty, punctuation, and pure Hangul while allowing Latin/Kana/Kanji', () => {
  for (const ok of ['WHITE ALBUM2', '白いアルバム', '白色相簿', '11eyes', 'ｱﾙﾊﾞﾑ', '화산귀환 2']) {
    assert.equal(shouldQueryErogamescape(ok), true, `Expected true for ${ok}`);
  }
  for (const skip of ['', '   ', '...---!!!', '화산귀환', '전지적 독자 시점']) {
    assert.equal(shouldQueryErogamescape(skip), false, `Expected false for ${skip}`);
  }
});

test('/v1/erogamescape/search ranks by dataCount, emits canonical URLs, filters covers, stamps extractorVersion, and signs HMAC', async t => {
  const secret = 'egs-search-hmac-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret };
  let now = 1_910_000_000_000;
  t.mock.method(Date, 'now', () => now);

  const searchHtml = `<!doctype html><html><head><title>検索結果 - ErogameScape -エロゲー批評空間-</title></head><body>
    <div id="result">
      <div class="note">10件ヒット</div>
      <table>
        <tr>
          <td><a href="game.php?game=15000"><img src="https://www.suruga-ya.jp/database/pics/game/15000.jpg"></a>
              <a href="game.php?game=15000">WHITE ALBUM2 -幸せの向こう側- (PS3)</a></td>
          <td><a href="brand.php?brand=1">Leaf</a></td>
          <td><a href="sellday.php?sellday=2012-12-20">2012-12-20</a></td>
          <td>84</td><td>45</td>
        </tr>
        <tr>
          <td><img src="https://www.suruga-ya.jp/database/pics/game/13999.jpg"><img src="http://pics.dmm.co.jp/mono/game/wa2cc.jpg">
              <a href="game.php?game=13999">WHITE ALBUM2 -closing chapter-</a></td>
          <td><a href="brand.php?brand=1">Leaf</a></td>
          <td>2011-12-22</td>
          <td>90</td><td>1900</td>
        </tr>
        <tr>
          <td><img src="https://koko.kyara.top/img/13255.jpg"><img src="https://pics.dmm.co.jp/mono/game/wa2ic.jpg">
              <a href="/~ap2/ero/toukei_kaiseki/game.php?game=13255">WHITE ALBUM2 -introductory chapter-</a></td>
          <td><a href="brand.php?brand=1">Leaf</a></td>
          <td>2010-03-26</td>
          <td>87</td><td>2400</td>
        </tr>
        <tr>
          <td><a href="game.php?game=13255">WHITE ALBUM2 -introductory chapter- (Duplicate)</a></td>
          <td><a href="brand.php?brand=1">Leaf</a></td>
          <td>2010-03-26</td>
          <td>87</td><td>9999</td>
        </tr>
        <tr>
          <td><img src="https://www.getchu.com/brandnew/16000/c16000.jpg"><a href="game.php?game=16000">WHITE ALBUM2 Mini After Story</a></td>
          <td><a href="brand.php?brand=1">Leaf</a></td>
          <td>2014-12-28</td>
          <td>80</td><td>300</td>
        </tr>
        <tr>
          <td><img src="https://img.dlsite.jp/modpub/images2/work/doujin/RJ100/100.jpg"><a href="game.php?game=17001">Tie Entry First</a></td>
          <td><a href="brand.php?brand=2">BrandA</a></td>
          <td>2018-01-01</td>
          <td>70</td><td>500</td>
        </tr>
        <tr>
          <td><img src="https://erogamescape.dyndns.org/img/17002.jpg"><a href="game.php?game=17002">Tie Entry Second</a></td>
          <td><a href="brand.php?brand=3">BrandB</a></td>
          <td>2019-02-02</td>
          <td>71</td><td>500</td>
        </tr>
        <tr>
          <td><a href="game.php?game=17003">Entry Seven</a></td>
          <td><a href="brand.php?brand=4">BrandC</a></td>
          <td>2020-03-03</td>
          <td>72</td><td>400</td>
        </tr>
        <tr>
          <td><a href="game.php?game=17004">Entry Eight</a></td>
          <td><a href="brand.php?brand=5">BrandD</a></td>
          <td>2021-04-04</td>
          <td>73</td><td>200</td>
        </tr>
        <tr>
          <td><a href="game.php?game=17005">Entry Nine</a></td>
          <td><a href="brand.php?brand=6">BrandE</a></td>
          <td>2022-05-05</td>
          <td>74</td><td>150</td>
        </tr>
      </table>
    </div>
    <div id="footer"><table><tr><td><a href="game.php?game=99999">Footer Should Ignore</a></td><td><a href="brand.php?brand=9">FooterBrand</a></td><td>99999</td></tr></table></div>
  </body></html>`;

  const { call, calls, cache } = setup(t, (url, init) => {
    assert.equal(url.hostname, 'koko.kyara.top');
    assert.equal(url.pathname, '/kensaku.php');
    assert.equal(url.searchParams.get('mode'), 'normal');
    assert.equal(url.searchParams.get('category'), 'game');
    assert.equal(url.searchParams.get('word_category'), 'name');
    assert.equal(url.searchParams.get('word'), 'WHITE ALBUM2');
    assert.equal(init.headers.get('accept-language'), 'ja,en;q=0.8');
    return new Response(searchHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  });

  const res = await call('/v1/erogamescape/search?q=WHITE+ALBUM2', { env });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.providersUsed, ['erogamescape']);
  assert.deepEqual(body.degradedProviders, []);
  assert.equal(body.candidates.length, 8);
  assert.deepEqual(
    body.candidates.map(c => c.externalId),
    ['13255', '13999', '17001', '17002', '17003', '16000', '17004', '17005'],
  );

  const first = body.candidates[0];
  assert.equal(first.namespace, 'erogamescape');
  assert.equal(first.externalId, '13255');
  assert.equal(first.title, 'WHITE ALBUM2 -introductory chapter-');
  assert.deepEqual(first.altTitles, { ja: ['WHITE ALBUM2 -introductory chapter-'] });
  assert.equal(first.mediaType, 'game');
  assert.equal(first.subtype, 'visual_novel');
  assert.equal(first.creator, 'Leaf');
  assert.equal(first.releaseYear, 2010);
  assert.equal(first.coverUrl, 'https://pics.dmm.co.jp/mono/game/wa2ic.jpg');
  assert.equal(first.canonicalUrl, 'https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=13255');
  assert.equal(first.isNsfw, true);
  assert.equal(first.extractorVersion, 2);

  const second = body.candidates[1];
  assert.equal(second.coverUrl, 'https://pics.dmm.co.jp/mono/game/wa2cc.jpg');

  const expiry = Math.floor(now / 1000) + 600;
  assert.equal(first.catalogSig, expiry + '.' + createHmac('sha256', secret).update(JSON.stringify([
    expiry, 'erogamescape', '13255',
    'https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=13255',
    'WHITE ALBUM2 -introductory chapter-',
    [['ja', ['WHITE ALBUM2 -introductory chapter-']]],
    'game', 'visual_novel', 'Leaf', 2010, true,
  ])).digest('base64url'));

  const cachedKey = BASE + '/__catalog-cache/v6/erogamescape?q=WHITE+ALBUM2&locale=zh-CN&media=all';
  assert.equal(cache.has(cachedKey), true);
  now += 605_000;
  const hit = await (await call('/v1/erogamescape/search?q=WHITE+ALBUM2', { env })).json();
  assert.equal(hit.cached, true);
  assert.equal(hit.candidates[0].extractorVersion, 2);
  assert.notEqual(hit.candidates[0].catalogSig, first.catalogSig);
  assert.equal(calls.length, 1);
});

test('/v1/keyless/search includes erogamescape for game/all Latin/Kana/Kanji queries and skips pure Hangul with zero upstream calls', async t => {
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'koko.kyara.top') {
      return new Response(
        '<html><head><title>検索結果</title></head><body><table><tr><td><a href="game.php?game=19675">サクラノ詩</a></td><td><a href="brand.php?brand=55">枕</a></td><td>2015-10-23</td><td>2000</td></tr></table></body></html>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    }
    if (url.hostname === 'catalog.gog.com') return Response.json({ products: [] });
    if (url.hostname === 'ranobedb.org') return Response.json({ series: [] });
    if (url.hostname === 'api.syosetsu.com') return Response.json([{ allcount: 0 }]);
    if (url.hostname === 'openlibrary.org') return Response.json({ docs: [] });
    if (url.hostname === 'api.mangaupdates.com') return Response.json({ results: [] });
    if (url.hostname === 'graphql.anilist.co') return Response.json({ data: { Page: { media: [] } } });
    if (url.hostname === 'v3.sg.media-imdb.com') return Response.json({ d: [] });
    if (url.hostname === 'api.jikan.moe') return Response.json({ data: [] });
    if (url.hostname === 'itunes.apple.com') return Response.json({ results: [] });
    if (url.hostname === 'musicbrainz.org') return Response.json({ 'release-groups': [] });
    if (url.hostname === 'weread.qq.com') return Response.json({ books: [] });
    if (url.hostname === 'm.qidian.com') return new Response('<script id="vite-plugin-ssr_pageContext" type="application/json">{}</script>');
    if (url.hostname === 'series.naver.com') return new Response('');
    if (url.hostname === 'novelpia.com') return Response.json({ status: 200, list: [] });
    if (url.hostname === 'bookwalker.jp') return new Response('');
    if (url.hostname.endsWith('.douban.com')) return Response.json([]);
    throw new Error('unexpected host: ' + url.hostname);
  });

  const latinGame = await (await call('/v1/keyless/search?q=Sakura&media=game')).json();
  assert.equal(latinGame.providersUsed.includes('erogamescape'), true);
  assert.equal(latinGame.candidates[0].namespace, 'erogamescape');
  assert.equal(latinGame.candidates[0].coverUrl, undefined);

  const kanaAll = await (await call('/v1/keyless/search?q=' + encodeURIComponent('サクラノ詩') + '&media=all')).json();
  assert.equal(kanaAll.providersUsed.includes('erogamescape'), true);

  const kanjiGame = await (await call('/v1/keyless/search?q=' + encodeURIComponent('白色相簿') + '&media=game')).json();
  assert.equal(kanjiGame.providersUsed.includes('erogamescape'), true);

  const egsCallsBeforeHangul = calls.filter(c => c.url.hostname === 'koko.kyara.top').length;
  assert.equal(egsCallsBeforeHangul, 3);

  const koGame = await (await call('/v1/keyless/search?q=' + encodeURIComponent('화산귀환') + '&media=game')).json();
  assert.equal(koGame.providersUsed.includes('erogamescape'), false);

  const koAll = await (await call('/v1/keyless/search?q=' + encodeURIComponent('전지적 독자 시점') + '&media=all')).json();
  assert.equal(koAll.providersUsed.includes('erogamescape'), false);

  const koDirect = await (await call('/v1/erogamescape/search?q=' + encodeURIComponent('화산귀환'))).json();
  assert.deepEqual(koDirect.providersUsed, ['erogamescape']);
  assert.deepEqual(koDirect.candidates, []);

  assert.equal(calls.filter(c => c.url.hostname === 'koko.kyara.top').length, egsCallsBeforeHangul);
});

test('legitimate empty EGS page returns empty candidates with no degradedProviders', async t => {
  const { call } = setup(t, () => new Response(
    '<html><head><title>検索結果</title></head><body><div id="result">該当するゲームがありませんでした</div></body></html>',
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  ));

  const res = await (await call('/v1/erogamescape/search?q=nonexistent_game_xyz')).json();
  assert.deepEqual(res.providersUsed, ['erogamescape']);
  assert.deepEqual(res.degradedProviders, []);
  assert.deepEqual(res.candidates, []);
});

test('anti-hijack guard rejects non-EGS titles, partial link shapes, and parked domain HTML', async t => {
  const cases = [
    {
      query: 'missing_title_tag',
      html: '<html><head><title>ErogameScape Top</title></head><body><a href="game.php?game=1">Game</a><a href="brand.php?brand=1">Brand</a></body></html>',
    },
    {
      query: 'missing_brand_link',
      html: '<html><head><title>検索結果</title></head><body><table><tr><td><a href="game.php?game=1">Fake</a></td></tr></table></body></html>',
    },
    {
      query: 'missing_game_link',
      html: '<html><head><title>検索結果</title></head><body><table><tr><td><a href="brand.php?brand=1">Fake</a></td></tr></table></body></html>',
    },
    {
      query: 'parked_domain',
      html: '<html><head><title>Domain For Sale</title></head><body>Buy koko.kyara.top today!</body></html>',
    },
  ];
  const byWord = new Map(cases.map(c => [c.query, c.html]));
  const { call, cache } = setup(t, (url) => {
    const word = url.searchParams.get('word');
    return new Response(byWord.get(word) ?? '', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  });

  for (const c of cases) {
    const res = await (await call(`/v1/erogamescape/search?q=${c.query}`)).json();
    assert.deepEqual(res.providersUsed, [], `Expected empty providersUsed for ${c.query}`);
    assert.deepEqual(res.degradedProviders, ['erogamescape'], `Expected degraded erogamescape for ${c.query}`);
    assert.deepEqual(res.candidates, [], `Expected empty candidates for ${c.query}`);
    assert.equal(cache.size, 0);
  }
});
