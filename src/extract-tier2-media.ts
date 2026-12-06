import {
  findMirrorFallbackForSource,
  findMirrorRuleByHost,
  matchMirrorSourceUrl,
} from './shared/mirror-sources.ts';
import {
  aliases, asRecord, inferLocale, text, year,
  type Candidate, type ExtractSourceMeta,
} from './catalog.ts';
import {
  cleanCreatorName, cleanTitle, extractJsonLdObjects, extractMetaTags, extractTitleTag,
  firstHtmlAttr, firstHtmlText, jsonLdImage, jsonLdNames, normalizeCoverUrl,
  parsePodcastRss, pickJsonLd,
} from './html-utils.ts';
import { cleanSpotifyTitle, extractSpotifyHtmlDetails, SPOTIFY_TITLE_SUFFIXES } from './spotify-meta.ts';

export const MEDIA_TIER2_NAMESPACES = new Set([
  'erogamescape', '2dfan', 'getchu', 'fanza', 'dlsite',
  'itch', 'taptap', 'mobygames', 'howlongtobeat', 'bgg', 'gog', 'epic', 'igdb',
  'imdb', 'letterboxd', 'tmdb', 'thetvdb', 'metacritic', 'opencritic',
  'bandcamp', 'discogs', 'rym', 'xiaoyuzhou', 'netease', 'moegirl',
  'steam', 'bangumi', 'vndb', 'anilist', 'mal', 'bilibili',
  'applemusic', 'applepodcasts', 'musicbrainz', 'spotify', 'youtubemusic',
  'wikipedia', 'wikidata',
]);

const MEDIA_SUFFIXES: Record<string, RegExp[]> = {
  erogamescape: [/\s*(?:-\s*)?ErogameScape.*$/i, /\s*-\s*エロゲー批評空間.*$/],
  '2dfan': [/\s*-\s*2DFan.*$/i, /\s*\|\s*2DFan.*$/i],
  getchu: [/\s*-\s*Getchu\.com.*$/i, /\s*（[^）]*Getchu[^）]*）.*$/i],
  fanza: [/\s*-\s*FANZA.*$/i, /\s*-\s*DMM.*$/i],
  dlsite: [/\s*\[\s*[^\]]+\s*\]\s*\|\s*DLsite.*$/i, /\s*\|\s*DLsite.*$/i],
  letterboxd: [/\s*\(\d{4}\)\s*•\s*Letterboxd.*$/i, /\s*•\s*Letterboxd.*$/i, /\s*-\s*Letterboxd.*$/i],
  imdb: [/\s*\([^)]*\)\s*-\s*IMDb.*$/i, /\s*-\s*IMDb.*$/i],
  tmdb: [/\s*—\s*The Movie Database.*$/i, /\s*\(\d{4}\)\s*$/],
  xiaoyuzhou: [/\s*[-|｜]\s*小宇宙.*$/],
  bandcamp: [/\s*\|\s*[^|]+$/],
  discogs: [/\s*\|\s*Discogs.*$/i],
  rym: [/\s+by\s+[^/]+-\s*Rate Your Music.*$/i, /\s*-\s*Rate Your Music.*$/i],
  taptap: [/\s*-\s*TapTap.*$/i],
  howlongtobeat: [/\s*\|\s*HowLongToBeat.*$/i],
  mobygames: [/\s*-\s*MobyGames.*$/i],
  metacritic: [/\s*(?:Reviews|critic reviews)?\s*-\s*Metacritic.*$/i],
  opencritic: [/\s*-\s*OpenCritic.*$/i],
  moegirl: [/\s*-\s*萌娘百科.*$/],
  netease: [/\s*-\s*网易云音乐.*$/],
  applemusic: [
    /\s*[-–—]\s*(?:Song|Album|Single|EP)(?:\s+with\s+Lyrics)?\s+by\s+.*$/i,
    /\s+by\s+.+?\s+on\s+Apple\s+Music.*$/i,
    /\s*[-–—]\s*Apple\s+Music.*$/i,
  ],
  spotify: [...SPOTIFY_TITLE_SUFFIXES],
};

function schemaMediaType(ld: Record<string, unknown> | undefined, ogType: string): Pick<Candidate, 'mediaType' | 'subtype'> {
  const rawTypes = ld?.['@type'];
  const types = (Array.isArray(rawTypes) ? rawTypes : [rawTypes]).filter((t): t is string => typeof t === 'string').map(t => t.toLowerCase());
  if (types.some(t => t.includes('videogame') || t === 'game')) return { mediaType: 'game' };
  if (types.some(t => t.includes('movie'))) return { mediaType: 'film', subtype: 'movie' };
  if (types.some(t => t.includes('tvseries') || t.includes('tvepisode'))) return { mediaType: 'film', subtype: 'tv' };
  if (types.some(t => t.includes('podcast'))) return { mediaType: 'audio', subtype: 'podcast' };
  if (types.some(t => t.includes('musicalbum') || t.includes('musicrecording'))) return { mediaType: 'audio', subtype: 'album' };
  if (types.some(t => t.includes('book') || t.includes('comic'))) return { mediaType: 'book' };

  const og = ogType.toLowerCase();
  if (og.includes('video') || og.includes('movie')) return { mediaType: 'film', subtype: og.includes('tv') ? 'tv' : 'movie' };
  if (og.includes('music') || og.includes('audio') || og.includes('podcast')) return { mediaType: 'audio' };
  if (og.includes('game')) return { mediaType: 'game' };
  return { mediaType: 'book' };
}

const EROGAMESCAPE_EXTERNAL_IMAGE_HOSTS = [
  'dmm.co.jp',
  'getchu.com',
  'erogamescape.dyndns.org',
  'erogamescape.org',
  'dlsite.jp',
  'dlsite.com',
];

function isPreferredErogamescapeCoverHost(urlStr: string): boolean {
  if (!URL.canParse(urlStr)) return false;
  const host = new URL(urlStr).hostname.toLowerCase().replace(/\.+$/, '');
  return EROGAMESCAPE_EXTERNAL_IMAGE_HOSTS.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function extractErogamescape(html: string, s: ExtractSourceMeta, meta: Map<string, string>, baseUrl: string): Candidate | null {
  const mirrorMatch = matchMirrorSourceUrl(baseUrl);
  const mirrorRule = mirrorMatch ?? findMirrorRuleByHost(baseUrl) ?? (s.isMirror ? findMirrorFallbackForSource(s.namespace, s.externalId) : null);
  const isMirror = Boolean(s.isMirror || mirrorMatch || mirrorRule);
  const requiredTitlePattern = mirrorRule?.requiredTitlePattern ?? /ErogameScape/i;
  if (isMirror && !requiredTitlePattern.test(extractTitleTag(html))) return null;

  const rawTitle = firstHtmlText(html, [
    /<(?:div|h1|h2)\b[^>]*id=["']game_title["'][^>]*>([\s\S]*?)<\/(?:div|h1|h2)>/i,
    /<(?:div|h1)\b[^>]*id=["']soft-title["'][^>]*>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i,
    /<(?:div|h1)\b[^>]*id=["']soft-title["'][^>]*>([\s\S]*?)<\/(?:div|h1)>/i,
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
  ]) || meta.get('og:title') || extractTitleTag(html);
  const title = cleanTitle(rawTitle, MEDIA_SUFFIXES.erogamescape);
  if (!title || /^erogamescape(?:\s*[-－–—]\s*エロゲー批評空間)?$/i.test(title)) return null;
  const brand = cleanCreatorName(firstHtmlText(html, [
    /<tr\b[^>]*id=["']brand["'][^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i,
    /<tr\b[^>]*id=["']brand["'][^>]*>[\s\S]*?<th[^>]*>[\s\S]*?<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/i,
    /<tr\b[^>]*id=["']brand["'][^>]*>\s*<td[^>]*>[\s\S]*?<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i,
    /<tr\b[^>]*id=["']brand["'][^>]*>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/i,
    /<tr\b[^>]*id=["']brand["'][^>]*>([\s\S]*?)<\/tr>/i,
  ]), 200);
  const sell = firstHtmlText(html, [
    /<tr\b[^>]*id=["']sellday["'][^>]*>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/i,
    /<tr\b[^>]*id=["']sellday["'][^>]*>([\s\S]*?)<\/tr>/i,
  ]);
  const primaryCover = normalizeCoverUrl(
    firstHtmlAttr(html, [
      /<div\b[^>]*id=["'](?:main_|soft_)?image["'][^>]*>[\s\S]*?<img\b[^>]*src=["']([^"']+)["']/i,
    ]),
    baseUrl,
  );
  const externalCover = normalizeCoverUrl(
    firstHtmlAttr(html, [
      /<img\b[^>]*src=["']([^"']*(?:dmm\.co\.jp|getchu\.com|dlsite\.jp|dlsite\.com|erogamescape)[^"']+)["']/i,
    ]),
    baseUrl,
  );
  const ogCover = normalizeCoverUrl(meta.get('og:image'), baseUrl);
  const coverUrl = (primaryCover && isPreferredErogamescapeCoverHost(primaryCover))
    ? primaryCover
    : (externalCover
      || (ogCover && isPreferredErogamescapeCoverHost(ogCover) ? ogCover : undefined)
      || primaryCover
      || ogCover);
  return {
    namespace: 'erogamescape', externalId: s.externalId, title, altTitles: aliases([['ja', title]]),
    mediaType: 'game', subtype: 'visual_novel',
    ...(brand ? { creator: text(brand, 200) } : {}),
    ...(year(sell) ? { releaseYear: year(sell) } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl, isNsfw: true,
  };
}

function extract2dfan(html: string, s: ExtractSourceMeta, meta: Map<string, string>, baseUrl: string): Candidate | null {
  const rawTitle = firstHtmlText(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i]) || meta.get('og:title') || extractTitleTag(html);
  const title = cleanTitle(rawTitle, MEDIA_SUFFIXES['2dfan']);
  if (!title) return null;
  const creatorName = cleanCreatorName(firstHtmlText(html, [
    /(?:品牌|制作商|开发商)[:：]?\s*(?:<\/[^>]+>\s*)*(?:<a[^>]*>)?([^<\n\r]+)/i,
  ]), 200);
  const releaseYear = year(firstHtmlText(html, [/(?:发售日期|发行日期)[:：]?\s*([^<\n\r]+)/i]));
  const coverUrl = normalizeCoverUrl(
    firstHtmlAttr(html, [/<div\b[^>]*class=["'][^"']*subject-cover[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*src=["']([^"']+)["']/i])
      || meta.get('og:image'),
    baseUrl,
  );
  const allAges = /(?:全年龄|一般向)/u.test(html.slice(0, 65_536));
  return {
    namespace: '2dfan', externalId: s.externalId, title, altTitles: aliases([[inferLocale(title), title]]),
    mediaType: 'game', subtype: 'visual_novel',
    ...(creatorName ? { creator: text(creatorName, 200) } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl, isNsfw: !allAges,
  };
}

function extractGetchu(html: string, s: ExtractSourceMeta, meta: Map<string, string>, baseUrl: string): Candidate | null {
  const h1Match = /<h1\b[^>]*id=["']soft-title["'][^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const rawTitle = h1Match ? h1Match[1].replace(/<span\b[\s\S]*?<\/span>/gi, '') : (meta.get('og:title') || extractTitleTag(html));
  const title = cleanTitle(rawTitle.replace(/<[^>]+>/g, ' '), MEDIA_SUFFIXES.getchu);
  if (!title) return null;
  const creatorName = cleanCreatorName(
    firstHtmlText(html, [/<a\b[^>]*id=["']brandsite["'][^>]*>([\s\S]*?)<\/a>/i]),
    200,
  );
  const releaseYear = year(firstHtmlText(html, [/(?:発売日|发售日)[:：]?\s*(?:<[^>]*>)*([^<\n\r]+)/i]));
  const coverUrl = normalizeCoverUrl(
    meta.get('og:image') || firstHtmlAttr(html, [
      /<img\b[^>]*src=["']([^"']*brandnew\/\d+\/[^"']*package[^"']*)["']/i,
      /<img\b[^>]*src=["']([^"']*package[^"']+\.(?:jpg|jpeg|png|webp))["']/i,
    ]) || `https://www.getchu.com/brandnew/${s.externalId}/c${s.externalId}package.jpg`,
    baseUrl,
  );
  return {
    namespace: 'getchu', externalId: s.externalId, title, altTitles: aliases([['ja', title]]),
    mediaType: 'game', subtype: 'visual_novel',
    ...(creatorName ? { creator: text(creatorName, 200) } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl, isNsfw: true,
  };
}

function extractXiaoyuzhou(html: string, s: ExtractSourceMeta, meta: Map<string, string>, ld: Record<string, unknown> | undefined, baseUrl: string): Candidate | null {
  let title = '';
  let creatorName: string | undefined;
  let coverUrl: string | undefined;
  let releaseYear: number | undefined;
  const m = /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (m?.[1]) {
    try {
      const pp = asRecord(asRecord(asRecord(JSON.parse(m[1])).props).pageProps);
      const pod = asRecord(pp.podcast || asRecord(pp.episode).podcast);
      const ep = asRecord(pp.episode);
      title = text(ep.title || pod.title);
      creatorName = cleanCreatorName(typeof pod.author === 'string' ? pod.author : typeof ep.author === 'string' ? ep.author : undefined, 200);
      coverUrl = normalizeCoverUrl(text(asRecord(ep.image || pod.image).picUrl || pod.image, 2048), baseUrl);
      releaseYear = year(ep.pubDate || pod.latestEpisodePubDate);
    } catch (error) {
      console.warn('[catalog-edge] Xiaoyuzhou __NEXT_DATA__ parse failed:', error instanceof Error ? error.message : String(error));
    }
  }
  title = title || cleanTitle(text(ld?.name) || meta.get('og:title') || extractTitleTag(html), MEDIA_SUFFIXES.xiaoyuzhou);
  if (!title) return null;
  creatorName = creatorName || cleanCreatorName(jsonLdNames(ld?.author ?? ld?.creator)) || cleanCreatorName(meta.get('author'), 200);
  coverUrl = coverUrl || jsonLdImage(ld?.image, baseUrl) || normalizeCoverUrl(meta.get('og:image'), baseUrl);
  releaseYear = releaseYear || year(ld?.datePublished);
  return {
    namespace: 'xiaoyuzhou', externalId: s.externalId, title, altTitles: aliases([[inferLocale(title), title]]),
    mediaType: 'audio', subtype: 'podcast',
    ...(creatorName ? { creator: creatorName } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

function extractSpotifyTier2(
  html: string,
  s: ExtractSourceMeta,
  meta: Map<string, string>,
  ld: Record<string, unknown> | undefined,
  baseUrl: string,
): Candidate | null {
  const initialDetails = extractSpotifyHtmlDetails(html, meta, undefined, baseUrl);
  const title =
    cleanSpotifyTitle(meta.get('og:title') || '')
    || cleanSpotifyTitle(meta.get('twitter:title') || '')
    || cleanSpotifyTitle(text(ld?.name || ld?.headline))
    || cleanSpotifyTitle(extractTitleTag(html))
    || cleanSpotifyTitle(firstHtmlText(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i]))
    || initialDetails.title
    || '';
  if (!title) return null;

  const details = extractSpotifyHtmlDetails(html, meta, title, baseUrl);
  const creatorName =
    details.creator
    || cleanCreatorName(jsonLdNames(ld?.byArtist ?? ld?.author ?? ld?.creator));
  const releaseYear =
    details.releaseYear
    ?? year(ld?.datePublished || ld?.releaseDate || ld?.startDate || meta.get('music:release_date') || meta.get('og:release_date'));
  const coverUrl =
    details.coverUrl
    || jsonLdImage(ld?.image, baseUrl)
    || normalizeCoverUrl(meta.get('og:image') || meta.get('twitter:image'), baseUrl);
  const albumTitle = s.subtypeHint !== 'album' && s.subtypeHint !== 'podcast' ? details.albumTitle : undefined;

  return {
    namespace: s.namespace,
    externalId: s.externalId,
    title,
    altTitles: aliases([[inferLocale(title), title]]),
    mediaType: s.mediaTypeHint ?? 'audio',
    ...(s.subtypeHint ? { subtype: s.subtypeHint } : {}),
    ...(creatorName ? { creator: creatorName } : {}),
    ...(albumTitle ? { albumTitle } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl,
    isNsfw: Boolean(s.isAdultNamespace),
  };
}

export function extractTier2Media(s: ExtractSourceMeta, html: string, baseUrl: string): Candidate | null {
  const meta = extractMetaTags(html);
  if (s.namespace === 'erogamescape') return extractErogamescape(html, s, meta, baseUrl);
  if (s.namespace === '2dfan') return extract2dfan(html, s, meta, baseUrl);
  if (s.namespace === 'getchu') return extractGetchu(html, s, meta, baseUrl);

  const jsonLd = extractJsonLdObjects(html);
  const ld = pickJsonLd(jsonLd, [
    'Movie', 'TVSeries', 'VideoGame', 'Game', 'MusicAlbum', 'MusicRecording', 'MusicComposition',
    'PodcastSeries', 'PodcastEpisode', 'Product', 'CreativeWork',
  ]);
  if (s.namespace === 'xiaoyuzhou') return extractXiaoyuzhou(html, s, meta, ld, baseUrl);
  if (s.namespace === 'spotify') return extractSpotifyTier2(html, s, meta, ld, baseUrl);

  const suffixes = MEDIA_SUFFIXES[s.namespace] ?? [];
  const rawTitle = firstHtmlText(html, [
    /<h1\b[^>]*id=["']title["'][^>]*>([\s\S]*?)<\/h1>/i,
    /<h1\b[^>]*class=["'][^"']*(?:headline-1|album_title|app-info__title)[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i,
  ]) || text(ld?.name || ld?.headline) || meta.get('og:title') || firstHtmlText(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i]) || extractTitleTag(html);
  let title = cleanTitle(rawTitle, suffixes);
  if (s.namespace === 'howlongtobeat') {
    title = title.replace(/^How long is\s+(.+?)\?+$/i, '$1').replace(/^How long is\s+/i, '').trim();
  }
  if (!title) return null;

  let creatorName = cleanCreatorName(jsonLdNames(ld?.director ?? ld?.byArtist ?? ld?.author ?? ld?.creator ?? ld?.brand))
    || cleanCreatorName(meta.get('music:musician_description'))
    || cleanCreatorName(meta.get('music:musician'))
    || cleanCreatorName(meta.get('author'))
    || cleanCreatorName(firstHtmlText(html, [
      /<a\b[^>]*itemprop=["']byArtist["'][^>]*>([\s\S]*?)<\/a>/i,
      /<a\b[^>]*class=["'][^"']*artist[^"']*["'][^>]*>([\s\S]*?)<\/a>/i,
      /(?:制作|ブランド|メーカー|サークル|开发者|导演)[:：]?\s*(?:<[^>]*>)*([^<\n\r]+)/i,
    ]));
  if (!creatorName && s.namespace === 'applemusic') {
    const ogTitle = meta.get('og:title') || '';
    const ldDesc = text(ld?.description, 400);
    const pageTitle = extractTitleTag(html);
    const amArtist =
      /\s+by\s+(.+?)\s+on\s+Apple[\s\u00a0]+Music/i.exec(ogTitle)?.[1]
      || /Listen to .+? by (.+?) on Apple[\s\u00a0]+Music/i.exec(ldDesc)?.[1]
      || /(?:Song|Album|Single|EP)(?:\s+with\s+Lyrics)?\s+by\s+(.+?)\s*[-–—]\s*Apple[\s\u00a0]+Music/i.exec(pageTitle)?.[1];
    if (amArtist) creatorName = cleanCreatorName(amArtist);
  }

  const releaseYear = year(ld?.datePublished || ld?.releaseDate || ld?.startDate
    || meta.get('music:release_date') || meta.get('video:release_date') || meta.get('og:release_date')
    || firstHtmlText(html, [/(?:発売日|配信開始日|Released|Release Date)[:：]?\s*([^<\n\r]+)/i]));
  const coverUrl = jsonLdImage(ld?.image, baseUrl) || normalizeCoverUrl(meta.get('og:image') || meta.get('twitter:image'), baseUrl);
  const inferred = s.mediaTypeHint ? { mediaType: s.mediaTypeHint, subtype: s.subtypeHint } : schemaMediaType(ld, meta.get('og:type') ?? '');

  return {
    namespace: s.namespace, externalId: s.externalId, title,
    altTitles: aliases([[inferLocale(title), title]]),
    mediaType: inferred.mediaType,
    ...(inferred.subtype ? { subtype: inferred.subtype } : {}),
    ...(creatorName ? { creator: creatorName } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl,
    isNsfw: Boolean(s.isAdultNamespace),
  };
}

export function extractGenericHtmlOrRss(
  html: string, url: string, contentType: string, s: ExtractSourceMeta,
): Candidate | null {
  if (/xml|rss|atom/i.test(contentType) || /^\s*(?:<\?xml\b[^>]*>\s*)?<(?:rss|feed)\b/i.test(html)) {
    return parsePodcastRss(html, url);
  }
  const meta = extractMetaTags(html);
  const jsonLd = extractJsonLdObjects(html);
  const ld = pickJsonLd(jsonLd, [
    'Book', 'ComicSeries', 'VideoGame', 'Game', 'SoftwareApplication',
    'Movie', 'TVSeries', 'TVEpisode', 'MusicAlbum', 'MusicRecording',
    'PodcastSeries', 'PodcastEpisode', 'CreativeWork',
  ]);
  const rawTitle = text(ld?.name || ld?.headline)
    || meta.get('og:title')
    || meta.get('twitter:title')
    || firstHtmlText(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i])
    || extractTitleTag(html);
  const title = text(rawTitle);
  if (!title) return null;

  const inferred = s.mediaTypeHint ? { mediaType: s.mediaTypeHint, subtype: s.subtypeHint } : schemaMediaType(ld, meta.get('og:type') ?? '');
  const creatorName = cleanCreatorName(jsonLdNames(ld?.author ?? ld?.director ?? ld?.byArtist ?? ld?.creator))
    || cleanCreatorName(meta.get('book:author'))
    || cleanCreatorName(meta.get('music:musician_description'))
    || cleanCreatorName(meta.get('author'))
    || cleanCreatorName(meta.get('music:musician'));
  const releaseYear = year(ld?.datePublished || ld?.releaseDate || ld?.startDate
    || meta.get('book:release_date') || meta.get('music:release_date') || meta.get('video:release_date'));
  const coverUrl = jsonLdImage(ld?.image, url) || normalizeCoverUrl(meta.get('og:image') || meta.get('twitter:image'), url);
  const alt = text(Array.isArray(ld?.alternateName) ? ld.alternateName[0] : ld?.alternateName);

  return {
    namespace: s.namespace, externalId: s.externalId, title,
    altTitles: aliases([[inferLocale(title), title], [undefined, alt === title ? '' : alt]]),
    mediaType: inferred.mediaType,
    ...(inferred.subtype ? { subtype: inferred.subtype } : {}),
    ...(creatorName ? { creator: creatorName } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl,
    isNsfw: Boolean(s.isAdultNamespace),
  };
}
