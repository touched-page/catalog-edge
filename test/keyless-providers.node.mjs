import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-keyless-static-key';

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
  const call = async (path, { origin = SITE, method = 'GET', env = {}, headers = {}, auth = TEST_API_KEY } = {}) => {
    const mergedEnv = { CATALOG_EDGE_API_KEYS: TEST_API_KEY, ...env };
    const authHeaders = auth ? { authorization: `Bearer ${auth}` } : {};
    const res = await worker.fetch(new Request(BASE + path, {
      method, headers: { ...(origin !== null ? { origin } : {}), ...authHeaders, ...headers },
    }), mergedEnv, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending.splice(0));
    return res;
  };
  return { call, calls, cache };
}

test('individual keyless provider routes normalize fields, locale, and NSFW flags', async t => {
  const { call, calls } = setup(t, (url, init) => {
    switch (url.hostname) {
      case 'ranobedb.org':
        return Response.json({
          series: [{
            id: 42, title: 'Spice and Wolf', title_orig: '狼と香辛料', romaji_orig: 'Ookami to Koushinryou',
            c_start_date: '2006-02-10', book: { image: { filename: 'cov/42.jpg', nsfw: true } },
          }],
        });
      case 'api.syosetsu.com':
        return Response.json([
          { allcount: 1 },
          { title: '転生したらスライムだった件', ncode: 'N6316BN', writer: '伏瀬', general_firstup: '2013-02-20 00:00:00' },
        ]);
      case 'openlibrary.org':
        return Response.json({
          docs: [{ key: '/works/OL82563W', title: 'Dune', author_name: ['Frank Herbert'], first_publish_year: 1965, cover_i: 991 }],
        });
      case 'api.mangaupdates.com':
        return Response.json({
          results: [{
            record: {
              series_id: 66296374554, url: 'https://www.mangaupdates.com/series/ugf5dzu/test-novel',
              title: 'Ascendance &amp; Bookworm', type: 'Novel', year: '2015',
              image: { url: { original: 'https://cdn.mangaupdates.com/img/123.jpg' } },
            },
          }],
        });
      case 'graphql.anilist.co': {
        const body = JSON.parse(init.body);
        assert.equal(body.variables.type, undefined);
        return Response.json({
          data: {
            Page: {
              media: [
                {
                  id: 154587, type: 'ANIME', format: 'TV', isAdult: false,
                  title: { native: '葬送のフリーレン', romaji: 'Sousou no Frieren', english: 'Frieren' },
                  startDate: { year: 2023 }, coverImage: { large: 'https://s4.anilist.co/file/large.jpg', medium: 'https://s4.anilist.co/file/med.jpg' },
                  studios: { nodes: [{ name: 'Madhouse' }] },
                },
                {
                  id: 999999, type: 'MANGA', format: 'NOVEL', isAdult: true,
                  title: { native: 'アダルト文庫', romaji: 'Adult Bunko', english: 'Adult Bunko' },
                  startDate: { year: 2021 }, coverImage: { large: 'https://s4.anilist.co/file/a.jpg' },
                  studios: { nodes: [] },
                },
              ],
            },
          },
        });
      }
      case 'v3.sg.media-imdb.com':
        return Response.json({
          d: [
            { id: 'tt0816692', qid: 'movie', l: 'Interstellar', s: 'Matthew McConaughey', y: 2014, i: { imageUrl: 'https://m.media-amazon.com/images/I/1.jpg' } },
            { id: 'tt9999999', qid: 'videoGame', l: 'Game Entry Should Filter', y: 2020 },
          ],
        });
      case 'api.jikan.moe':
        return Response.json({
          data: [
            {
              mal_id: 5114, title: 'Fullmetal Alchemist', title_english: 'Fullmetal Alchemist: Brotherhood',
              title_japanese: '鋼の錬金術師', rating: 'R - 17+ (violence & profanity)',
              year: 2009, images: { jpg: { large_image_url: 'https://cdn.myanimelist.net/images/1.jpg' } },
              studios: [{ name: 'Bones' }],
            },
            {
              mal_id: 7777, title: 'Adult OVA', rating: 'Rx - Hentai',
              images: { jpg: { image_url: 'https://cdn.myanimelist.net/images/2.jpg' } },
            },
            {
              mal_id: 8888, title: 'Ecchi Show', rating: 'R+ - Mild Nudity',
              images: { jpg: { image_url: 'https://cdn.myanimelist.net/images/3.jpg' } },
            },
          ],
        });
      case 'catalog.gog.com':
        return Response.json({
          products: [{
            slug: 'disco_elysium_the_final_cut', title: 'Disco Elysium',
            developers: ['ZA/UM'], releaseDate: '2019-10-15',
            coverVertical: 'https://images.gog-statics.com/disco.jpg',
          }],
        });
      case 'itunes.apple.com':
        return Response.json({
          results: [{
            collectionId: 1200361736, collectionName: 'The Daily', artistName: 'The New York Times',
            releaseDate: '2024-01-01', artworkUrl600: 'https://is1-ssl.mzstatic.com/pod600.jpg',
            collectionExplicitness: 'explicit',
          }],
        });
      case 'musicbrainz.org':
        assert.match(init.headers.get('user-agent'), /^touched\.page\/1\.0/);
        if (url.pathname === '/ws/2/recording') {
          return Response.json({
            recordings: [{
              id: '3d5f5b21-c05f-4c7d-8ae2-76b56292f7c3', title: 'Paranoid Android',
              'first-release-date': '1997-05-21', 'artist-credit': [{ name: 'Radiohead' }],
              releases: [{
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', status: 'Official', title: 'OK Computer',
                'release-group': { id: 'f5093c06-23e3-404f-aeaa-40f72885ee3a', title: 'OK Computer', 'primary-type': 'Album' },
              }],
            }],
          });
        }
        return Response.json({
          'release-groups': [{
            id: 'f5093c06-23e3-404f-aeaa-40f72885ee3a', title: 'OK Computer',
            'first-release-date': '1997-05-21', 'artist-credit': [{ name: 'Radiohead' }],
          }],
        });
      default:
        throw new Error('unexpected host: ' + url.hostname);
    }
  });

  const ranobe = await (await call('/v1/ranobedb/search?q=wolf&locale=ja')).json();
  assert.equal(ranobe.candidates[0].title, '狼と香辛料');
  assert.equal(ranobe.candidates[0].subtype, 'light_novel');
  assert.equal(ranobe.candidates[0].releaseYear, 2006);
  assert.equal(ranobe.candidates[0].coverUrl, 'https://images.ranobedb.org/cov/42.jpg');
  assert.equal(ranobe.candidates[0].isNsfw, true);

  const syo = await (await call('/v1/syosetsu/search?q=slime')).json();
  assert.equal(syo.candidates[0].externalId, 'n6316bn');
  assert.equal(syo.candidates[0].canonicalUrl, 'https://ncode.syosetsu.com/n6316bn/');
  assert.equal(syo.candidates[0].creator, '伏瀬');

  const ol = await (await call('/v1/openlibrary/search?q=dune')).json();
  assert.equal(ol.candidates[0].externalId, 'OL82563W');
  assert.equal(ol.candidates[0].coverUrl, 'https://covers.openlibrary.org/b/id/991-L.jpg');

  const mu = await (await call('/v1/mangaupdates/search?q=bookworm')).json();
  assert.equal(mu.candidates[0].externalId, 'ugf5dzu');
  assert.equal(mu.candidates[0].title, 'Ascendance & Bookworm');
  assert.equal(mu.candidates[0].subtype, 'light_novel');

  const al = await (await call('/v1/anilist/search?q=frieren&media=all&locale=en')).json();
  assert.equal(al.candidates.length, 2);
  assert.equal(al.candidates[0].externalId, 'anime/154587');
  assert.equal(al.candidates[0].mediaType, 'film');
  assert.equal(al.candidates[0].isNsfw, false);
  assert.equal(al.candidates[1].subtype, 'light_novel');
  assert.equal(al.candidates[1].isNsfw, true);

  const im = await (await call('/v1/imdb/search?q=interstellar')).json();
  assert.equal(im.candidates.length, 1);
  assert.equal(im.candidates[0].externalId, 'tt0816692');
  assert.equal(im.candidates[0].subtype, 'movie');

  const malRes = await (await call('/v1/mal/search?q=fma&locale=en')).json();
  assert.equal(malRes.candidates.map(c => c.isNsfw).join(','), 'false,true,true');
  assert.equal(malRes.candidates[0].title, 'Fullmetal Alchemist: Brotherhood');

  const gogRes = await (await call('/v1/gog/search?q=disco')).json();
  assert.equal(gogRes.candidates[0].canonicalUrl, 'https://www.gog.com/en/game/disco_elysium_the_final_cut');
  assert.equal(gogRes.candidates[0].creator, 'ZA/UM');

  const podRes = await (await call('/v1/applepodcasts/search?q=daily')).json();
  assert.equal(podRes.candidates[0].namespace, 'applepodcasts');
  assert.equal(podRes.candidates[0].subtype, 'podcast');
  assert.equal(podRes.candidates[0].isNsfw, true);

  const mbRes = await (await call('/v1/musicbrainz/search?q=ok+computer')).json();
  assert.equal(mbRes.candidates.length, 2);
  assert.equal(mbRes.candidates[0].externalId, 'recording/3d5f5b21-c05f-4c7d-8ae2-76b56292f7c3');
  assert.equal(mbRes.candidates[0].subtype, 'single');
  assert.equal(mbRes.candidates[0].albumTitle, 'OK Computer');
  assert.equal(mbRes.candidates[0].coverUrl, 'https://coverartarchive.org/release-group/f5093c06-23e3-404f-aeaa-40f72885ee3a/front-500');
  assert.equal(mbRes.candidates[1].externalId, 'f5093c06-23e3-404f-aeaa-40f72885ee3a');
  assert.equal(mbRes.candidates[1].subtype, 'album');
  assert.equal(mbRes.candidates[1].coverUrl, 'https://coverartarchive.org/release-group/f5093c06-23e3-404f-aeaa-40f72885ee3a/front-500');
  assert.equal(mbRes.candidates[1].releaseYear, 1997);
  assert.equal(calls.length, 11);
});

test('/v1/keyless/search filters by media, signs cached hits freshly, and validates query params', async t => {
  const secret = 'keyless-hmac-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret };
  let now = 1_850_000_000_000;
  t.mock.method(Date, 'now', () => now);

  const { call, calls, cache } = setup(t, (url) => {
    if (url.hostname === 'catalog.gog.com') {
      return Response.json({ products: [{ slug: 'hades', title: 'Hades', developers: ['Supergiant'], releaseDate: '2020-09-17' }] });
    }
    if (url.hostname === 'koko.kyara.top') {
      return new Response('<html><head><title>検索結果 - ErogameScape</title></head><body><div id="result">該当するゲームがありませんでした</div></body></html>', {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (url.hostname === 'itunes.apple.com') {
      return Response.json({ results: [{ collectionId: 55, collectionName: 'Podcast X', artistName: 'Host', releaseDate: '2024-01-01' }] });
    }
    if (url.hostname === 'musicbrainz.org') {
      return Response.json({ 'release-groups': [{ id: '11111111-1111-4111-8111-111111111111', title: 'Album Y', 'first-release-date': '2022' }] });
    }
    throw new Error('unexpected host: ' + url.hostname);
  });

  assert.equal((await call('/v1/keyless/search?q=x&providers=steam')).status, 400);
  assert.equal((await call('/v1/keyless/search?q=x&provider=gog&providers=imdb')).status, 400);
  assert.equal((await call('/v1/gog/search?q=x', { method: 'POST' })).status, 405);

  const gameRes = await (await call('/v1/keyless/search?q=hades&media=game', { env })).json();
  assert.deepEqual(gameRes.providersUsed, ['gog', 'erogamescape']);
  assert.equal(gameRes.candidates[0].namespace, 'gog');
  const firstSig = gameRes.candidates[0].catalogSig;
  assert.ok(firstSig);

  const cachedGame = cache.get(BASE + '/__catalog-cache/v6/gog?q=hades&locale=zh-CN&media=game');
  assert.equal((await cachedGame.clone().json())[0].catalogSig, undefined);
  assert.equal(cache.has(BASE + '/__catalog-cache/v6/erogamescape?q=hades&locale=zh-CN&media=game'), true);

  now += 610_000;
  const hitRes = await (await call('/v1/keyless/search?q=hades&media=game', { env })).json();
  assert.equal(hitRes.cached, true);
  assert.notEqual(hitRes.candidates[0].catalogSig, firstSig);
  const expiry = Math.floor(now / 1000) + 600;
  assert.equal(hitRes.candidates[0].catalogSig, expiry + '.' + createHmac('sha256', secret).update(JSON.stringify([
    expiry, 'gog', 'hades', 'https://www.gog.com/en/game/hades', 'Hades', [['en', ['Hades']]],
    'game', '', 'Supergiant', 2020, false,
  ])).digest('base64url'));

  const audioRes = await (await call('/v1/keyless/search?q=pod&media=audio&providers=applepodcasts,musicbrainz,gog')).json();
  assert.deepEqual(audioRes.providersUsed, ['applepodcasts', 'musicbrainz']);
  assert.deepEqual(audioRes.candidates.map(c => c.namespace), ['applepodcasts', 'musicbrainz']);
  assert.equal(calls.length, 5);
});

test('GOG skips CJK-only queries with zero upstream calls and filters irrelevant Latin matches', async t => {
  const { call, calls } = setup(t, (url) => {
    if (url.hostname === 'catalog.gog.com') {
      return Response.json({
        products: [
          { slug: 'disco_elysium_the_final_cut', title: 'Disco Elysium', developers: ['ZA/UM'], releaseDate: '2019-10-15' },
          { slug: 'unrelated_card_game', title: 'Unrelated Card Game', developers: ['Noise'] },
          { slug: 'hades', title: 'Hades', developers: ['Supergiant'] },
          { slug: 'the_witcher_3_wild_hunt', title: 'The Witcher 3: Wild Hunt', developers: ['CD PROJEKT RED'] },
        ],
      });
    }
    throw new Error('unexpected host: ' + url.hostname);
  });

  for (const cjkQuery of ['三体', 'フリーレン', '전지적 독자 시점']) {
    const res = await (await call('/v1/gog/search?q=' + encodeURIComponent(cjkQuery))).json();
    assert.deepEqual(res.providersUsed, ['gog']);
    assert.deepEqual(res.candidates, []);
  }
  assert.equal(calls.length, 0);

  const mixed = await (await call('/v1/gog/search?q=' + encodeURIComponent('极乐迪斯科 Disco Elysium'))).json();
  assert.deepEqual(mixed.candidates.map(c => c.externalId), ['disco_elysium_the_final_cut']);

  const hades = await (await call('/v1/gog/search?q=hades')).json();
  assert.deepEqual(hades.candidates.map(c => c.externalId), ['hades']);

  const witcher = await (await call('/v1/gog/search?q=' + encodeURIComponent('The Witcher 3'))).json();
  assert.deepEqual(witcher.candidates.map(c => c.externalId), ['the_witcher_3_wild_hunt']);
  assert.equal(calls.length, 3);
});

test('CJK/KR/JP book providers normalize fields, NSFW flags, cover upgrades, filters, and HMAC signatures', async t => {
  const secret = 'cjk-books-hmac-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret };
  let now = 1_860_000_000_000;
  t.mock.method(Date, 'now', () => now);

  const { call, calls } = setup(t, (url, init) => {
    if (url.hostname === 'weread.qq.com') {
      assert.match(init.headers.get('user-agent'), /Chrome\//);
      return Response.json({
        books: [
          {
            bookInfo: {
              title: '三体', author: '刘慈欣', publishTime: '2008-01-01 00:00:00',
              cover: 'https://cdn.weread.qq.com/wre/s_12345.jpg?x=1',
              readerLink: 'https://weread.qq.com/web/reader/cc9329b0813ab8647g01588f',
            },
          },
          {
            bookInfo: {
              title: '三体全集', author: '刘慈欣',
              cover: 'http://wfqqreader-1252317822.image.myqcloud.com/cover/other.jpg',
              deepLink: 'weread://book?v=deepBook_99',
            },
          },
          {
            bookInfo: {
              title: '萌系漫画人物造型一本通', author: '无关作者',
              readerLink: 'https://weread.qq.com/web/reader/noise_weread_1',
            },
          },
        ],
      });
    }
    if (url.hostname === 'm.qidian.com') {
      assert.match(init.headers.get('user-agent'), /iPhone/);
      assert.equal(init.headers.get('accept-language'), 'zh-CN,zh;q=0.9');
      const m = /^\/soushu\/(.+)\.html$/.exec(url.pathname);
      assert.ok(m, 'Qidian must query direct /soushu/<kw>.html without 301 redirect');
      const kw = decodeURIComponent(m[1]);
      if (kw === 'broken') return new Response('<html><body>no ssr data</body></html>');
      const payload = {
        pageContext: {
          pageProps: {
            pageData: {
              bookInfo: {
                records: [
                  { bid: 1010868264, bName: '诡秘之主', bAuth: '爱潜水的乌贼', imgUrl: '//bookcover.yuewen.com/qdbimg/349573/1010868264/180' },
                  { bid: 1020000001, bName: '宿命之环（诡秘之主2）', bAuth: '爱潜水的乌贼', imgUrl: 'https://bookcover.yuewen.com/qdbimg/2.jpg' },
                  { bid: 1020000002, bName: '宿命之环番外', bAuth: '爱潜水的乌贼', imgUrl: 'https://bookcover.yuewen.com/qdbimg/3.jpg' },
                  { bid: 9999999999, bName: '斗破苍穹（无关推荐）', bAuth: '天蚕土豆', imgUrl: 'https://bookcover.yuewen.com/qdbimg/noise.jpg' },
                ],
              },
            },
          },
        },
      };
      return new Response(`<html><script id="vite-plugin-ssr_pageContext" type="application/json">${JSON.stringify(payload)}</script></html>`);
    }
    if (url.hostname === 'series.naver.com') {
      return new Response(`
        <ul class="lst_list">
          <li>
            <a href="/novel/detail.series?productNo=3400123"><img src="https://comic-phinf.pstatic.net/2020/a.jpg?type=m79" alt="전지적 독자 시점"></a>
            <h3><a href="/novel/detail.series?productNo=3400123">전지적 독자 시점 (총 551화/완결)</a></h3>
            <span class="author">싱숑</span><span>2018.01.06.</span>
          </li>
          <li>
            <img src="https://ssl.pstatic.net/static/nstore/19over_book.gif" alt="성인 웹툰 (총 40화)">
            <h3><a href="/comic/detail.series?productNo=990011">성인 웹툰 (총 40화)</a></h3>
            <em class="n19">19</em><span class="author">작가K</span><span>2024.05.10.</span>
          </li>
          <li>
            <img src="https://ssl.pstatic.net/static/nstore/noimg_book.gif" alt="노이미지">
            <h3><a href="/novel/detail.series?productNo=990022">노이미지</a></h3>
          </li>
        </ul>
      `);
    }
    if (url.hostname === 'novelpia.com') {
      assert.equal(init.headers.get('x-requested-with'), 'XMLHttpRequest');
      assert.equal(init.headers.get('referer'), 'https://novelpia.com/');
      if (url.searchParams.get('search_val') === 'badstatus') {
        return Response.json({ status: 500, list: [] });
      }
      return Response.json({
        status: 200,
        list: [
          { novel_no: 111, novel_name: '일반 판타지', writer_nick: '작가A', start_date: '2022-03-01', novel_img_all: '/imagebox/cover/111.jpg', novel_age: 15 },
          { novel_no: 347085, novel_name: '로판 속 주인공이 나만 좋아함', writer_nick: '작가H', start_date: '2024-06-01', novel_img_all: '/imagebox/cover/347085_ori.wimg', novel_age: 15 },
          { novel_no: 222, novel_name: '성인 작품', writer_nick: '작가B', reg_date: '2023.08.15', cover_url: 'https://images.novelpia.com/222.jpg', novel_age: 19 },
          { novel_no: 333, novel_name: '장르 성인', novel_thumb_all: '/thumb/333.wimg', novel_genre_arr: ['판타지', '성인'] },
        ],
      });
    }
    if (url.hostname === 'bookwalker.jp') {
      const word = url.searchParams.get('word');
      if (word === 'empty404') return new Response('Not Found', { status: 404 });
      if (word === 'oversize') return new Response('a'.repeat(1600 * 1024), { status: 200 });
      const filler = ' '.repeat(550 * 1024);
      return new Response(`<html><body>${filler}
        <article class="t-c-tile-card" data-series-id="394511">
          <img src="https://c.bookwalker.jp/static/img_loading_dummy.gif" data-lazy-src="https://c.bookwalker.jp/cover/394511.jpg">
          <h3 class="t-o-heading-book-title"><a href="https://bookwalker.jp/de111/">葬送のフリーレン</a></h3>
          <p class="t-c-tile-card__info --author">著：山田鐘人 他</p>
          <ul><li class="t-o-genre-label">マンガ</li></ul>
        </article>
        <article class="t-c-tile-card">
          <img src="https://rimg.bookwalker.jp/cover/de222.jpg">
          <h3 class="t-o-heading-book-title"><a href="https://bookwalker.jp/de222abc-def0/">R18ライトノベル</a></h3>
          <p class="t-c-tile-card__info --author">著者：無名</p>
          <ul><li class="t-o-genre-label">ラノベ</li></ul>
          <a href="https://r18.bookwalker.jp/de222abc-def0/">アダルト</a>
        </article>
      </body></html>`);
    }
    throw new Error('unexpected host: ' + url.hostname);
  });

  const wr = await (await call('/v1/weread/search?q=' + encodeURIComponent('三体'), { env })).json();
  assert.equal(wr.candidates.length, 2);
  assert.equal(wr.candidates[0].externalId, 'cc9329b0813ab8647g01588f');
  assert.equal(wr.candidates[0].coverUrl, 'https://cdn.weread.qq.com/wre/t6_12345.jpg?x=1');
  assert.equal(wr.candidates[0].coverFallbackUrl, 'https://cdn.weread.qq.com/wre/s_12345.jpg?x=1');
  assert.equal(wr.candidates[0].canonicalUrl, 'https://weread.qq.com/web/bookDetail/cc9329b0813ab8647g01588f');
  assert.equal(wr.candidates[0].releaseYear, 2008);
  assert.equal(wr.candidates[1].externalId, 'deepBook_99');
  assert.equal(wr.candidates[1].coverUrl, 'https://wfqqreader-1252317822.image.myqcloud.com/cover/other.jpg');
  assert.equal(wr.candidates[1].coverFallbackUrl, undefined);
  const wrExpiry = Math.floor(now / 1000) + 600;
  assert.equal(wr.candidates[0].catalogSig, wrExpiry + '.' + createHmac('sha256', secret).update(JSON.stringify([
    wrExpiry, 'weread', 'cc9329b0813ab8647g01588f',
    'https://weread.qq.com/web/bookDetail/cc9329b0813ab8647g01588f',
    '三体', [['zh-CN', ['三体']]], 'book', '', '刘慈欣', 2008, false,
  ])).digest('base64url'));

  const qdTitle = await (await call('/v1/qidian/search?q=' + encodeURIComponent('诡秘之主'))).json();
  assert.deepEqual(qdTitle.candidates.map(c => c.externalId), ['1010868264', '1020000001']);
  assert.equal(qdTitle.candidates[0].subtype, 'web_novel');
  assert.equal(qdTitle.candidates[0].coverUrl, 'https://bookcover.yuewen.com/qdbimg/349573/1010868264/600');
  assert.equal(qdTitle.candidates[0].coverFallbackUrl, 'https://bookcover.yuewen.com/qdbimg/349573/1010868264/180');
  assert.equal(qdTitle.candidates[1].coverUrl, 'https://bookcover.yuewen.com/qdbimg/2.jpg');
  assert.equal(qdTitle.candidates[1].coverFallbackUrl, undefined);
  const qdOverlap = await (await call('/v1/qidian/search?q=' + encodeURIComponent('宿命之环外传'))).json();
  assert.deepEqual(qdOverlap.candidates.map(c => c.externalId), ['1020000002']);
  const qdBroken = await (await call('/v1/qidian/search?q=broken')).json();
  assert.deepEqual(qdBroken.degradedProviders, ['qidian']);

  const ns = await (await call('/v1/naverseries/search?q=' + encodeURIComponent('전지적'))).json();
  assert.equal(ns.candidates.length, 3);
  assert.equal(ns.candidates[0].title, '전지적 독자 시점');
  assert.equal(ns.candidates[0].creator, '싱숑');
  assert.equal(ns.candidates[0].releaseYear, 2018);
  assert.equal(ns.candidates[0].subtype, 'web_novel');
  assert.equal(ns.candidates[0].coverUrl, 'https://comic-phinf.pstatic.net/2020/a.jpg?type=m260');
  assert.equal(ns.candidates[0].coverFallbackUrl, 'https://comic-phinf.pstatic.net/2020/a.jpg?type=m79');
  assert.equal(ns.candidates[0].isNsfw, false);
  assert.equal(ns.candidates[1].subtype, 'comic');
  assert.equal(ns.candidates[1].coverUrl, undefined);
  assert.equal(ns.candidates[1].isNsfw, true);
  assert.equal(ns.candidates[2].coverUrl, undefined);

  const np = await (await call('/v1/novelpia/search?q=' + encodeURIComponent('판타지'))).json();
  assert.equal(np.candidates.length, 4);
  assert.equal(np.candidates[0].coverUrl, 'https://images.novelpia.com/imagebox/cover/111.jpg');
  assert.equal(np.candidates[0].coverFallbackUrl, undefined);
  assert.equal(np.candidates[0].isNsfw, false);
  assert.equal(np.candidates[1].coverUrl, 'https://images.novelpia.com/imagebox/cover/347085_ori.file');
  assert.equal(np.candidates[1].coverFallbackUrl, 'https://images.novelpia.com/imagebox/cover/347085_ori.wimg');
  assert.equal(np.candidates[1].isNsfw, false);
  assert.equal(np.candidates[2].isNsfw, true);
  assert.equal(np.candidates[2].releaseYear, 2023);
  assert.equal(np.candidates[3].isNsfw, true);
  assert.equal(np.candidates[3].coverUrl, 'https://images.novelpia.com/thumb/333.wimg');
  assert.equal(np.candidates[3].coverFallbackUrl, undefined);
  const npBad = await (await call('/v1/novelpia/search?q=badstatus')).json();
  assert.deepEqual(npBad.degradedProviders, ['novelpia']);

  const bw = await (await call('/v1/bookwalker/search?q=' + encodeURIComponent('フリーレン'))).json();
  assert.equal(bw.candidates.length, 2);
  assert.equal(bw.candidates[0].externalId, 'series/394511');
  assert.equal(bw.candidates[0].canonicalUrl, 'https://bookwalker.jp/series/394511');
  assert.equal(bw.candidates[0].creator, '山田鐘人');
  assert.equal(bw.candidates[0].subtype, 'comic');
  assert.equal(bw.candidates[0].coverUrl, 'https://c.bookwalker.jp/cover/394511.jpg');
  assert.equal(bw.candidates[0].isNsfw, false);
  assert.equal(bw.candidates[1].externalId, 'de222abc-def0');
  assert.equal(bw.candidates[1].canonicalUrl, 'https://bookwalker.jp/de222abc-def0');
  assert.equal(bw.candidates[1].subtype, 'light_novel');
  assert.equal(bw.candidates[1].isNsfw, true);

  const bw404 = await (await call('/v1/bookwalker/search?q=empty404')).json();
  assert.deepEqual(bw404.providersUsed, ['bookwalker']);
  assert.deepEqual(bw404.degradedProviders, []);
  assert.deepEqual(bw404.candidates, []);

  const bwBig = await (await call('/v1/bookwalker/search?q=oversize')).json();
  assert.deepEqual(bwBig.degradedProviders, ['bookwalker']);
  assert.ok(calls.length >= 9);
});

test('/v1/keyless/search selects CJK/KR/JP book providers by query script when providers omitted', async t => {
  const { call } = setup(t, (url) => {
    switch (url.hostname) {
      case 'ranobedb.org': return Response.json({ series: [] });
      case 'api.syosetsu.com': return Response.json([{ allcount: 0 }]);
      case 'openlibrary.org': return Response.json({ docs: [] });
      case 'api.mangaupdates.com': return Response.json({ results: [] });
      case 'graphql.anilist.co': return Response.json({ data: { Page: { media: [] } } });
      case 'api.jikan.moe': return Response.json({ data: [] });
      case 'weread.qq.com': return Response.json({ books: [] });
      case 'm.qidian.com': return new Response('<script id="vite-plugin-ssr_pageContext" type="application/json">{}</script>');
      case 'series.naver.com': return new Response('');
      case 'novelpia.com': return Response.json({ status: 200, list: [] });
      case 'bookwalker.jp': return new Response('');
      case 'book.douban.com': return Response.json([]);
      default: throw new Error('unexpected host: ' + url.hostname);
    }
  });

  const han = await (await call('/v1/keyless/search?q=' + encodeURIComponent('诡秘之主') + '&media=book')).json();
  assert.deepEqual(han.providersUsed, ['douban', 'ranobedb', 'syosetsu', 'openlibrary', 'mangaupdates', 'anilist', 'mal', 'weread', 'qidian']);

  const ko = await (await call('/v1/keyless/search?q=' + encodeURIComponent('화산귀환') + '&media=book')).json();
  assert.deepEqual(ko.providersUsed, ['douban', 'ranobedb', 'syosetsu', 'openlibrary', 'mangaupdates', 'anilist', 'mal', 'naverseries', 'novelpia']);

  const kana = await (await call('/v1/keyless/search?q=' + encodeURIComponent('フリーレン') + '&media=book')).json();
  assert.deepEqual(kana.providersUsed, ['douban', 'ranobedb', 'syosetsu', 'openlibrary', 'mangaupdates', 'anilist', 'mal', 'bookwalker']);

  const en = await (await call('/v1/keyless/search?q=dune&media=book')).json();
  assert.deepEqual(en.providersUsed, ['douban', 'ranobedb', 'syosetsu', 'openlibrary', 'mangaupdates', 'anilist', 'mal']);

  const explicit = await (await call('/v1/keyless/search?q=dune&media=book&providers=weread,novelpia')).json();
  assert.deepEqual(explicit.providersUsed, ['weread', 'novelpia']);
});
