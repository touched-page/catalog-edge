import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const STEAM = '/v1/steam/search?q=Game';
const STEAM_DATA = { items: [{ id: 123, name: 'Game', tiny_image: 'https://cdn.steamstatic.com/thumb.jpg' }] };
const TEST_API_KEY = 'test-edge-static-key';

function setup(t, upstream) {
  const calls = [], pending = [], cache = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: new URL(url), init });
    return upstream?.(new URL(url), init) ?? Response.json(STEAM_DATA);
  });
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { default: {
      match: async key => cache.get(key)?.clone(),
      put: async (key, response) => { cache.set(key, response.clone()); },
    } },
  });
  t.after(() => {
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  const call = async (path, { origin = SITE, method = 'GET', env = {}, headers = {}, auth = TEST_API_KEY } = {}) => {
    const mergedEnv = { CATALOG_EDGE_API_KEYS: `${TEST_API_KEY},user-secret`, ...env };
    const authHeaders = auth ? { authorization: `Bearer ${auth}` } : {};
    const result = await worker.fetch(new Request(BASE + path, {
      method, headers: { ...(origin !== null ? { origin } : {}), ...authHeaders, ...headers },
    }), mergedEnv, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending.splice(0));
    return result;
  };
  return { call, calls, cache };
}

test('rejects unknown routes, absent or nonexact origins, unapproved methods, headers and query fields before upstream/cache', async t => {
  const { call, calls, cache } = setup(t);
  for (const path of ['/', '/v1/steam/search-extra?q=Game', '/v1/steam/search/?q=Game', '/__catalog-cache/v1/steam?q=Game']) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call(STEAM, { origin: null, method: 'OPTIONS', headers: { 'access-control-request-method': 'GET' } })).status, 403);
  for (const origin of ['', 'null', 'https://touched.page.example', 'https://touched.page:444', 'https://evil.example']) {
    const response = await call(STEAM, { origin, env: { ALLOWED_ORIGINS: '*' } });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  for (const method of ['POST', 'HEAD', 'DELETE']) assert.equal((await call(STEAM, { method })).status, 405);
  for (const query of ['', 'q=', `q=${'x'.repeat(121)}`, 'q=a&q=b', 'q=x&url=https://test.example', 'q=x&limit=200', 'q=x&locale=fr', 'q=x&media=bad']) {
    assert.equal((await call(`/v1/steam/search?${query}`)).status, 400);
  }
  assert.equal((await call('/v1/fallback/search?q=x&providers=steam')).status, 400);
  assert.equal((await call('/v1/fallback/search?q=x&provider=steam')).status, 400);
  assert.equal((await call('/v1/fallback/search?q=x&provider=bangumi&providers=vndb')).status, 400);
  const allowed = await call(STEAM, {
    method: 'OPTIONS', headers: { 'access-control-request-method': 'GET', 'access-control-request-headers': 'Accept, Authorization, X-API-Key' },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), SITE);
  assert.equal(allowed.headers.get('access-control-allow-headers'), 'Content-Type, Authorization, X-API-Key');
  assert.equal(allowed.headers.get('access-control-max-age'), '86400');
  assert.equal(allowed.headers.get('access-control-allow-credentials'), null);
  for (const headers of [
    { 'access-control-request-method': 'POST' },
    { 'access-control-request-method': 'GET', 'access-control-request-headers': 'X-Custom-Header' },
  ]) assert.equal((await call(STEAM, { method: 'OPTIONS', headers })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal(cache.size, 0);
});

test('stores unsigned 24h metadata, freshly signs cache hits, and never caches origin-specific responses', async t => {
  const { call, calls, cache } = setup(t);
  const secret = 'test-edge-key';
  const customOrigin = 'https://node.example:8443';
  const env = { ALLOWED_ORIGINS: customOrigin, CATALOG_EDGE_HMAC_SECRET: ' ' + secret + ' ' };
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const first = await call(STEAM, {
    env, headers: { cookie: 'secret-cookie', authorization: 'Bearer user-secret', range: 'bytes=0-8' },
  });
  const a = (await first.json()).candidates[0];
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual([...cache].map(([key, res]) => [key, res.headers.get('cache-control')]), [
    [BASE + '/__catalog-cache/v6/steam?q=Game&locale=zh-CN&media=all', 'public, max-age=86400'],
  ]);
  const cachedResponse = [...cache.values()][0];
  assert.equal(cachedResponse.headers.get('access-control-allow-origin'), null);
  assert.equal((await cachedResponse.clone().json())[0].catalogSig, undefined);
  assert.equal(calls[0].url.hostname, 'store.steampowered.com');
  assert.equal(calls[0].init.redirect, 'manual');
  for (const header of ['cookie', 'authorization', 'origin', 'range']) assert.equal(calls[0].init.headers.get(header), null);
  now += 601_000;
  const hit = await call('/v1/steam/search?limit=1&locale=zh-CN&q=++Game++', { origin: customOrigin, env });
  const body = await hit.json(), b = body.candidates[0];
  assert.equal(hit.headers.get('access-control-allow-origin'), customOrigin);
  assert.equal(hit.headers.get('vary'), 'Origin, Authorization');
  assert.equal(body.cached, true);
  assert.equal(calls.length, 1);
  const expiry = Math.floor(now / 1000) + 600;
  assert.equal(b.catalogSig, expiry + '.' + createHmac('sha256', secret).update(JSON.stringify([
    expiry, 'steam', '123', 'https://store.steampowered.com/app/123/', 'Game', [['zh-CN', ['Game']]],
    'game', '', '', null, false,
  ])).digest('base64url'));
  assert.notEqual(a.catalogSig, b.catalogSig);
  assert.equal((await call(STEAM, { origin: customOrigin })).status, 403);
  assert.equal((await (await call(STEAM)).json()).candidates[0].catalogSig, undefined);
});

test('queries only selected and applicable fallback providers, accepts complete empty results, and retries failures', async t => {
  let googleFails = true;
  const { call, calls } = setup(t, (url, init) => {
    if (url.hostname === 'api.bgm.tv') {
      assert.deepEqual(JSON.parse(init.body), { keyword: 'A & B', sort: 'match', filter: { type: [1] } });
      return Response.json({ data: [{ id: 99, name: '日本語の作品', name_cn: '测试', type: 1, nsfw: true, images: { large: 'http://lain.bgm.tv/test' } }] });
    }
    if (url.hostname === 'www.googleapis.com') {
      assert.equal(url.searchParams.get('q'), 'A & B');
      assert.equal(url.searchParams.get('key'), 'worker-only');
      if (googleFails) return Response.redirect('https://unexpected.example/path');
      return Response.json({ totalItems: 0 });
    }
    throw new Error('unexpected upstream');
  });
  const path = '/v1/fallback/search?providers=bangumi,googlebooks,itunes&q=A+%26+B&media=book';
  const opts = { env: { GOOGLE_BOOKS_API_KEY: 'worker-only' } };
  const first = await (await call(path, opts)).json();
  assert.deepEqual(first.providersUsed, ['bangumi']);
  assert.deepEqual(first.degradedProviders, ['googlebooks']);
  assert.equal(first.candidates[0].isNsfw, true);
  assert.equal(first.candidates[0].coverUrl, 'https://lain.bgm.tv/test');
  googleFails = false;
  const second = await (await call(path, opts)).json();
  assert.deepEqual(second.providersUsed, ['bangumi', 'googlebooks']);
  assert.deepEqual(second.degradedProviders, []);
  assert.equal(second.cached, false);
  assert.equal((await (await call(path, opts)).json()).cached, true);
  assert.deepEqual(calls.map(({ url }) => url.hostname), ['api.bgm.tv', 'www.googleapis.com', 'www.googleapis.com']);
});

test('maps keyed catalogs and isolates credentials and provider requests', async t => {
  const { call, calls } = setup(t, (url, init) => {
    if (url.hostname === 'api.themoviedb.org') {
      assert.equal(init.headers.get('authorization'), 'Bearer tmdb-key');
      assert.equal(url.searchParams.get('include_adult'), 'false');
      return Response.json({ results: [{ media_type: 'movie', id: 603, title: 'The Matrix', poster_path: '/poster.jpg' }] });
    }
    if (url.hostname === 'id.twitch.tv') {
      assert.equal(init.body.get('client_secret'), 'igdb-secret');
      return Response.json({ access_token: 'access-token', expires_in: 3600 });
    }
    assert.equal(url.href, 'https://api.igdb.com/v4/games');
    assert.equal(init.headers.get('authorization'), 'Bearer access-token');
    assert.equal(init.headers.get('client-id'), 'igdb-id');
    assert.match(init.body, /^search "test ; encoded"; fields /);
    return Response.json([{ id: 5, slug: 'test-game', name: 'Test Game', themes: [42] }]);
  });
  assert.deepEqual((await (await call('/v1/tmdb/search?q=test')).json()).providersUsed, []);
  const tmdb = await (await call('/v1/tmdb/search?q=test', { env: { TMDB_API_TOKEN: 'tmdb-key' } })).json();
  assert.equal(tmdb.candidates[0].canonicalUrl, 'https://www.themoviedb.org/movie/603');
  const igdb = await (await call('/v1/igdb/search?q=test%22%3B+encoded', {
    env: { IGDB_CLIENT_ID: 'igdb-id', IGDB_CLIENT_SECRET: 'igdb-secret' },
  })).json();
  assert.equal(igdb.candidates[0].externalId, 'test-game');
  assert.equal(igdb.candidates[0].isNsfw, true);
  assert.equal(calls.length, 3);
  assert.doesNotMatch(JSON.stringify({ tmdb, igdb }), /tmdb-key|igdb-secret|access-token/);
});

test('normalizes the remaining free adapters and rejects oversized payloads', async t => {
  const { call } = setup(t, (url, init) => {
    if (url.hostname === 'api.vndb.org') {
      assert.deepEqual(JSON.parse(init.body).filters, ['search', '=', 'test']);
      return Response.json({ results: [{ id: 'v1', title: 'Visual Novel', image: { sexual: 1 } }] });
    }
    if (url.hostname === 'itunes.apple.com') {
      return Response.json({ results: [{ collectionId: 42, collectionName: 'Album', artworkUrl100: 'https://is1.mzstatic.com/100x100bb.jpg' }] });
    }
    return new Response(' '.repeat(513 * 1024));
  });
  const data = await (await call('/v1/fallback/search?q=test&providers=vndb,itunes,googlebooks')).json();
  assert.deepEqual(data.candidates.map(c => c.namespace), ['vndb', 'applemusic']);
  assert.equal(data.candidates[0].isNsfw, true);
  assert.equal(data.candidates[1].coverUrl, 'https://is1.mzstatic.com/600x600bb.jpg');
  assert.deepEqual(data.degradedProviders, ['googlebooks']);
  const single = await (await call('/v1/fallback/search?q=test&provider=vndb')).json();
  assert.deepEqual(single.providersUsed, ['vndb']);
  assert.deepEqual(single.candidates.map(c => c.namespace), ['vndb']);
});

test('itunes fallback queries both songs and albums in parallel without country=CN and keeps externalIds disjoint', async t => {
  const { call, calls } = setup(t, (url) => {
    assert.equal(url.hostname, 'itunes.apple.com');
    assert.equal(url.searchParams.get('media'), 'music');
    assert.equal(url.searchParams.get('country'), null);
    if (url.searchParams.get('entity') === 'song') {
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
    if (url.searchParams.get('entity') === 'album') {
      return Response.json({
        results: [{
          wrapperType: 'collection',
          collectionId: 157888058,
          collectionName: '私奔',
          artistName: 'Bobby Chen',
          releaseDate: '1991-08-14T07:00:00Z',
          artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/y/100x100bb.jpg',
        }],
      });
    }
    throw new Error('unexpected entity ' + url.href);
  });
  const res = await (await call('/v1/fallback/search?q=%E7%A7%81%E5%A5%94&media=audio&providers=itunes')).json();
  assert.deepEqual(res.providersUsed, ['itunes']);
  assert.deepEqual(res.degradedProviders, []);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    res.candidates.map(c => ({
      externalId: c.externalId,
      title: c.title,
      subtype: c.subtype,
      creator: c.creator,
      albumTitle: c.albumTitle,
      canonicalUrl: c.canonicalUrl,
      coverUrl: c.coverUrl,
    })),
    [
      {
        externalId: 'song/1845819875',
        title: '私奔',
        subtype: 'single',
        creator: 'Jun Zheng',
        albumTitle: '长安长安',
        canonicalUrl: 'https://music.apple.com/song/1845819875',
        coverUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg',
      },
      {
        externalId: '157888058',
        title: '私奔',
        subtype: 'album',
        creator: 'Bobby Chen',
        albumTitle: undefined,
        canonicalUrl: 'https://music.apple.com/album/157888058',
        coverUrl: 'https://is1-ssl.mzstatic.com/image/thumb/y/600x600bb.jpg',
      },
    ],
  );
});
