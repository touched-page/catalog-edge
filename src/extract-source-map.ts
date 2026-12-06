import { isAdultSourceNamespace, isAdultSourceUrl } from './shared/media-policy.ts';
import { matchMirrorSourceUrl } from './shared/mirror-sources.ts';
import type { ExtractSourceMeta } from './catalog.ts';

type Classifier = (u: URL, host: string, path: string) => ExtractSourceMeta | null;

function meta(
  namespace: string, externalId: string, canonicalUrl: string,
  extra: Partial<Omit<ExtractSourceMeta, 'namespace' | 'externalId' | 'url' | 'canonicalUrl' | 'verified'>> = {},
): ExtractSourceMeta {
  const adult = Boolean(extra.isAdultNamespace || isAdultSourceNamespace(namespace) || isAdultSourceUrl(canonicalUrl));
  return {
    namespace,
    externalId,
    url: canonicalUrl,
    canonicalUrl,
    verified: true,
    ...extra,
    ...(adult ? { isAdultNamespace: true } : {}),
  };
}

function rx(
  hosts: readonly string[], pattern: RegExp,
  build: (m: RegExpExecArray, u: URL, host: string) => ExtractSourceMeta | null,
): [readonly string[], Classifier] {
  return [hosts, (u, host, path) => {
    const m = pattern.exec(path);
    return m ? build(m, u, host) : null;
  }];
}

const EXACT_RULES: Array<[readonly string[], Classifier]> = [
  rx(['store.steampowered.com'], /^\/(?:agecheck\/)?app\/(\d+)/,
    m => meta('steam', m[1], `https://store.steampowered.com/app/${m[1]}/`, { mediaTypeHint: 'game' })),
  rx(['xbox.com', 'www.xbox.com'], /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?games\/store\/(?:[^/]+\/)?([A-Za-z0-9]{12})(?:\/|$)/i,
    m => meta('xbox', m[1].toUpperCase(), `https://www.xbox.com/games/store/_/${m[1].toUpperCase()}`, { mediaTypeHint: 'game' })),
  rx(['apps.microsoft.com'], /^\/(?:store\/)?detail\/(?:[^/]+\/)?([A-Za-z0-9]{12})(?:\/|$)/i,
    m => meta('xbox', m[1].toUpperCase(), `https://www.xbox.com/games/store/_/${m[1].toUpperCase()}`, { mediaTypeHint: 'game' })),
  rx(['microsoft.com', 'www.microsoft.com'], /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?p\/[^/]+\/([A-Za-z0-9]{12})(?:\/|$)/i,
    m => meta('xbox', m[1].toUpperCase(), `https://www.xbox.com/games/store/_/${m[1].toUpperCase()}`, { mediaTypeHint: 'game' })),
  rx(['bgm.tv', 'bangumi.tv', 'chii.in'], /^\/subject\/(\d+)/,
    m => meta('bangumi', m[1], `https://bgm.tv/subject/${m[1]}`)),
  rx(['vndb.org', 'www.vndb.org'], /^\/(v\d+)/,
    m => meta('vndb', m[1], `https://vndb.org/${m[1]}`, { mediaTypeHint: 'game', subtypeHint: 'visual_novel' })),
  rx(['ranobedb.org', 'www.ranobedb.org'], /^\/(series|book)\/(\d+)/i,
    m => meta('ranobedb', m[2], `https://ranobedb.org/${m[1].toLowerCase()}/${m[2]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['ncode.syosetsu.com'], /^\/([a-z0-9]+)/i,
    m => meta('syosetsu', m[1].toLowerCase(), `https://ncode.syosetsu.com/${m[1].toLowerCase()}/`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['novel18.syosetsu.com'], /^\/([a-z0-9]+)/i,
    m => meta('syosetsu', m[1].toLowerCase(), `https://novel18.syosetsu.com/${m[1].toLowerCase()}/`, { mediaTypeHint: 'book', subtypeHint: 'web_novel', isAdultNamespace: true })),
  rx(['openlibrary.org', 'www.openlibrary.org'], /^\/(works|books)\/(OL\d+[WM])/i,
    m => meta('openlibrary', m[2].toUpperCase(), `https://openlibrary.org/${m[1].toLowerCase()}/${m[2].toUpperCase()}`, { mediaTypeHint: 'book' })),
  [['mangaupdates.com', 'www.mangaupdates.com'],
    (u, _h, path) => {
      const m = /^\/series\/([a-z0-9]+)/i.exec(path);
      const id = m?.[1] ?? (/^\/series\.html$/i.test(path) ? (/^\d+$/.test(u.searchParams.get('id') ?? '') ? u.searchParams.get('id')! : '') : '');
      return id ? meta('mangaupdates', id, `https://www.mangaupdates.com/series/${id}`, { mediaTypeHint: 'book', subtypeHint: 'comic' }) : null;
    },
  ],
  rx(['anilist.co', 'www.anilist.co'], /^\/(anime|manga)\/(\d+)/i,
    m => meta('anilist', `${m[1].toLowerCase()}/${m[2]}`, `https://anilist.co/${m[1].toLowerCase()}/${m[2]}`,
      { mediaTypeHint: m[1].toLowerCase() === 'anime' ? 'film' : 'book', subtypeHint: m[1].toLowerCase() === 'anime' ? 'anime' : 'comic' })),
  rx(['myanimelist.net', 'www.myanimelist.net'], /^\/(anime|manga)\/(\d+)/i,
    m => meta('mal', `${m[1].toLowerCase()}/${m[2]}`, `https://myanimelist.net/${m[1].toLowerCase()}/${m[2]}`,
      { mediaTypeHint: m[1].toLowerCase() === 'anime' ? 'film' : 'book', subtypeHint: m[1].toLowerCase() === 'anime' ? 'anime' : 'comic' })),
  rx(['gog.com', 'www.gog.com'], /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?game\/([a-z0-9_-]+)/i,
    m => meta('gog', m[1], `https://www.gog.com/en/game/${m[1]}`, { mediaTypeHint: 'game' })),
  [['music.apple.com', 'itunes.apple.com'], (u, _h, path) => {
    const song = /^\/(?:[a-z]{2}\/)?song\/(?:[^/]+\/)?(\d+)/i.exec(path);
    if (song) {
      return meta('applemusic', `song/${song[1]}`, `https://music.apple.com/song/${song[1]}`, { mediaTypeHint: 'audio', subtypeHint: 'single' });
    }
    const album = /^\/(?:[a-z]{2}\/)?album\/(?:[^/]+\/)?(\d+)/i.exec(path);
    if (!album) return null;
    const trackIds = u.searchParams.getAll('i');
    if (trackIds.length === 1 && /^\d+$/.test(trackIds[0])) {
      return meta('applemusic', `song/${trackIds[0]}`, `https://music.apple.com/song/${trackIds[0]}`, { mediaTypeHint: 'audio', subtypeHint: 'single' });
    }
    if (trackIds.length > 0) return null;
    return meta('applemusic', album[1], `https://music.apple.com/album/${album[1]}`, { mediaTypeHint: 'audio', subtypeHint: 'album' });
  }],
  rx(['podcasts.apple.com'], /^\/(?:[a-z]{2}\/)?podcast\/(?:[^/]+\/)?id(\d+)/i,
    m => meta('applepodcasts', m[1], `https://podcasts.apple.com/podcast/id${m[1]}`, { mediaTypeHint: 'audio', subtypeHint: 'podcast' })),
  rx(['musicbrainz.org', 'www.musicbrainz.org'], /^\/(release-group|release|recording)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
    m => {
      const kind = m[1].toLowerCase();
      const mbid = m[2].toLowerCase();
      if (kind === 'recording') {
        return meta('musicbrainz', `recording/${mbid}`, `https://musicbrainz.org/recording/${mbid}`, { mediaTypeHint: 'audio', subtypeHint: 'single' });
      }
      return meta('musicbrainz', mbid, `https://musicbrainz.org/${kind}/${mbid}`, { mediaTypeHint: 'audio', subtypeHint: 'album' });
    }),
  [['erogamescape.dyndns.org', 'erogamescape.org'], (u, _h, path) => {
    const id = /game\.php$/i.test(path) ? u.searchParams.get('game') ?? '' : '';
    return /^\d+$/.test(id)
      ? meta('erogamescape', id, `https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=${id}`, { mediaTypeHint: 'game', subtypeHint: 'visual_novel', isAdultNamespace: true })
      : null;
  }],
  rx(['2dfan.com', 'www.2dfan.com'], /^\/subjects\/(\d+)/,
    m => meta('2dfan', m[1], `https://2dfan.com/subjects/${m[1]}`, { mediaTypeHint: 'game', subtypeHint: 'visual_novel' })),
  rx(['dlsite.com', 'www.dlsite.com'], /\/product_id\/([a-z]{2}\d+)/i,
    m => meta('dlsite', m[1].toUpperCase(), `https://www.dlsite.com/maniax/work/=/product_id/${m[1].toUpperCase()}.html`, { mediaTypeHint: 'game', isAdultNamespace: true })),
  [['getchu.com', 'www.getchu.com'], (u, _h, path) => {
    const id = /soft\.phtml$/i.test(path) ? u.searchParams.get('id') ?? '' : '';
    return /^\d+$/.test(id)
      ? meta('getchu', id, `https://www.getchu.com/soft.phtml?id=${id}`, { mediaTypeHint: 'game', subtypeHint: 'visual_novel', isAdultNamespace: true, defaultCharset: 'euc-jp' })
      : null;
  }],
  rx(['dmm.co.jp', 'www.dmm.co.jp', 'dlsoft.dmm.co.jp', 'fanza.com', 'www.fanza.com'], /\/cid=([a-z0-9_]+)/i,
    (m, _u, host) => meta('fanza', m[1], `https://${host.includes('fanza') ? 'www.fanza.com' : 'www.dmm.co.jp'}/dc/doujin/-/detail/=/cid=${m[1]}/`, { mediaTypeHint: 'game', isAdultNamespace: true })),
  rx(['book.qidian.com', 'www.qidian.com', 'qidian.com', 'm.qidian.com', 'read.qidian.com'], /^\/(?:info|book)\/(\d+)/,
    m => meta('qidian', m[1], `https://book.qidian.com/info/${m[1]}/`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['fanqienovel.com', 'www.fanqienovel.com', 'm.fanqienovel.com', 'changdunovel.com'], /^\/page\/(\d+)/,
    m => meta('fanqie', m[1], `https://fanqienovel.com/page/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['weread.qq.com'], /^\/web\/bookDetail\/([a-zA-Z0-9_-]+)/,
    m => meta('weread', m[1], `https://weread.qq.com/web/bookDetail/${m[1]}`, { mediaTypeHint: 'book' })),
  [['jjwxc.net', 'www.jjwxc.net', 'm.jjwxc.net', 'my.jjwxc.net'], (u, _h, path) => {
    const id = (/onebook\.php$/i.test(path) ? u.searchParams.get('novelid') : /^\/book2\/(\d+)/.exec(path)?.[1]) ?? '';
    return /^\d+$/.test(id)
      ? meta('jjwxc', id, `https://www.jjwxc.net/onebook.php?novelid=${id}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel', defaultCharset: 'gb18030' })
      : null;
  }],
  rx(['ciweimao.com', 'www.ciweimao.com', 'wap.ciweimao.com', 'mip.ciweimao.com'], /^\/book\/(\d+)/,
    m => meta('ciweimao', m[1], `https://www.ciweimao.com/book/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['book.sfacg.com', 'sfacg.com', 'm.sfacg.com', 'www.sfacg.com'], /^\/Novel\/(\d+)/i,
    m => meta('sfacg', m[1], `https://book.sfacg.com/Novel/${m[1]}/`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['wenku8.net', 'www.wenku8.net', 'www.wenku8.cc', 'wenku8.cc'], /^\/(?:book|novel\/\d+)\/(\d+)(?:\.htm|\/|$)/i,
    m => meta('wenku8', m[1], `https://www.wenku8.net/book/${m[1]}.htm`, { mediaTypeHint: 'book', subtypeHint: 'light_novel', defaultCharset: 'gb18030' })),
  rx(['gongzicp.com', 'www.gongzicp.com', 'm.gongzicp.com'], /^\/novel-(\d+)\.html/,
    m => meta('gongzicp', m[1], `https://www.gongzicp.com/novel-${m[1]}.html`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['books.com.tw', 'www.books.com.tw'], /^\/products\/([a-zA-Z0-9]+)/,
    m => meta('books_tw', m[1], `https://www.books.com.tw/products/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['readmoo.com', 'www.readmoo.com', 'store.readmoo.com'], /^\/book\/(\d+)/,
    m => meta('readmoo', m[1], `https://readmoo.com/book/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['ypshuo.com', 'www.ypshuo.com'], /^\/(?:novel|book)\/(\d+)(?:\.html)?(?:\/|$)/i,
    m => meta('ypshuo', m[1], `https://www.ypshuo.com/novel/${m[1]}.html`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  [['book.douban.com', 'movie.douban.com', 'music.douban.com', 'www.douban.com', 'douban.com', 'm.douban.com'], (_u, host, path) => {
    const gm = /^\/game\/(\d+)(?:\/|$)/i.exec(path);
    if (gm) return meta('douban', gm[1], `https://www.douban.com/game/${gm[1]}/`, { mediaTypeHint: 'game' });
    const mob = /^\/(book|movie|music)\/subject\/(\d+)(?:\/|$)/i.exec(path);
    if (mob) {
      const kind = mob[1].toLowerCase();
      const mediaTypeHint = kind === 'movie' ? 'film' : kind === 'music' ? 'audio' : 'book';
      return meta('douban', mob[2], `https://${kind}.douban.com/subject/${mob[2]}/`, { mediaTypeHint });
    }
    const sub = /^\/subject\/(\d+)(?:\/|$)/i.exec(path);
    if (!sub) return null;
    const prefix = host.startsWith('book.') || host.startsWith('movie.') || host.startsWith('music.') ? host.split('.')[0] : 'www';
    const mediaTypeHint = prefix === 'movie' ? 'film' : prefix === 'music' ? 'audio' : prefix === 'book' ? 'book' : undefined;
    return meta('douban', sub[1], `https://${prefix}.douban.com/subject/${sub[1]}/`, { mediaTypeHint });
  }],
  rx(['kakuyomu.jp', 'www.kakuyomu.jp'], /^\/works\/(\d+)/,
    m => meta('kakuyomu', m[1], `https://kakuyomu.jp/works/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['novelpia.com', 'www.novelpia.com', 'global.novelpia.com'], /^\/novel\/(\d+)/,
    m => meta('novelpia', m[1], `https://novelpia.com/novel/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['novel.munpia.com', 'munpia.com', 'www.munpia.com'], /^\/(\d+)/,
    m => meta('munpia', m[1], `https://novel.munpia.com/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['page.kakao.com'], /^\/content\/(\d+)/,
    m => meta('kakaopage', m[1], `https://page.kakao.com/content/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  [['series.naver.com', 'm.series.naver.com'], (u, _h, path) => {
    const kind = /^\/(novel|comic)\/detail\.series$/i.exec(path)?.[1]?.toLowerCase();
    const id = kind ? u.searchParams.get('productNo') ?? '' : '';
    return /^\d+$/.test(id)
      ? meta('naverseries', id, `https://series.naver.com/${kind}/detail.series?productNo=${id}`, { mediaTypeHint: 'book', subtypeHint: kind === 'comic' ? 'comic' : 'web_novel' })
      : null;
  }],
  rx(['ridibooks.com', 'www.ridibooks.com'], /^\/books\/(\d+)/,
    m => meta('ridibooks', m[1], `https://ridibooks.com/books/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['archiveofourown.org', 'www.archiveofourown.org'], /^\/works\/(\d+)/,
    m => meta('ao3', m[1], `https://archiveofourown.org/works/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['boardgamegeek.com', 'www.boardgamegeek.com'], /^\/boardgame\/(\d+)/,
    m => meta('bgg', m[1], `https://boardgamegeek.com/boardgame/${m[1]}`, { mediaTypeHint: 'game', subtypeHint: 'tabletop' })),
  rx(['xiaoyuzhoufm.com', 'www.xiaoyuzhoufm.com'], /^\/(podcast|episode)\/([a-z0-9]+)/i,
    m => meta('xiaoyuzhou', `${m[1].toLowerCase()}/${m[2]}`, `https://www.xiaoyuzhoufm.com/${m[1].toLowerCase()}/${m[2]}`, { mediaTypeHint: 'audio', subtypeHint: 'podcast' })),
  rx(['wikidata.org', 'www.wikidata.org'], /^\/(?:wiki|entity)\/(Q\d+)/i,
    m => meta('wikidata', m[1].toUpperCase(), `https://www.wikidata.org/wiki/${m[1].toUpperCase()}`)),
  rx(['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'], /^\/bangumi\/(?:media\/(md\d+)|play\/((?:ep|ss)\d+))/,
    m => meta('bilibili', m[1] ?? m[2], m[1] ? `https://www.bilibili.com/bangumi/media/${m[1]}` : `https://www.bilibili.com/bangumi/play/${m[2]}`, { mediaTypeHint: 'film', subtypeHint: 'anime' })),
  rx(['open.spotify.com'], /^\/(?:intl-[a-z-]+\/)?(album|track|show|episode)\/([a-zA-Z0-9]+)/,
    m => meta('spotify', `${m[1]}/${m[2]}`, `https://open.spotify.com/${m[1]}/${m[2]}`, {
      mediaTypeHint: 'audio',
      subtypeHint: m[1] === 'show' || m[1] === 'episode' ? 'podcast' : m[1] === 'track' ? 'single' : 'album',
    })),
  [['music.youtube.com'], (u) => {
    const vid = u.searchParams.get('v') ?? u.searchParams.get('list') ?? '';
    return /^[A-Za-z0-9_-]+$/.test(vid)
      ? meta('youtubemusic', vid, u.searchParams.has('v') ? `https://music.youtube.com/watch?v=${vid}` : `https://music.youtube.com/playlist?list=${vid}`, { mediaTypeHint: 'audio' })
      : null;
  }],
  rx(['imdb.com', 'www.imdb.com', 'm.imdb.com'], /^\/title\/(tt\d+)/,
    m => meta('imdb', m[1], `https://www.imdb.com/title/${m[1]}/`, { mediaTypeHint: 'film' })),
  rx(['letterboxd.com', 'www.letterboxd.com'], /^\/film\/([a-z0-9-]+)/i,
    m => meta('letterboxd', m[1], `https://letterboxd.com/film/${m[1]}/`, { mediaTypeHint: 'film', subtypeHint: 'movie' })),
  rx(['goodreads.com', 'www.goodreads.com'], /^\/book\/show\/(\d+)/,
    m => meta('goodreads', m[1], `https://www.goodreads.com/book/show/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['royalroad.com', 'www.royalroad.com'], /^\/fiction\/(\d+)/,
    m => meta('royalroad', m[1], `https://www.royalroad.com/fiction/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['themoviedb.org', 'www.themoviedb.org'], /^\/(movie|tv)\/(\d+)/,
    m => meta('tmdb', `${m[1]}/${m[2]}`, `https://www.themoviedb.org/${m[1]}/${m[2]}`, { mediaTypeHint: 'film', subtypeHint: m[1] })),
  rx(['bookwalker.jp', 'global.bookwalker.jp', 'bookwalker.com.tw', 'www.bookwalker.com.tw'], /^\/(de[a-z0-9-]+|(?:series|product)\/\d+)/i,
    (m, _u, host) => meta('bookwalker', m[1], `https://${host}/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['kadokawa.co.jp', 'www.kadokawa.co.jp'], /^\/product\/(\d+)/,
    m => meta('kadokawa', m[1], `https://www.kadokawa.co.jp/product/${m[1]}/`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['dengekibunko.jp'], /^\/product\/([^?#]+?\.html)/,
    m => meta('dengekibunko', m[1], `https://dengekibunko.jp/product/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['mfbunkoj.jp'], /^\/product\/([^?#]+?\.html)/,
    m => meta('mfbunkoj', m[1], `https://mfbunkoj.jp/product/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['ga.sbcr.jp'], /^\/product\/([^?#]+)/,
    m => meta('gabunko', m[1].replace(/\/$/, ''), `https://ga.sbcr.jp/product/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['fantasiabunko.jp'], /^\/product\/([^?#]+?\.html)/,
    m => meta('fantasiabunko', m[1], `https://fantasiabunko.jp/product/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['sneakerbunko.jp'], /^\/product\/([^?#]+?\.html)/,
    m => meta('sneakerbunko', m[1], `https://sneakerbunko.jp/product/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['gagagabunko.jp', 'www.gagagabunko.jp', 'shogakukan.co.jp', 'www.shogakukan.co.jp'], /^\/books\/(\d+)/,
    (m, _u, host) => meta('gagagabunko', m[1], `https://${host}/books/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  [['over-lap.co.jp', 'www.over-lap.co.jp'], (u, _h, path) => {
    const id = u.searchParams.get('g') ?? u.searchParams.get('pid') ?? (/\/(?:Form\/Product\/ProductDetail\.aspx|detail)\/([A-Za-z0-9_-]+)/.exec(path)?.[1] ?? '');
    return id ? meta('overlap', id, u.href.split('#')[0], { mediaTypeHint: 'book', subtypeHint: 'light_novel' }) : null;
  }],
  rx(['dash.shueisha.co.jp'], /^\/bookDetail\/index\/([^/?#]+)/,
    m => meta('dashx', m[1], `https://dash.shueisha.co.jp/bookDetail/index/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'light_novel' })),
  rx(['ndlsearch.ndl.go.jp', 'id.ndl.go.jp', 'iss.ndl.go.jp'], /^\/(?:books|bib)\/([A-Za-z0-9_-]+)/,
    (m, _u, host) => meta('ndl', m[1], `https://${host}${m[0]}`, { mediaTypeHint: 'book' })),
  rx(['syosetu.org', 'www.syosetu.org'], /^\/novel\/(\d+)/,
    m => meta('hameln', m[1], `https://syosetu.org/novel/${m[1]}/`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['alphapolis.co.jp', 'www.alphapolis.co.jp'], /^\/novel\/(\d+\/\d+)/,
    m => meta('alphapolis', m[1], `https://www.alphapolis.co.jp/novel/${m[1]}`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['novelupdates.com', 'www.novelupdates.com'], /^\/series\/([a-z0-9-]+)/i,
    m => meta('novelupdates', m[1], `https://www.novelupdates.com/series/${m[1]}/`, { mediaTypeHint: 'book', subtypeHint: 'web_novel' })),
  rx(['app.thestorygraph.com', 'thestorygraph.com', 'www.thestorygraph.com'], /^\/books\/([a-z0-9-]+)/i,
    m => meta('storygraph', m[1], `https://app.thestorygraph.com/books/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['worldcat.org', 'www.worldcat.org', 'search.worldcat.org'], /^\/title\/(\d+)/,
    m => meta('worldcat', m[1], `https://search.worldcat.org/title/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['catalogue.bnf.fr', 'data.bnf.fr'], /^\/ark:\/12148\/([a-z0-9]+)/i,
    (m, _u, host) => meta('bnf', m[1], `https://${host}/ark:/12148/${m[1]}`, { mediaTypeHint: 'book' })),
  [['bibliotek.dk', 'www.bibliotek.dk'], (u, _h, path) => {
    const id = /^\/work\/([^/?#]+)/.exec(path)?.[1] ?? u.searchParams.get('pid') ?? '';
    return id ? meta('bibliotek_dk', id, u.href.split('#')[0], { mediaTypeHint: 'book' }) : null;
  }],
  rx(['bookwyrm.social', 'www.bookwyrm.social'], /^\/book\/(\d+)/,
    m => meta('bookwyrm', m[1], `https://bookwyrm.social/book/${m[1]}`, { mediaTypeHint: 'book' })),
  rx(['taptap.cn', 'www.taptap.cn', 'taptap.io', 'www.taptap.io'], /^\/app\/(\d+)/,
    (m, _u, host) => meta('taptap', m[1], `https://${host}/app/${m[1]}`, { mediaTypeHint: 'game' })),
  rx(['mobygames.com', 'www.mobygames.com'], /^\/game\/(\d+)/,
    m => meta('mobygames', m[1], `https://www.mobygames.com/game/${m[1]}/`, { mediaTypeHint: 'game' })),
  rx(['howlongtobeat.com', 'www.howlongtobeat.com'], /^\/game\/(\d+)/,
    m => meta('howlongtobeat', m[1], `https://howlongtobeat.com/game/${m[1]}`, { mediaTypeHint: 'game' })),
  rx(['store.epicgames.com'], /^\/(?:[a-z-]+\/)?p\/([a-z0-9-]+)/i,
    m => meta('epic', m[1], `https://store.epicgames.com/p/${m[1]}`, { mediaTypeHint: 'game' })),
  rx(['igdb.com', 'www.igdb.com'], /^\/games\/([a-z0-9-]+)/i,
    m => meta('igdb', m[1], `https://www.igdb.com/games/${m[1]}`, { mediaTypeHint: 'game' })),
  rx(['thetvdb.com', 'www.thetvdb.com'], /^\/(series|movies)\/([a-z0-9-]+)/i,
    m => meta('thetvdb', `${m[1]}/${m[2]}`, `https://www.thetvdb.com/${m[1]}/${m[2]}`, { mediaTypeHint: 'film' })),
  rx(['metacritic.com', 'www.metacritic.com'], /^\/(game|movie|tv)\/([a-z0-9-]+)/i,
    m => meta('metacritic', `${m[1]}/${m[2]}`, `https://www.metacritic.com/${m[1]}/${m[2]}/`, { mediaTypeHint: m[1] === 'game' ? 'game' : 'film' })),
  rx(['opencritic.com', 'www.opencritic.com'], /^\/game\/(\d+)/,
    m => meta('opencritic', m[1], `https://opencritic.com/game/${m[1]}/`, { mediaTypeHint: 'game' })),
  rx(['discogs.com', 'www.discogs.com'], /^\/(?:[a-z]{2}\/)?(release|master)\/(\d+)/i,
    m => meta('discogs', `${m[1]}/${m[2]}`, `https://www.discogs.com/${m[1]}/${m[2]}`, { mediaTypeHint: 'audio', subtypeHint: 'album' })),
  rx(['rateyourmusic.com', 'www.rateyourmusic.com'], /^\/release\/([A-Za-z0-9_-]+\/[A-Za-z0-9_./%-]*[A-Za-z0-9_%-])/i,
    m => meta('rym', m[1], `https://rateyourmusic.com/release/${m[1]}/`, { mediaTypeHint: 'audio', subtypeHint: 'album' })),
  [['music.163.com'], (u) => {
    const q = u.hash.includes('?') ? u.hash.split('?')[1] : u.search.slice(1);
    const kind = (/#\/(album|song)\b/i.exec(u.hash)?.[1] ?? /^\/(album|song)\b/i.exec(u.pathname)?.[1])?.toLowerCase();
    const id = new URLSearchParams(q).get('id') ?? '';
    return kind && /^\d+$/.test(id)
      ? meta('netease', `${kind}/${id}`, `https://music.163.com/${kind}?id=${id}`, {
          mediaTypeHint: 'audio',
          subtypeHint: kind === 'song' ? 'single' : 'album',
        })
      : null;
  }],
  rx(['moegirl.org.cn', 'zh.moegirl.org.cn', 'mzh.moegirl.org.cn', 'moegirl.org', 'zh.moegirl.org'], /^\/([^?#]+)/,
    m => meta('moegirl', m[1].slice(0, 180), `https://zh.moegirl.org.cn/${m[1]}`)),
  rx(['neodb.social', 'www.neodb.social'],
    /^\/((?:book|movie|game|album|podcast|tv\/season|tv|performance\/production|performance)\/[A-Za-z0-9_-]{8,64})(?:\/|$)/i,
    m => {
      const parts = m[1].split('/');
      const uuid = parts.pop()!;
      const prefix = parts.map(seg => seg.toLowerCase()).join('/');
      const extId = `${prefix}/${uuid}`;
      const hint = prefix === 'book' ? { mediaTypeHint: 'book' as const }
        : prefix === 'movie' ? { mediaTypeHint: 'film' as const, subtypeHint: 'movie' }
          : prefix.startsWith('tv') ? { mediaTypeHint: 'film' as const, subtypeHint: 'tv' }
            : prefix === 'game' ? { mediaTypeHint: 'game' as const }
              : prefix === 'album' ? { mediaTypeHint: 'audio' as const, subtypeHint: 'album' }
                : prefix === 'podcast' ? { mediaTypeHint: 'audio' as const, subtypeHint: 'podcast' }
                  : { mediaTypeHint: 'other' as const, subtypeHint: 'performance' };
      return meta('neodb', extId, `https://neodb.social/${extId}`, hint);
    }),
];

const BY_HOST = new Map<string, Classifier[]>();
for (const [hosts, fn] of EXACT_RULES) {
  for (const h of hosts) {
    const list = BY_HOST.get(h) ?? [];
    list.push(fn);
    BY_HOST.set(h, list);
  }
}

export function classifySourceUrl(rawUrl: string): ExtractSourceMeta {
  const mirrorMatch = matchMirrorSourceUrl(rawUrl);
  if (mirrorMatch) {
    return meta(mirrorMatch.namespace, mirrorMatch.externalId, mirrorMatch.canonicalUrl, {
      ...(mirrorMatch.mediaTypeHint ? { mediaTypeHint: mirrorMatch.mediaTypeHint } : {}),
      ...(mirrorMatch.subtypeHint ? { subtypeHint: mirrorMatch.subtypeHint } : {}),
      ...(mirrorMatch.isAdultNamespace !== undefined ? { isAdultNamespace: mirrorMatch.isAdultNamespace } : {}),
      isMirror: true,
    });
  }
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  const path = u.pathname || '/';
  for (const fn of BY_HOST.get(host) ?? []) {
    const matched = fn(u, host, path);
    if (matched) return matched;
  }
  if (host.startsWith('books.google.')) {
    const gid = u.searchParams.get('id') ?? '';
    if (/^[a-z0-9_-]+$/i.test(gid)) {
      return meta('googlebooks', gid, `https://books.google.com/books?id=${gid}`, { mediaTypeHint: 'book' });
    }
  }
  const wikiMatch = /^([a-z-]+)\.wikipedia\.org$/.exec(host);
  if (wikiMatch) {
    const slug = /^\/wiki\/([^?#]+)/.exec(path)?.[1];
    if (slug) return meta('wikipedia', `${wikiMatch[1]}:${slug}`.slice(0, 180), `https://${wikiMatch[1]}.wikipedia.org/wiki/${slug}`);
  }
  const bcMatch = /^([a-z0-9-]+)\.bandcamp\.com$/.exec(host);
  if (bcMatch) {
    const bm = /^\/(album|track)\/([a-z0-9-]+)/i.exec(path);
    if (bm) return meta('bandcamp', `${bcMatch[1]}/${bm[1]}/${bm[2]}`, `https://${bcMatch[1]}.bandcamp.com/${bm[1]}/${bm[2]}`, { mediaTypeHint: 'audio', subtypeHint: bm[1] });
  }
  const itchMatch = /^([a-z0-9-]+)\.itch\.io$/.exec(host);
  if (itchMatch && path.length > 1) {
    const slug = path.replace(/^\/+|\/+$/g, '').split('/')[0];
    if (slug) return meta('itch', `${itchMatch[1]}/${slug}`, `https://${itchMatch[1]}.itch.io/${slug}`, { mediaTypeHint: 'game' });
  }
  if (/^(?:www\.)?amazon\.[a-z.]+$/.test(host)) {
    const asin = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i.exec(path)?.[1];
    if (asin) return meta('amazon', asin.toUpperCase(), `https://${host}/dp/${asin.toUpperCase()}`, { mediaTypeHint: 'book' });
  }
  const canonicalUrl = `${u.origin}${u.pathname}${u.search}`;
  const fallbackId = `${host}${path}`.slice(0, 200);
  return { namespace: 'web', externalId: fallbackId, url: canonicalUrl, canonicalUrl, verified: false };
}
