import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-douban-search-key';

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

test('/v1/douban/search handles book, film, audio, and all with canonical URLs, HD covers, HMAC sig, and v5 caching', async t => {
  const secret = 'douban-search-hmac-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret };
  let now = 1_920_000_000_000;
  t.mock.method(Date, 'now', () => now);

  const { call, calls, cache } = setup(t, (url, init) => {
    if (url.hostname === 'book.douban.com' && url.pathname === '/j/subject_suggest') {
      assert.equal(init.headers.get('referer'), 'https://book.douban.com/');
      return Response.json([
        {
          id: '6082808',
          title: '百年孤独',
          url: 'https://book.douban.com/subject/6082808/?suggest=1',
          pic: 'https://img9.doubanio.com/view/subject/s/public/s6384944.jpg',
          author_name: '[哥伦比亚] 加西亚·马尔克斯',
          year: '2011',
          type: 'b',
        },
        {
          id: '999',
          title: 'Bad Host Pic',
          url: 'https://book.douban.com/subject/999/',
          pic: 'https://evil.example/cover.jpg',
          author_name: 'Anon',
          year: '2020',
          type: 'b',
        },
      ]);
    }
    if (url.hostname === 'movie.douban.com' && url.pathname === '/j/subject_suggest') {
      assert.equal(init.headers.get('referer'), 'https://movie.douban.com/');
      return Response.json([
        {
          id: '1291557',
          title: '花样年华',
          sub_title: 'In the Mood for Love',
          url: 'https://movie.douban.com/subject/1291557/',
          img: 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p1910908765.jpg',
          year: '2000',
          type: 'movie',
          episode: '',
        },
        {
          id: '1048000',
          title: '王家卫',
          url: 'https://movie.douban.com/celebrity/1048000/',
          img: 'https://img9.doubanio.com/view/celebrity/s/p1.jpg',
          type: 'celebrity',
        },
      ]);
    }
    if (url.hostname === 'music.douban.com' && url.pathname === '/j/subject_suggest') {
      assert.equal(init.headers.get('referer'), 'https://music.douban.com/');
      return Response.json([
        {
          id: '1401853',
          title: '七里香',
          url: 'https://music.douban.com/subject/1401853/',
          pic: 'https://img1.doubanio.com/spic/s3750422.jpg',
          performer: '周杰伦',
          year: '2004',
          type: 'music',
        },
      ]);
    }
    throw new Error('unexpected host: ' + url.href);
  });

  const bookRes = await (await call('/v1/douban/search?q=' + encodeURIComponent('百年孤独') + '&type=book', { env })).json();
  assert.deepEqual(bookRes.providersUsed, ['douban']);
  assert.deepEqual(bookRes.degradedProviders, []);
  assert.equal(bookRes.candidates.length, 2);
  const firstBook = bookRes.candidates[0];
  assert.equal(firstBook.namespace, 'douban');
  assert.equal(firstBook.externalId, '6082808');
  assert.equal(firstBook.canonicalUrl, 'https://book.douban.com/subject/6082808/');
  assert.equal(firstBook.mediaType, 'book');
  assert.equal(firstBook.creator, '[哥伦比亚] 加西亚·马尔克斯');
  assert.equal(firstBook.releaseYear, 2011);
  assert.equal(firstBook.coverUrl, 'https://img9.doubanio.com/view/subject/l/public/s6384944.jpg');
  assert.equal(firstBook.coverFallbackUrl, 'https://img9.doubanio.com/view/subject/s/public/s6384944.jpg');
  assert.equal(firstBook.extractorVersion, 2);
  assert.equal(bookRes.candidates[1].coverUrl, undefined);

  const expiry = Math.floor(now / 1000) + 600;
  assert.equal(firstBook.catalogSig, expiry + '.' + createHmac('sha256', secret).update(JSON.stringify([
    expiry, 'douban', '6082808',
    'https://book.douban.com/subject/6082808/',
    '百年孤独',
    [['zh-CN', ['百年孤独']]],
    'book', '', '[哥伦比亚] 加西亚·马尔克斯', 2011, false,
  ])).digest('base64url'));

  const cacheKey = BASE + '/__catalog-cache/v5/douban?q=' + encodeURIComponent('百年孤独') + '&locale=zh-CN&media=book';
  assert.equal(cache.has(cacheKey), true);
  now += 610_000;
  const cachedHit = await (await call('/v1/douban/search?q=' + encodeURIComponent('百年孤独') + '&media=book', { env })).json();
  assert.equal(cachedHit.cached, true);
  assert.notEqual(cachedHit.candidates[0].catalogSig, firstBook.catalogSig);

  const filmRes = await (await call('/v1/douban/search?q=' + encodeURIComponent('花样年华') + '&type=film', { env })).json();
  assert.equal(filmRes.candidates.length, 1);
  assert.equal(filmRes.candidates[0].externalId, '1291557');
  assert.equal(filmRes.candidates[0].mediaType, 'film');
  assert.equal(filmRes.candidates[0].subtype, 'movie');
  assert.equal(filmRes.candidates[0].creator, 'In the Mood for Love');
  assert.deepEqual(filmRes.candidates[0].altTitles, { 'zh-CN': ['花样年华'], en: ['In the Mood for Love'] });

  const audioRes = await (await call('/v1/douban/search?q=' + encodeURIComponent('七里香') + '&type=audio', { env })).json();
  assert.equal(audioRes.candidates.length, 1);
  assert.equal(audioRes.candidates[0].externalId, '1401853');
  assert.equal(audioRes.candidates[0].mediaType, 'audio');
  assert.equal(audioRes.candidates[0].subtype, 'album');
  assert.equal(audioRes.candidates[0].creator, '周杰伦');
  assert.equal(audioRes.candidates[0].coverUrl, 'https://img1.doubanio.com/lpic/s3750422.jpg');

  const allRes = await (await call('/v1/douban/search?q=test&type=all', { env })).json();
  assert.deepEqual(allRes.candidates.map(c => c.mediaType).slice(0, 3), ['book', 'film', 'audio']);
  assert.equal(calls.length, 6);
});

test('/v1/keyless/search supports ?category=book and Douban HTTP 403 / challenge never fails other providers', async t => {
  const { call } = setup(t, (url) => {
    if (url.hostname.endsWith('.douban.com')) {
      return new Response('<html><title>禁止访问</title></html>', { status: 403 });
    }
    if (url.hostname === 'openlibrary.org') {
      return Response.json({
        docs: [{ key: '/works/OL123W', title: 'One Hundred Years of Solitude', author_name: ['Gabriel García Márquez'], first_publish_year: 1967 }],
      });
    }
    if (url.hostname === 'ranobedb.org') return Response.json({ series: [] });
    if (url.hostname === 'api.syosetsu.com') return Response.json([{ allcount: 0 }]);
    if (url.hostname === 'api.mangaupdates.com') return Response.json({ results: [] });
    if (url.hostname === 'graphql.anilist.co') return Response.json({ data: { Page: { media: [] } } });
    if (url.hostname === 'api.jikan.moe') return Response.json({ data: [] });
    if (url.hostname === 'weread.qq.com') return Response.json({ books: [] });
    if (url.hostname === 'm.qidian.com') return new Response('<script id="vite-plugin-ssr_pageContext" type="application/json">{}</script>');
    throw new Error('unexpected host: ' + url.hostname);
  });

  const res = await (await call('/v1/keyless/search?q=' + encodeURIComponent('百年孤独') + '&category=book')).json();
  assert.equal(res.providersUsed.includes('douban'), true);
  assert.equal(res.providersUsed.includes('openlibrary'), true);
  assert.equal(res.degradedProviders.includes('douban'), false);
  assert.equal(res.candidates.some(c => c.namespace === 'openlibrary' && c.externalId === 'OL123W'), true);
});
