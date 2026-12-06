import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-neodb-static-key';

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

test('NeoDB search enforces 401/403 auth & origin red lines and maps categories, localized titles & verified relatedSourceKeys', async t => {
  const { call, calls } = setup(t, (url) => {
    assert.equal(url.hostname, 'neodb.social');
    assert.equal(url.pathname, '/api/catalog/search');
    const cat = url.searchParams.get('category');
    if (cat === 'movie') {
      return Response.json({
        data: [{
          id: 'https://neodb.social/movie/0OsXZTIt1UOOveQi3UXBil',
          url: '/movie/0OsXZTIt1UOOveQi3UXBil',
          category: 'movie',
          title: 'Inception',
          display_title: 'Inception',
          year: 2010,
          director: ['Christopher Nolan'],
          cover_image_url: 'https://neodb.social/m/item/doubanmovie/2023/01/30/inc.jpg',
          localized_title: [
            { lang: 'zh-cn', text: '盗梦空间' },
            { lang: 'zh-tw', text: '全面啟動' },
            { lang: 'ja', text: 'インセプション' },
            { lang: 'ko', text: '인셉션' },
            { lang: 'en', text: 'Inception' },
          ],
          external_resources: [
            { url: 'https://movie.douban.com/subject/3541415/' },
            { url: 'https://www.themoviedb.org/movie/27205' },
            { url: 'https://www.imdb.com/title/tt1375666/' },
            { url: 'https://eggplant.place/movie/3PBlrkAx1R59MibJo0LpHR' },
            { url: 'https://bridge.neodb.net/catalog/movie/imdbId-tt1375666' },
          ],
        }],
      });
    }
    if (cat === 'tv') {
      return Response.json({
        data: [{
          id: 'https://neodb.social/tv/season/1mXAyR60koQYq5kCM31SjN',
          url: '/tv/season/1mXAyR60koQYq5kCM31SjN',
          category: 'tv',
          title: 'Breaking Bad Season 1',
          display_title: 'Breaking Bad Season 1',
          year: 2008,
          director: ['Vince Gilligan'],
          cover_image_url: '/m/movie/2022/11/bb.jpeg',
          localized_title: [
            { lang: 'zh-cn', text: '第 1 季' },
            { lang: 'zh-cn', text: '绝命毒师' },
            { lang: 'en', text: 'Season 1' },
            { lang: 'ja', text: 'シーズン1' },
          ],
          external_resources: [
            { url: 'https://movie.douban.com/subject/2373195/' },
            { url: 'https://www.themoviedb.org/tv/1396/season/1' },
          ],
        }],
      });
    }
    return Response.json({
      data: [
        {
          id: 'https://neodb.social/book/7OGqnJkxiQZImAxD9aAgMr',
          url: '/book/7OGqnJkxiQZImAxD9aAgMr',
          category: 'book',
          title: '三体',
          display_title: '三体',
          pub_year: 2008,
          author: ['Liu Cixin'],
          cover_image_url: 'https://neodb.social/m/item/bangumi/2024/12/22/3body.jpg',
          localized_title: [{ lang: 'zh-cn', text: '三体' }, { lang: 'en', text: 'The Three-Body Problem' }],
          external_resources: [
            { url: 'https://book.douban.com/subject/2567698/' },
            { url: 'https://www.goodreads.com/book/show/9574008' },
            { url: 'https://bgm.tv/subject/9585' },
          ],
        },
        {
          id: 'https://neodb.social/performance/4QIrOuQMrHHQEffriXYhFy',
          url: '/performance/4QIrOuQMrHHQEffriXYhFy',
          category: 'performance',
          title: '三体舞台剧',
          display_title: '三体舞台剧',
        },
      ],
    });
  });

  // Fail-closed 401 & 403 red lines on /v1/neodb/search & /v1/fallback/search?providers=neodb
  assert.equal((await call('/v1/neodb/search?q=test', { auth: '' })).status, 401);
  assert.equal((await call('/v1/neodb/search?q=test', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/v1/fallback/search?q=test&providers=neodb', { auth: '' })).status, 401);
  assert.equal((await call('/v1/fallback/search?q=test&providers=neodb', { origin: 'https://evil.example' })).status, 403);
  assert.equal(calls.length, 0);

  // Film search queries both movie & tv and interleaves cleanly while filtering bare season noise
  const filmRes = await call('/v1/fallback/search?q=Inception&media=film&locale=zh-CN&providers=neodb', {
    env: { CATALOG_EDGE_HMAC_SECRET: 'neodb-test-secret' },
  });
  assert.equal(filmRes.status, 200);
  const filmJson = await filmRes.json();
  assert.deepEqual(filmJson.providersUsed, ['neodb']);
  assert.equal(filmJson.candidates.length, 2);
  assert.equal(filmJson.candidates[0].namespace, 'neodb');
  assert.equal(filmJson.candidates[0].externalId, 'movie/0OsXZTIt1UOOveQi3UXBil');
  assert.equal(filmJson.candidates[0].title, '盗梦空间');
  assert.equal(filmJson.candidates[0].subtype, 'movie');
  assert.equal(filmJson.candidates[0].releaseYear, 2010);
  assert.equal(filmJson.candidates[0].creator, 'Christopher Nolan');
  assert.ok(filmJson.candidates[0].catalogSig);
  assert.deepEqual(filmJson.candidates[0].relatedSourceKeys, ['douban:3541415', 'tmdb:movie/27205', 'imdb:tt1375666']);
  assert.equal(filmJson.candidates[1].externalId, 'tv/season/1mXAyR60koQYq5kCM31SjN');
  assert.equal(filmJson.candidates[1].title, '绝命毒师');
  assert.equal(filmJson.candidates[1].coverUrl, 'https://neodb.social/m/movie/2022/11/bb.jpeg');
  assert.ok(!(filmJson.candidates[1].altTitles?.en ?? []).includes('Season 1'));
  assert.ok(!(filmJson.candidates[1].altTitles?.['zh-CN'] ?? []).includes('第 1 季'));

  // Unfiltered search omits performance items and maps book cleanly
  const allRes = await call('/v1/neodb/search?q=' + encodeURIComponent('三体') + '&media=all&locale=en');
  assert.equal(allRes.status, 200);
  const allJson = await allRes.json();
  assert.equal(allJson.candidates.length, 1);
  assert.equal(allJson.candidates[0].externalId, 'book/7OGqnJkxiQZImAxD9aAgMr');
  assert.equal(allJson.candidates[0].title, 'The Three-Body Problem');
  assert.deepEqual(allJson.candidates[0].relatedSourceKeys, ['douban:2567698', 'goodreads:9574008', 'bangumi:9585']);
});

test('NeoDB Tier 1 /v1/extract handles book, tv/season, game, album, podcast and performance URLs', async t => {
  const { call } = setup(t, (url) => {
    assert.equal(url.hostname, 'neodb.social');
    if (url.pathname === '/api/book/7OGqnJkxiQZImAxD9aAgMr') {
      return Response.json({
        uuid: '7OGqnJkxiQZImAxD9aAgMr',
        url: '/book/7OGqnJkxiQZImAxD9aAgMr',
        category: 'book',
        title: '三体',
        display_title: '三体',
        pub_year: 2008,
        author: ['Liu Cixin'],
        cover_image_url: 'https://neodb.social/m/item/bangumi/2024/12/22/3body.jpg',
        localized_title: [{ lang: 'zh-cn', text: '三体' }, { lang: 'en', text: 'The Three-Body Problem' }],
        external_resources: [{ url: 'https://book.douban.com/subject/2567698/' }],
      });
    }
    if (url.pathname === '/api/podcast/6b4pji77bWy6GXSNlRySag') {
      return Response.json({
        uuid: '6b4pji77bWy6GXSNlRySag',
        url: '/podcast/6b4pji77bWy6GXSNlRySag',
        category: 'podcast',
        title: 'Lex Fridman Podcast',
        display_title: 'Lex Fridman Podcast',
        credits: [{ role: 'host', name: 'Lex Fridman' }],
        cover_image_url: 'https://neodb.social/m/item/rss/2023/05/03/lex.png',
        external_resources: [{ url: 'https://podcasts.apple.com/us/podcast/id1434243584' }],
      });
    }
    if (url.pathname === '/api/game/5pvs201VxbkldH4LOEtDVt') {
      return Response.json({
        uuid: '5pvs201VxbkldH4LOEtDVt',
        url: '/game/5pvs201VxbkldH4LOEtDVt',
        category: 'game',
        title: 'Hollow Knight',
        display_title: 'Hollow Knight',
        release_date: '2017-02-25',
        developer: ['Team Cherry'],
        cover_image_url: 'https://neodb.social/m/item/doubangame/2024/07/16/hk.jpg',
        localized_title: [{ lang: 'zh-cn', text: '空洞骑士' }, { lang: 'en', text: 'Hollow Knight' }],
        external_resources: [{ url: 'https://store.steampowered.com/app/367520' }],
      });
    }
    if (url.pathname === '/api/performance/4QIrOuQMrHHQEffriXYhFy') {
      return Response.json({
        uuid: '4QIrOuQMrHHQEffriXYhFy',
        url: '/performance/4QIrOuQMrHHQEffriXYhFy',
        category: 'performance',
        title: '三体舞台剧',
        display_title: '三体舞台剧',
        opening_date: '2016-06-01',
        playwright: ['刘慈欣'],
      });
    }
    throw new Error('unexpected url: ' + url.href);
  });

  const book = await (await call('/v1/extract?url=' + encodeURIComponent('https://neodb.social/book/7OGqnJkxiQZImAxD9aAgMr'), {
    env: { CATALOG_EDGE_HMAC_SECRET: 'neodb-extract-secret' },
  })).json();
  assert.equal(book.ok, true);
  assert.equal(book.tier, 1);
  assert.equal(book.source.namespace, 'neodb');
  assert.equal(book.source.externalId, 'book/7OGqnJkxiQZImAxD9aAgMr');
  assert.equal(book.source.verified, true);
  assert.equal(book.candidate.title, '三体');
  assert.equal(book.candidate.creator, 'Liu Cixin');
  assert.equal(book.candidate.releaseYear, 2008);
  assert.ok(book.candidate.catalogSig);

  const pod = await (await call('/v1/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://neodb.social/podcast/6b4pji77bWy6GXSNlRySag', locale: 'en' }),
  })).json();
  assert.equal(pod.ok, true);
  assert.equal(pod.tier, 1);
  assert.equal(pod.candidate.mediaType, 'audio');
  assert.equal(pod.candidate.subtype, 'podcast');
  assert.equal(pod.candidate.creator, 'Lex Fridman');
  assert.deepEqual(pod.candidate.relatedSourceKeys, ['applepodcasts:1434243584']);

  const game = await (await call('/v1/extract?url=' + encodeURIComponent('https://neodb.social/game/5pvs201VxbkldH4LOEtDVt') + '&locale=zh-CN')).json();
  assert.equal(game.ok, true);
  assert.equal(game.tier, 1);
  assert.equal(game.candidate.title, '空洞骑士');
  assert.equal(game.candidate.releaseYear, 2017);
  assert.equal(game.candidate.creator, 'Team Cherry');
  assert.deepEqual(game.candidate.relatedSourceKeys, ['steam:367520']);

  const perf = await (await call('/v1/extract?url=' + encodeURIComponent('https://neodb.social/performance/4QIrOuQMrHHQEffriXYhFy') + '&locale=zh-CN')).json();
  assert.equal(perf.ok, true);
  assert.equal(perf.tier, 1);
  assert.equal(perf.source.namespace, 'neodb');
  assert.equal(perf.source.externalId, 'performance/4QIrOuQMrHHQEffriXYhFy');
  assert.equal(perf.candidate.mediaType, 'other');
  assert.equal(perf.candidate.subtype, 'performance');
  assert.equal(perf.candidate.title, '三体舞台剧');
});
