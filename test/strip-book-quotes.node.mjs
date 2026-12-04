import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from '../src/index.ts';
import { stripOuterBookQuotes } from '../src/catalog.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-edge-static-key';

function setup(t, upstream) {
  const pending = [];
  const cache = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => upstream(new URL(url), init));
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        match: async key => cache.get(key)?.clone(),
        put: async (key, response) => {
          cache.set(key, response.clone());
        },
      },
    },
  });
  t.after(() => {
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  const call = async (path, { env = {} } = {}) => {
    const mergedEnv = { CATALOG_EDGE_API_KEYS: TEST_API_KEY, ...env };
    const result = await worker.fetch(
      new Request(BASE + path, {
        method: 'GET',
        headers: { origin: SITE, authorization: `Bearer ${TEST_API_KEY}` },
      }),
      mergedEnv,
      { waitUntil: promise => { pending.push(promise); } },
    );
    await Promise.all(pending.splice(0));
    return result;
  };
  return { call, cache };
}

test('stripOuterBookQuotes strips matching outer pairs only and preserves multi-quote titles', () => {
  assert.equal(stripOuterBookQuotes('《都市：天际线2》'), '都市：天际线2');
  assert.equal(stripOuterBookQuotes('『千と千尋の神隠し』'), '千と千尋の神隠し');
  assert.equal(stripOuterBookQuotes('《A》与《B》'), '《A》与《B》');
  assert.equal(stripOuterBookQuotes('『A』と『B』'), '『A』と『B』');
});

test('/v1/steam/search strips outer 《...》 and 『...』, signs clean title, and preserves 《A》与《B》', async t => {
  const secret = 'wave265-worker-secret';
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { call, cache } = setup(t, async url => {
    assert.equal(url.hostname, 'store.steampowered.com');
    return Response.json({
      items: [
        { id: 949230, name: '《都市：天际线2》', tiny_image: 'https://cdn.steamstatic.com/1.jpg' },
        { id: 949231, name: '《A》与《B》', tiny_image: 'https://cdn.steamstatic.com/2.jpg' },
        { id: 949232, name: '『千と千尋』', tiny_image: 'https://cdn.steamstatic.com/3.jpg' },
      ],
    });
  });

  const res = await call('/v1/steam/search?q=cities&locale=zh-CN', {
    env: { CATALOG_EDGE_HMAC_SECRET: secret },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.candidates.length, 3);
  assert.equal(body.candidates[0].title, '都市：天际线2');
  assert.deepEqual(body.candidates[0].altTitles, { 'zh-CN': ['都市：天际线2'] });
  assert.equal(body.candidates[1].title, '《A》与《B》');
  assert.deepEqual(body.candidates[1].altTitles, { 'zh-CN': ['《A》与《B》'] });
  assert.equal(body.candidates[2].title, '千と千尋');
  assert.deepEqual(body.candidates[2].altTitles, { 'zh-CN': ['千と千尋'] });

  const expiry = Math.floor(now / 1000) + 600;
  const expectedSig =
    expiry +
    '.' +
    createHmac('sha256', secret)
      .update(
        JSON.stringify([
          expiry,
          'steam',
          '949230',
          'https://store.steampowered.com/app/949230/',
          '都市：天际线2',
          [['zh-CN', ['都市：天际线2']]],
          'game',
          '',
          '',
          null,
          false,
        ]),
      )
      .digest('base64url');
  assert.equal(body.candidates[0].catalogSig, expectedSig);

  // Legacy stale cached search entry still carrying 《...》 is normalized before signing
  const staleKey = BASE + '/__catalog-cache/v5/steam?q=legacy&locale=zh-CN&media=all';
  cache.set(
    staleKey,
    Response.json([
      {
        namespace: 'steam',
        externalId: '949230',
        title: '《都市：天际线2》',
        altTitles: { 'zh-CN': ['《都市：天际线2》'] },
        mediaType: 'game',
        canonicalUrl: 'https://store.steampowered.com/app/949230/',
        isNsfw: false,
      },
    ]),
  );
  const staleRes = await call('/v1/steam/search?q=legacy&locale=zh-CN', {
    env: { CATALOG_EDGE_HMAC_SECRET: secret },
  });
  const staleBody = await staleRes.json();
  assert.equal(staleBody.cached, true);
  assert.equal(staleBody.candidates[0].title, '都市：天际线2');
  assert.deepEqual(staleBody.candidates[0].altTitles, { 'zh-CN': ['都市：天际线2'] });
  assert.equal(staleBody.candidates[0].catalogSig, expectedSig);
});

test('/v1/extract strips outer book quotes on Steam Tier 1 extraction and preserves 《A》与《B》', async t => {
  const { call } = setup(t, async url => {
    if (url.searchParams.get('appids') === '949230') {
      return Response.json({
        '949230': {
          success: true,
          data: {
            name: '《都市：天际线2》',
            developers: ['Colossal Order'],
            release_date: { date: '24 Oct, 2023' },
            required_age: 0,
          },
        },
      });
    }
    return Response.json({
      '949231': {
        success: true,
        data: {
          name: '《A》与《B》',
          developers: ['Studio'],
          release_date: { date: '1 Jan, 2024' },
          required_age: 0,
        },
      },
    });
  });

  const res1 = await call(
    '/v1/extract?url=' + encodeURIComponent('https://store.steampowered.com/app/949230/') + '&locale=zh-CN',
  );
  assert.equal(res1.status, 200);
  const data1 = await res1.json();
  assert.equal(data1.ok, true);
  assert.equal(data1.candidate.title, '都市：天际线2');
  assert.deepEqual(data1.candidate.altTitles, { 'zh-CN': ['都市：天际线2'] });

  const res2 = await call(
    '/v1/extract?url=' + encodeURIComponent('https://store.steampowered.com/app/949231/') + '&locale=zh-CN',
  );
  assert.equal(res2.status, 200);
  const data2 = await res2.json();
  assert.equal(data2.ok, true);
  assert.equal(data2.candidate.title, '《A》与《B》');
});
