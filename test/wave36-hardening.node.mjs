import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const TEST_API_KEY = 'test-wave36-key';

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

test('Wave 36: amazon & bnf false-positive shells return honest challenge_blocked/not_found and valid pages extract cleanly', async t => {
  const { call, cache } = setup(t, (url) => {
    if (url.hostname === 'www.amazon.com' && url.pathname === '/dp/0000000001') {
      return new Response('<html><head><title>Amazon.com</title></head><body><h1>关注作者</h1></body></html>');
    }
    if (url.hostname === 'www.amazon.co.jp' && url.pathname === '/dp/4041095379') {
      return new Response('<html><head><title>Sorry! Something went wrong!</title></head><body><form action="/errors/validateCaptcha"></form></body></html>');
    }
    if (url.hostname === 'www.amazon.com' && url.pathname === '/dp/0765382032') {
      return new Response(`<html><head><title>Amazon.com: The Three-Body Problem: 9780765382030: Liu, Cixin: Books</title></head><body>
        <h1>关注作者</h1>
        <h1 id="title"><span id="productTitle">The Three-Body Problem</span></h1>
        <div id="bylineInfo"><span class="author"><a class="a-link-normal">Cixin Liu</a></span><span class="author"><a class="a-link-normal">Ken Liu</a></span></div>
        <img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/818l7Ujz5-L._SL1500_.jpg" src="https://m.media-amazon.com/images/I/small.jpg">
      </body></html>`);
    }
    if (url.hostname === 'catalogue.bnf.fr' && url.pathname === '/ark:/12148/cb39188996v') {
      return new Response(null, { status: 302, headers: { location: 'https://catalogue.bnf.fr/error400.do' } });
    }
    if (url.hostname === 'catalogue.bnf.fr' && url.pathname === '/error400.do') {
      return new Response('<html><head><meta property="og:title" content="BnF Catalogue g&eacute;n&eacute;ral"></head><body><h1>ERREUR 400</h1></body></html>');
    }
    if (url.hostname === 'catalogue.bnf.fr' && url.pathname === '/ark:/12148/cb99999999x') {
      return new Response('<html><head><meta property="og:title" content="BnF Catalogue g&eacute;n&eacute;ral"></head><body><div>loading...</div></body></html>');
    }
    if (url.hostname === 'catalogue.bnf.fr' && url.pathname === '/ark:/12148/cb47491984k') {
      return new Response(`<html><head>
        <title>Notice bibliographique Petit prince / LMA | Accueil | Catalogue g&eacute;n&eacute;ral | BnF</title>
        <meta property="og:title" content="BnF Catalogue g&eacute;n&eacute;ral">
        <meta property="og:image" content="https://catalogue.bnf.fr/images/bnf-catalogue-vignette-facebook.png">
        <meta name="DC.title" content="Petit prince / LMA">
        <meta name="DC.creator" content="LMA. Interpr&egrave;te">
        <meta name="DC.date" content="2024">
      </head><body><h1>Notice bibliographique</h1></body></html>`);
    }
    throw new Error('unexpected ' + url.href);
  });

  const amzShell = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.amazon.com/dp/0000000001'))).json();
  assert.equal(amzShell.ok, false);
  assert.equal(amzShell.status, 'challenge_blocked');
  assert.equal(amzShell.candidate, undefined);

  const amzCap = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.amazon.co.jp/dp/4041095379'))).json();
  assert.equal(amzCap.ok, false);
  assert.equal(amzCap.status, 'challenge_blocked');

  const amzOk = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.amazon.com/dp/0765382032'))).json();
  assert.equal(amzOk.ok, true);
  assert.equal(amzOk.candidate.title, 'The Three-Body Problem');
  assert.equal(amzOk.candidate.creator, 'Cixin Liu, Ken Liu');
  assert.equal(amzOk.candidate.coverUrl, 'https://m.media-amazon.com/images/I/818l7Ujz5-L._SL1500_.jpg');

  const bnfErr = await (await call('/v1/extract?url=' + encodeURIComponent('https://catalogue.bnf.fr/ark:/12148/cb39188996v'))).json();
  assert.equal(bnfErr.ok, false);
  assert.equal(bnfErr.status, 'not_found');
  assert.equal(bnfErr.reason, 'bnf_error_page');

  const bnfShell = await (await call('/v1/extract?url=' + encodeURIComponent('https://catalogue.bnf.fr/ark:/12148/cb99999999x'))).json();
  assert.equal(bnfShell.ok, false);
  assert.equal(bnfShell.status, 'challenge_blocked');
  assert.equal(bnfShell.reason, 'bnf_shell_page');

  const bnfOk = await (await call('/v1/extract?url=' + encodeURIComponent('https://catalogue.bnf.fr/ark:/12148/cb47491984k'))).json();
  assert.equal(bnfOk.ok, true);
  assert.equal(bnfOk.candidate.title, 'Petit prince');
  assert.equal(bnfOk.candidate.creator, 'LMA');
  assert.equal(bnfOk.candidate.releaseYear, 2024);
  assert.equal(bnfOk.candidate.coverUrl, undefined);

  // Only the 2 ok results should be cached; none of the 4 error/challenge responses
  assert.equal(cache.size, 2);
});

test('Wave 36: ypshuo /novel/:id.html, KADOKAWA creator cleanup, ciweimao no-error-cache, HLTB, Apple Music T2, Readmoo, NetEase T1, Douban music, OpenLibrary short CJK', async t => {
  let ciweimaoHits = 0;
  const { call, calls, cache } = setup(t, (url) => {
    if (url.hostname === 'www.ypshuo.com' && url.pathname === '/novel/12345.html') {
      return new Response(`<html><head>
        <title>超品剑仙_小说评分与书评_楚留先_阅评说</title>
        <meta name="author" content="safe">
        <script type="application/ld+json">{"@type":"Book","name":"超品剑仙","author":{"@type":"Person","name":"楚留先"},"image":"https://qidian.qpic.cn/qdbimg/349573/1009562377/300"}</script>
      </head><body><h1>超品剑仙</h1></body></html>`);
    }
    if (url.hostname === 'www.kadokawa.co.jp' && url.pathname === '/product/322104000834/') {
      return new Response(`<html><head>
        <title>「転生王女と天才令嬢の魔法革命４」鴉ぴえろ [ファンタジア文庫] - KADOKAWA</title>
        <meta name="author" content="KADOKAWA CORPORATION">
        <meta property="og:title" content="転生王女と天才令嬢の魔法革命４">
      </head><body>
        <span itemprop="datePublished" content="2021-08-20">2021年08月20日</span>
        <ul itemprop="author" class="book-auther"><li>著者&nbsp;鴉 ぴえろ</li><li>イラスト&nbsp;きさらぎ ゆり</li></ul>
        <h1 itemprop="name" class="book-title">転生王女と天才令嬢の魔法革命４</h1>
        <a href="https://cdn.kdkw.jp/cover_1000/322104/322104000834.webp" id="large_img"></a>
      </body></html>`);
    }
    if (url.hostname === 'www.ciweimao.com' && url.pathname === '/book/100011781') {
      ciweimaoHits += 1;
      if (ciweimaoHits === 1) {
        return new Response('<html><head><title>刺猬猫</title></head><body>404</body></html>', { status: 404 });
      }
      return new Response('<html><head><title>我成为提督的日子最新章节(楚子倾)-欢乐书客</title></head><body><h1>我成为提督的日子 楚子倾 著</h1></body></html>');
    }
    if (url.hostname === 'howlongtobeat.com' && url.pathname === '/game/26286') {
      return new Response('<html><head><meta property="og:title" content="How long is Hollow Knight? | HowLongToBeat"></head></html>');
    }
    if (url.hostname === 'itunes.apple.com' && url.pathname === '/lookup') {
      return new Response('Rate limited', { status: 429 });
    }
    if (url.hostname === 'music.apple.com') {
      return new Response(`<html><head>
        <title>私奔 - Song with Lyrics by Jun Zheng - Apple Music</title>
        <meta property="og:title" content="私奔 by Jun Zheng on Apple Music">
        <meta property="music:musician" content="https://music.apple.com/us/artist/jun-zheng/1060026308">
        <script type="application/ld+json">{"@type":"MusicComposition","name":"私奔","datePublished":"2007-09-20","description":"Listen to 私奔 by Jun Zheng on Apple Music."}</script>
      </head></html>`);
    }
    if (url.hostname === 'readmoo.com') {
      return new Response('<html><head><meta property="og:title" content="寄宿學校的茱麗葉 (1) - 金田 陽介 | Readmoo 讀墨電子書"><meta name="author" content="Readmoo讀墨電子書"></head></html>');
    }
    if (url.hostname === 'book.sfacg.com') {
      return new Response('<html><head><title>出错了</title></head><body>error</body></html>');
    }
    if (url.hostname === 'music.163.com' && url.pathname === '/api/song/detail/') {
      return Response.json({
        songs: [{
          id: 186016, name: '晴天', alias: ['Sunny Day'],
          artists: [{ name: '周杰伦' }],
          album: { name: '叶惠美', publishTime: 1059580800000, picUrl: 'https://p1.music.126.net/a/1.jpg' },
        }],
      });
    }
    if (url.hostname === 'music.douban.com' && url.pathname === '/subject/1401853/') {
      return new Response('<html><head><meta property="og:title" content="七里香"><meta property="music:musician" content="周杰伦"></head></html>');
    }
    if (url.hostname === 'open.spotify.com' && url.pathname === '/oembed') {
      return Response.json({ title: 'Speak To Me', thumbnail_url: 'https://i.scdn.co/image/1.jpg' });
    }
    throw new Error('unexpected ' + url.href);
  });

  const yp = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.ypshuo.com/novel/12345.html'))).json();
  assert.equal(yp.ok, true);
  assert.equal(yp.source.namespace, 'ypshuo');
  assert.equal(yp.source.externalId, '12345');
  assert.equal(yp.source.canonicalUrl, 'https://www.ypshuo.com/novel/12345.html');
  assert.equal(yp.candidate.title, '超品剑仙');
  assert.equal(yp.candidate.creator, '楚留先');

  const kad = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.kadokawa.co.jp/product/322104000834/'))).json();
  assert.equal(kad.ok, true);
  assert.equal(kad.candidate.title, '転生王女と天才令嬢の魔法革命４');
  assert.equal(kad.candidate.creator, '鴉 ぴえろ, きさらぎ ゆり');
  assert.equal(kad.candidate.releaseYear, 2021);
  assert.equal(kad.candidate.coverUrl, 'https://cdn.kdkw.jp/cover_1000/322104/322104000834.webp');

  // ciweimao 404 is NOT cached, so immediate retry succeeds cleanly!
  const cw1 = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.ciweimao.com/book/100011781'))).json();
  assert.equal(cw1.ok, false);
  assert.equal(cw1.status, 'not_found');
  assert.equal(cache.has(BASE + '/__catalog-cache/v6/extract?url=' + encodeURIComponent('https://www.ciweimao.com/book/100011781') + '&locale=zh-CN'), false);

  const cw2 = await (await call('/v1/extract?url=' + encodeURIComponent('https://www.ciweimao.com/book/100011781'))).json();
  assert.equal(cw2.ok, true);
  assert.equal(cw2.candidate.title, '我成为提督的日子');
  assert.equal(cw2.candidate.creator, '楚子倾');

  const hltb = await (await call('/v1/extract?url=' + encodeURIComponent('https://howlongtobeat.com/game/26286'))).json();
  assert.equal(hltb.ok, true);
  assert.equal(hltb.candidate.title, 'Hollow Knight');

  const amT2 = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.apple.com/us/song/%E7%A7%81%E5%A5%94/1845819875'))).json();
  assert.equal(amT2.ok, true);
  assert.equal(amT2.tier, 2);
  assert.equal(amT2.candidate.externalId, 'song/1845819875');
  assert.equal(amT2.candidate.title, '私奔');
  assert.equal(amT2.candidate.creator, 'Jun Zheng');
  assert.equal(amT2.candidate.subtype, 'single');

  const rm = await (await call('/v1/extract?url=' + encodeURIComponent('https://readmoo.com/book/210150141000101'))).json();
  assert.equal(rm.ok, true);
  assert.equal(rm.candidate.title, '寄宿學校的茱麗葉 (1)');
  assert.equal(rm.candidate.creator, '金田 陽介');

  const sf = await (await call('/v1/extract?url=' + encodeURIComponent('https://book.sfacg.com/Novel/271720/'))).json();
  assert.equal(sf.ok, false);
  assert.equal(sf.status, 'challenge_blocked');

  const ncm = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.163.com/song?id=186016'))).json();
  assert.equal(ncm.ok, true);
  assert.equal(ncm.tier, 1);
  assert.equal(ncm.candidate.namespace, 'netease');
  assert.equal(ncm.candidate.externalId, 'song/186016');
  assert.equal(ncm.candidate.title, '晴天');
  assert.equal(ncm.candidate.creator, '周杰伦');
  assert.equal(ncm.candidate.albumTitle, '叶惠美');
  assert.equal(ncm.candidate.subtype, 'single');
  assert.equal(ncm.candidate.releaseYear, 2003);

  const dbm = await (await call('/v1/extract?url=' + encodeURIComponent('https://music.douban.com/subject/1401853/'))).json();
  assert.equal(dbm.ok, true);
  assert.equal(dbm.candidate.creator, '周杰伦');

  const sp = await (await call('/v1/extract?url=' + encodeURIComponent('https://open.spotify.com/track/6rqhFgbbKwnb9MLmUQDhG6'))).json();
  assert.equal(sp.ok, true);
  assert.equal(sp.candidate.subtype, 'single');

  // OpenLibrary skips < 3 char queries with 0 upstream calls
  const beforeOl = calls.length;
  const olShort = await (await call('/v1/openlibrary/search?q=' + encodeURIComponent('三体'))).json();
  assert.deepEqual(olShort.candidates, []);
  assert.deepEqual(olShort.degradedProviders, []);
  assert.equal(calls.length, beforeOl);
});

test('Wave 36: MusicBrainz recording + release-group parallel search, partial-503 tolerance, and /recording/<mbid> Tier 1 extraction', async t => {
  const REC_ID = '3d5f5b21-c05f-4c7d-8ae2-76b56292f7c3';
  const RG_ID = '3b68a2b3-cd97-44b5-b8b9-45fdf619405c';
  const REL_ID = '2044e2ef-2f1a-4953-9c9c-eab56241eed6';
  const ALBUM_RG_ID = '54e6d2fe-6f46-3a9d-8c94-1ceec8e77130';

  const { call } = setup(t, (url) => {
    if (url.hostname === 'musicbrainz.org' && url.pathname === '/ws/2/recording') {
      if (url.searchParams.get('query') === 'partial') {
        return new Response('Busy', { status: 503 });
      }
      return Response.json({
        recordings: [{
          id: REC_ID, title: '私奔', 'first-release-date': '2018-06-20',
          'artist-credit': [{ name: '曾轶可' }],
          releases: [
            {
              id: '11111111-1111-4111-8111-111111111111', status: 'Official', title: 'Various Hits',
              'artist-credit': [{ name: 'Various Artists' }],
              'release-group': { id: '22222222-2222-4222-8222-222222222222', title: 'Various Hits', 'secondary-types': ['Compilation'] },
            },
            {
              id: REL_ID, status: 'Official', title: 'Anti!Yico',
              'artist-credit': [{ name: '曾轶可' }],
              'release-group': { id: RG_ID, title: 'Anti!Yico', 'primary-type': 'Album' },
            },
          ],
        }],
      });
    }
    if (url.hostname === 'musicbrainz.org' && url.pathname === '/ws/2/release-group') {
      return Response.json({
        'release-groups': [{
          id: ALBUM_RG_ID, title: '私奔', 'first-release-date': '1991',
          'artist-credit': [{ name: '陳昇' }],
        }],
      });
    }
    if (url.hostname === 'musicbrainz.org' && url.pathname === `/ws/2/recording/${REC_ID}`) {
      assert.equal(url.searchParams.get('inc'), 'artist-credits+releases+release-groups');
      return Response.json({
        id: REC_ID, title: '私奔', 'first-release-date': '2018-06-20',
        'artist-credit': [{ name: '曾轶可' }],
        releases: [{
          id: REL_ID, status: 'Official', title: 'Anti!Yico',
          'release-group': { id: RG_ID, title: 'Anti!Yico', 'primary-type': 'Album' },
        }],
      });
    }
    throw new Error('unexpected ' + url.href);
  });

  const searchRes = await (await call('/v1/musicbrainz/search?q=' + encodeURIComponent('私奔'))).json();
  assert.deepEqual(searchRes.providersUsed, ['musicbrainz']);
  assert.deepEqual(searchRes.degradedProviders, []);
  assert.equal(searchRes.candidates.length, 2);
  assert.equal(searchRes.candidates[0].externalId, `recording/${REC_ID}`);
  assert.equal(searchRes.candidates[0].canonicalUrl, `https://musicbrainz.org/recording/${REC_ID}`);
  assert.equal(searchRes.candidates[0].subtype, 'single');
  assert.equal(searchRes.candidates[0].creator, '曾轶可');
  assert.equal(searchRes.candidates[0].albumTitle, 'Anti!Yico');
  assert.equal(searchRes.candidates[0].coverUrl, `https://coverartarchive.org/release-group/${RG_ID}/front-500`);
  assert.equal(searchRes.candidates[0].coverFallbackUrl, `https://coverartarchive.org/release/${REL_ID}/front-500`);

  assert.equal(searchRes.candidates[1].externalId, ALBUM_RG_ID);
  assert.equal(searchRes.candidates[1].canonicalUrl, `https://musicbrainz.org/release-group/${ALBUM_RG_ID}`);
  assert.equal(searchRes.candidates[1].subtype, 'album');

  // Partial 503 on recording still returns release-groups cleanly without degrading
  const partialRes = await (await call('/v1/musicbrainz/search?q=partial')).json();
  assert.deepEqual(partialRes.degradedProviders, []);
  assert.equal(partialRes.candidates.length, 1);
  assert.equal(partialRes.candidates[0].externalId, ALBUM_RG_ID);

  // Tier 1 /recording/<mbid> URL extraction
  const ext = await (await call('/v1/extract?url=' + encodeURIComponent(`https://musicbrainz.org/recording/${REC_ID}`))).json();
  assert.equal(ext.ok, true);
  assert.equal(ext.tier, 1);
  assert.equal(ext.source.namespace, 'musicbrainz');
  assert.equal(ext.source.externalId, `recording/${REC_ID}`);
  assert.equal(ext.source.canonicalUrl, `https://musicbrainz.org/recording/${REC_ID}`);
  assert.equal(ext.candidate.title, '私奔');
  assert.equal(ext.candidate.subtype, 'single');
  assert.equal(ext.candidate.albumTitle, 'Anti!Yico');
  assert.equal(ext.candidate.coverUrl, `https://coverartarchive.org/release-group/${RG_ID}/front-500`);
});
