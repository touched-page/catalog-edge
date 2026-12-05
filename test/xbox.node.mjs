import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-xbox-static-key';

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

test('Xbox search enforces 401/403 auth & origin red lines, filters DLC/apps, normalizes covers/titles/years, and merges DisplayCatalog + Apps Store', async t => {
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'displaycatalog.mp.microsoft.com' && url.pathname === '/v7.0/productFamilies/Games/products') {
      const q = url.searchParams.get('query');
      const market = url.searchParams.get('market');
      const languages = url.searchParams.get('languages');
      if (q === 'Halo') {
        assert.equal(market, 'US');
        assert.equal(languages, 'zh-CN,en-US');
        assert.equal(url.searchParams.get('$top'), '10');
        return Response.json({
          Products: [
            {
              ProductId: '9pp5g1f0c2b6',
              ProductFamily: 'Games',
              ProductKind: 'Game',
              LocalizedProperties: [{
                Language: 'zh-hans',
                ProductTitle: '《光环：无限》',
                DeveloperName: '343 Industries',
                PublisherName: 'Xbox Game Studios',
                Images: [
                  { ImagePurpose: 'BoxArt', Width: 1080, Height: 1080, Uri: '//store-images.s-microsoft.com/image/halo-box.jpg' },
                  { ImagePurpose: 'BrandedKeyArt', Width: 584, Height: 800, Uri: '//store-images.s-microsoft.com/image/halo-keyart.jpg' },
                  { ImagePurpose: 'Poster', Width: 1440, Height: 2160, Uri: '//store-images.s-microsoft.com/image/halo-poster.jpg' },
                ],
              }],
              MarketProperties: [{ OriginalReleaseDate: '2021-11-15T18:00:00.0000000Z' }],
            },
            {
              ProductId: '9DLC00000001',
              ProductFamily: 'Games',
              ProductKind: 'Durable',
              LocalizedProperties: [{ ProductTitle: 'Halo Infinite Campaign Add-On' }],
              MarketProperties: [{ OriginalReleaseDate: '2021-12-08T00:00:00Z' }],
            },
            {
              ProductId: '9FUTURE00001',
              ProductFamily: 'Games',
              ProductKind: 'Game',
              LocalizedProperties: [{
                ProductTitle: 'Halo Unreleased Placeholder',
                PublisherName: 'Xbox Game Studios',
                Images: [{ ImagePurpose: 'BoxArt', Width: 1080, Height: 1080, Uri: '//store-images.s-microsoft.com/image/unreleased.jpg' }],
              }],
              MarketProperties: [{ OriginalReleaseDate: '9998-12-30T00:00:00Z' }],
            },
          ],
        });
      }
      if (q === '光环') {
        assert.equal(market, 'US');
        assert.equal(languages, 'zh-CN,en-US');
        return Response.json({ Products: [] });
      }
      if (q === 'ペルソナ') {
        assert.equal(market, 'JP');
        assert.equal(languages, 'ja-JP,en-US');
        return Response.json({ Products: [] });
      }
      return Response.json({ Products: [] });
    }
    if (url.hostname === 'apps.microsoft.com' && url.pathname === '/api/products/search') {
      const q = url.searchParams.get('query');
      assert.equal(url.searchParams.get('mediaType'), 'games');
      if (q === 'Halo') {
        return Response.json({
          productsList: [
            {
              productId: '9pp5g1f0c2b6',
              title: 'Halo Infinite (Apps Store Fallback)',
              publisherName: 'Apps Fallback Pub',
              posterArtUrl: 'https://store-images.s-microsoft.com/image/apps-halo-poster.jpg',
              releaseDateUtc: '2021-11-15T18:00:00Z',
              isApplication: false,
            },
            {
              productId: '9ntm9hxnlszx',
              title: '《光环：士官长合集》',
              publisherName: 'Xbox Game Studios',
              images: [
                { imageType: 'BoxArt', url: '//store-images.s-microsoft.com/image/mcc-box.jpg', width: 1080, height: 1080 },
                { imageType: 'Poster', url: '//store-images.s-microsoft.com/image/mcc-poster.jpg', width: 1440, height: 2160 },
              ],
              releaseDateUtc: '2019-12-03T18:00:00Z',
              isApplication: false,
            },
            {
              productId: '9app00000001',
              title: 'Xbox Companion App',
              isApplication: true,
              publisherName: 'Microsoft',
            },
            {
              productId: '9addon000001',
              title: 'Halo Map Pack',
              categories: ['Add-on'],
              isApplication: false,
            },
          ],
        });
      }
      if (q === '光环') {
        assert.equal(url.searchParams.get('gl'), 'US');
        assert.equal(url.searchParams.get('hl'), 'zh-cn');
        return Response.json({
          productsList: [
            {
              productId: '9nwqmvsb63n4',
              title: '《光环：战斗进化》',
              publisherName: 'Xbox Game Studios',
              posterArtUrl: '//store-images.s-microsoft.com/image/cea-poster.jpg',
              boxArtUrl: '//store-images.s-microsoft.com/image/cea-box.jpg',
              releaseDateUtc: '2020-03-03T18:00:00Z',
              isApplication: false,
            },
            {
              productId: '9addonzh0001',
              title: '车辆通行证',
              categories: ['加载项'],
              isApplication: false,
            },
          ],
        });
      }
      if (q === 'ペルソナ') {
        assert.equal(url.searchParams.get('gl'), 'JP');
        assert.equal(url.searchParams.get('hl'), 'ja-jp');
        return Response.json({
          productsList: [{
            productId: '9nkk6z0k3rh2',
            title: 'ペルソナ３ リロード',
            publisherName: 'ATLUS',
            posterArtUrl: 'https://store-images.s-microsoft.com/image/p3r-poster.jpg',
            releaseDateUtc: '2024-02-02T00:00:00Z',
            isApplication: false,
          }],
        });
      }
      return Response.json({ productsList: [] });
    }
    throw new Error('unexpected url: ' + url.href);
  });

  // Fail-closed 401 & 403 red lines on /v1/xbox/search & /v1/fallback/search?providers=xbox
  assert.equal((await call('/v1/xbox/search?q=Halo', { auth: '' })).status, 401);
  assert.equal((await call('/v1/xbox/search?q=Halo', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/v1/fallback/search?q=Halo&providers=xbox', { auth: '' })).status, 401);
  assert.equal((await call('/v1/fallback/search?q=Halo&providers=xbox', { origin: 'https://evil.example' })).status, 403);
  assert.equal(calls.length, 0);

  // Hybrid search merges DisplayCatalog + Apps Store, prefers DisplayCatalog, filters Durable/App/Add-on, strips 《...》, guards 9998
  const haloRes = await call('/v1/xbox/search?q=Halo&locale=zh-CN', {
    env: { CATALOG_EDGE_HMAC_SECRET: 'xbox-test-secret' },
  });
  assert.equal(haloRes.status, 200);
  const haloJson = await haloRes.json();
  assert.deepEqual(haloJson.providersUsed, ['xbox']);
  assert.deepEqual(haloJson.degradedProviders, []);
  assert.equal(haloJson.candidates.length, 3);

  const [infinite, unreleased, mcc] = haloJson.candidates;
  assert.equal(infinite.namespace, 'xbox');
  assert.equal(infinite.externalId, '9PP5G1F0C2B6');
  assert.equal(infinite.title, '光环：无限');
  assert.equal(infinite.mediaType, 'game');
  assert.equal(infinite.creator, '343 Industries');
  assert.equal(infinite.releaseYear, 2021);
  assert.equal(infinite.coverUrl, 'https://store-images.s-microsoft.com/image/halo-poster.jpg');
  assert.equal(infinite.coverFallbackUrl, 'https://store-images.s-microsoft.com/image/halo-keyart.jpg');
  assert.equal(infinite.canonicalUrl, 'https://www.xbox.com/games/store/_/9PP5G1F0C2B6');
  assert.equal(infinite.isNsfw, false);
  assert.ok(infinite.catalogSig);

  assert.equal(unreleased.externalId, '9FUTURE00001');
  assert.equal(unreleased.releaseYear, undefined);
  assert.equal(unreleased.coverUrl, 'https://store-images.s-microsoft.com/image/unreleased.jpg');

  assert.equal(mcc.externalId, '9NTM9HXNLSZX');
  assert.equal(mcc.title, '光环：士官长合集');
  assert.equal(mcc.creator, 'Xbox Game Studios');
  assert.equal(mcc.releaseYear, 2019);
  assert.equal(mcc.coverUrl, 'https://store-images.s-microsoft.com/image/mcc-poster.jpg');
  assert.equal(mcc.coverFallbackUrl, 'https://store-images.s-microsoft.com/image/mcc-box.jpg');
  assert.equal(mcc.canonicalUrl, 'https://www.xbox.com/games/store/_/9NTM9HXNLSZX');

  // Fallback endpoint with Han query where DisplayCatalog returns 0 -> returns Apps Store hits cleanly
  const zhRes = await call('/v1/fallback/search?q=' + encodeURIComponent('光环') + '&providers=xbox&locale=zh-CN', {
    env: { CATALOG_EDGE_HMAC_SECRET: 'xbox-test-secret' },
  });
  assert.equal(zhRes.status, 200);
  const zhJson = await zhRes.json();
  assert.deepEqual(zhJson.providersUsed, ['xbox']);
  assert.equal(zhJson.candidates.length, 1);
  assert.equal(zhJson.candidates[0].externalId, '9NWQMVSB63N4');
  assert.equal(zhJson.candidates[0].title, '光环：战斗进化');
  assert.equal(zhJson.candidates[0].coverUrl, 'https://store-images.s-microsoft.com/image/cea-poster.jpg');
  assert.equal(zhJson.candidates[0].coverFallbackUrl, 'https://store-images.s-microsoft.com/image/cea-box.jpg');
  assert.ok(zhJson.candidates[0].catalogSig);

  // JP Kana query hits JP/ja-JP/ja-jp when DisplayCatalog returns 0
  const jpRes = await call('/v1/xbox/search?q=' + encodeURIComponent('ペルソナ') + '&locale=zh-CN');
  assert.equal(jpRes.status, 200);
  const jpJson = await jpRes.json();
  assert.equal(jpJson.candidates.length, 1);
  assert.equal(jpJson.candidates[0].externalId, '9NKK6Z0K3RH2');
  assert.equal(jpJson.candidates[0].title, 'ペルソナ３ リロード');
  assert.equal(jpJson.candidates[0].creator, 'ATLUS');
  assert.equal(jpJson.candidates[0].releaseYear, 2024);
  assert.deepEqual(jpJson.candidates[0].altTitles, { ja: ['ペルソナ３ リロード'] });
});

test('Xbox Tier 1 /v1/extract handles xbox.com, lowercase BigIds, apps.microsoft.com, microsoft.com, multilingual altTitles, JP market fallback, and NeoDB external resources', async t => {
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'displaycatalog.mp.microsoft.com' && url.pathname === '/v7.0/products') {
      const bigId = url.searchParams.get('bigIds');
      const market = url.searchParams.get('market');
      const lang = url.searchParams.get('languages');
      if (bigId === '9PP5G1F0C2B6') {
        assert.equal(market, 'US');
        const byLang = {
          'zh-CN': { lang: 'zh-hans', title: '《光环：无限》' },
          'en-US': { lang: 'en', title: 'Halo Infinite' },
          'ja-JP': { lang: 'ja', title: 'ヘイロー・インフィニット' },
          'ko-KR': { lang: 'ko', title: '헤일로 인피니트' },
        };
        const hit = byLang[lang] ?? byLang['en-US'];
        return Response.json({
          Products: [{
            ProductId: '9PP5G1F0C2B6',
            ProductFamily: 'Games',
            ProductKind: 'Game',
            LocalizedProperties: [{
              Language: hit.lang,
              ProductTitle: hit.title,
              DeveloperName: '343 Industries',
              PublisherName: 'Xbox Game Studios',
              Images: [
                { ImagePurpose: 'BoxArt', Width: 1080, Height: 1080, Uri: '//store-images.s-microsoft.com/image/hi-box.jpg' },
                { ImagePurpose: 'BrandedKeyArt', Width: 584, Height: 800, Uri: '//store-images.s-microsoft.com/image/hi-key.jpg' },
                { ImagePurpose: 'Poster', Width: 1440, Height: 2160, Uri: '//store-images.s-microsoft.com/image/hi-poster.jpg' },
              ],
            }],
            MarketProperties: [{ OriginalReleaseDate: '2021-11-15T18:00:00.0000000Z' }],
          }],
        });
      }
      if (bigId === '9MW9469V91LM') {
        assert.equal(market, 'US');
        const byLang = {
          'zh-CN': { lang: 'zh-hans', title: '空洞骑士：虚空之心版' },
          'en-US': { lang: 'en', title: 'Hollow Knight: Voidheart Edition' },
          'ja-JP': { lang: 'ja', title: 'ホロウナイト ヴォイドハート・エディション' },
        };
        const hit = byLang[lang] ?? byLang['en-US'];
        return Response.json({
          Products: [{
            ProductId: '9MW9469V91LM',
            ProductFamily: 'Games',
            ProductKind: 'Game',
            LocalizedProperties: [{
              Language: hit.lang,
              ProductTitle: hit.title,
              DeveloperName: 'Team Cherry',
              PublisherName: 'Team Cherry',
              Images: [
                { ImagePurpose: 'Poster', Width: 1440, Height: 2160, Uri: '//store-images.s-microsoft.com/image/hk-poster.jpg' },
              ],
            }],
            MarketProperties: [{ OriginalReleaseDate: '2018-09-25T17:00:00.0000000Z' }],
          }],
        });
      }
      if (bigId === '9JPONLY00001') {
        if (market === 'US') return Response.json({ Products: [] });
        assert.equal(market, 'JP');
        return Response.json({
          Products: [{
            ProductId: '9JPONLY00001',
            ProductFamily: 'Games',
            ProductKind: 'Game',
            LocalizedProperties: [{
              Language: lang === 'ja-JP' ? 'ja' : 'en',
              ProductTitle: lang === 'ja-JP' ? '日本限定ゲーム' : 'JP Only Game',
              PublisherName: 'JP Publisher',
              Images: [{ ImagePurpose: 'Poster', Width: 720, Height: 1080, Uri: '//store-images.s-microsoft.com/image/jponly.jpg' }],
            }],
            MarketProperties: [{ OriginalReleaseDate: '2025-04-10T00:00:00Z' }],
          }],
        });
      }
    }
    if (url.hostname === 'neodb.social' && url.pathname === '/api/game/5pvs201VxbkldH4LOEtDVt') {
      return Response.json({
        uuid: '5pvs201VxbkldH4LOEtDVt',
        url: '/game/5pvs201VxbkldH4LOEtDVt',
        category: 'game',
        title: 'Halo Infinite',
        display_title: 'Halo Infinite',
        release_date: '2021-11-15',
        developer: ['343 Industries'],
        external_resources: [
          { url: 'https://www.xbox.com/en-US/games/store/halo-infinite/9pp5g1f0c2b6' },
        ],
      });
    }
    throw new Error('unexpected url: ' + url.href);
  });

  // 1. Xbox Store URL via POST /v1/extract (en-US)
  const haloRes = await call('/v1/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    env: { CATALOG_EDGE_HMAC_SECRET: 'xbox-extract-secret' },
    body: JSON.stringify({ url: 'https://www.xbox.com/en-US/games/store/halo-infinite/9PP5G1F0C2B6', locale: 'en' }),
  });
  assert.equal(haloRes.status, 200);
  const halo = await haloRes.json();
  assert.equal(halo.ok, true);
  assert.equal(halo.tier, 1);
  assert.equal(halo.source.namespace, 'xbox');
  assert.equal(halo.source.externalId, '9PP5G1F0C2B6');
  assert.equal(halo.source.canonicalUrl, 'https://www.xbox.com/games/store/_/9PP5G1F0C2B6');
  assert.equal(halo.source.verified, true);
  assert.equal(halo.candidate.title, 'Halo Infinite');
  assert.deepEqual(halo.candidate.altTitles, {
    'zh-CN': ['光环：无限'],
    en: ['Halo Infinite'],
    ja: ['ヘイロー・インフィニット'],
  });
  assert.equal(halo.candidate.creator, '343 Industries');
  assert.equal(halo.candidate.releaseYear, 2021);
  assert.equal(halo.candidate.coverUrl, 'https://store-images.s-microsoft.com/image/hi-poster.jpg');
  assert.equal(halo.candidate.coverFallbackUrl, 'https://store-images.s-microsoft.com/image/hi-key.jpg');
  assert.equal(halo.candidate.canonicalUrl, 'https://www.xbox.com/games/store/_/9PP5G1F0C2B6');
  assert.ok(halo.candidate.catalogSig);

  // 2. Lowercase BigId on zh-CN Xbox Store URL
  const hkRes = await call('/v1/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.xbox.com/zh-CN/games/store/hollow-knight/9mw9469v91lm', locale: 'zh-CN' }),
  });
  const hk = await hkRes.json();
  assert.equal(hk.ok, true);
  assert.equal(hk.tier, 1);
  assert.equal(hk.source.externalId, '9MW9469V91LM');
  assert.equal(hk.source.canonicalUrl, 'https://www.xbox.com/games/store/_/9MW9469V91LM');
  assert.equal(hk.candidate.externalId, '9MW9469V91LM');
  assert.equal(hk.candidate.title, '空洞骑士：虚空之心版');
  assert.deepEqual(hk.candidate.altTitles, {
    'zh-CN': ['空洞骑士：虚空之心版'],
    en: ['Hollow Knight: Voidheart Edition'],
    ja: ['ホロウナイト ヴォイドハート・エディション'],
  });
  assert.equal(hk.candidate.creator, 'Team Cherry');
  assert.equal(hk.candidate.releaseYear, 2018);

  // 3. apps.microsoft.com/detail/<BigId> canonicalizes to xbox and triggers DisplayCatalog Tier 1 directly
  const appsCallsBefore = calls.length;
  const appsRes = await call('/v1/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://apps.microsoft.com/detail/9PP5G1F0C2B6', locale: 'ko' }),
  });
  const apps = await appsRes.json();
  assert.equal(apps.ok, true);
  assert.equal(apps.tier, 1);
  assert.equal(apps.cached, false);
  assert.equal(apps.source.namespace, 'xbox');
  assert.equal(apps.source.externalId, '9PP5G1F0C2B6');
  assert.equal(apps.source.canonicalUrl, 'https://www.xbox.com/games/store/_/9PP5G1F0C2B6');
  assert.equal(apps.candidate.title, '헤일로 인피니트');
  assert.deepEqual(apps.candidate.altTitles, {
    'zh-CN': ['光环：无限'],
    en: ['Halo Infinite'],
    ja: ['ヘイロー・インフィニット'],
    ko: ['헤일로 인피니트'],
  });
  assert.equal(calls.length, appsCallsBefore + 4);

  // 4. microsoft.com/en-us/p/.../BigId canonicalizes to xbox
  const msRes = await call('/v1/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.microsoft.com/en-us/p/hollow-knight/9mw9469v91lm', locale: 'zh-CN' }),
  });
  const ms = await msRes.json();
  assert.equal(ms.ok, true);
  assert.equal(ms.source.namespace, 'xbox');
  assert.equal(ms.source.externalId, '9MW9469V91LM');
  assert.equal(ms.source.canonicalUrl, 'https://www.xbox.com/games/store/_/9MW9469V91LM');

  // 5. JP-market-only game retries market=JP when market=US returns empty Products
  const jpOnly = await (await call('/v1/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.xbox.com/ja-JP/games/store/jp-only/9jponly00001', locale: 'ja' }),
  })).json();
  assert.equal(jpOnly.ok, true);
  assert.equal(jpOnly.tier, 1);
  assert.equal(jpOnly.candidate.title, '日本限定ゲーム');
  assert.equal(jpOnly.candidate.creator, 'JP Publisher');
  assert.equal(jpOnly.candidate.releaseYear, 2025);

  // 6. NeoDB Tier 1 recognizes xbox.com external_resources -> xbox:9PP5G1F0C2B6
  const neodb = await (await call('/v1/extract?url=' + encodeURIComponent('https://neodb.social/game/5pvs201VxbkldH4LOEtDVt'))).json();
  assert.equal(neodb.ok, true);
  assert.deepEqual(neodb.candidate.relatedSourceKeys, ['xbox:9PP5G1F0C2B6']);
});

test('Xbox search reports degradedProviders when both DisplayCatalog and Apps Store fail', async t => {
  const { call } = setup(t, () => new Response('upstream error', { status: 503 }));
  const res = await call('/v1/xbox/search?q=Halo&locale=en');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.providersUsed, []);
  assert.deepEqual(body.degradedProviders, ['xbox']);
  assert.deepEqual(body.candidates, []);
});
