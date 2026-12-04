import {
  aliases, asRecord, cover, creator, id, jsonPost, localeOf, providerJson, records,
  searchUrl, stripOuterBookQuotes, text, year,
  type Candidate, type Env, type ExtractSourceMeta, type Locale,
} from './catalog.ts';
import { decodeEntities, decodeHtmlBytes, normalizeCoverUrl } from './html-utils.ts';
import { safeFetchBytes } from './ssrf.ts';

const STEAM_LANG: Record<Locale, string> = { 'zh-CN': 'schinese', 'zh-TW': 'tchinese', ja: 'japanese', ko: 'koreana', en: 'english' };
const TMDB_LANG: Record<Locale, string> = { 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', ja: 'ja-JP', ko: 'ko-KR', en: 'en-US' };
const BGM_TYPE = new Map<number, Pick<Candidate, 'mediaType' | 'subtype'>>([
  [1, { mediaType: 'book' }], [2, { mediaType: 'film', subtype: 'anime' }], [3, { mediaType: 'audio' }],
  [4, { mediaType: 'game' }], [6, { mediaType: 'film', subtype: 'movie' }],
]);
const ANILIST_BY_ID_QUERY = `query($id:Int,$type:MediaType){Media(id:$id,type:$type){id type format isAdult title{native romaji english} startDate{year} coverImage{large medium} studios(isMain:true){nodes{name}}}}`;

const WIKIDATA_MEDIA: Record<string, Pick<Candidate, 'mediaType' | 'subtype'>> = {
  Q11424: { mediaType: 'film', subtype: 'movie' }, Q5398426: { mediaType: 'film', subtype: 'tv' },
  Q1107: { mediaType: 'film', subtype: 'anime' }, Q7889: { mediaType: 'game' },
  Q131436: { mediaType: 'game', subtype: 'board_game' }, Q482994: { mediaType: 'audio', subtype: 'album' },
  Q571: { mediaType: 'book' }, Q7725634: { mediaType: 'book' }, Q8274: { mediaType: 'book', subtype: 'comic' },
  Q747381: { mediaType: 'book', subtype: 'light_novel' },
};

function pickLocaleTitle(locale: Locale, ja: string, en: string, def: string): string {
  return locale === 'ja' ? (ja || def || en) : locale === 'en' ? (en || def || ja) : (def || en || ja);
}

async function t1Steam(s: ExtractSourceMeta, locale: Locale, signal: AbortSignal): Promise<Candidate | null> {
  const data = asRecord(await providerJson(searchUrl('https://store.steampowered.com/api/appdetails', {
    appids: s.externalId, l: STEAM_LANG[locale],
  }), signal));
  const entry = asRecord(data[s.externalId]);
  if (entry.success !== true) return null;
  const d = asRecord(entry.data);
  const title = stripOuterBookQuotes(text(d.name));
  if (!title) return null;
  const descIds = Array.isArray(asRecord(d.content_descriptors).ids) ? (asRecord(d.content_descriptors).ids as unknown[]) : [];
  return {
    namespace: 'steam', externalId: s.externalId, title, altTitles: aliases([[locale, title]]),
    mediaType: 'game',
    creator: creator(Array.isArray(d.developers) ? d.developers : []),
    releaseYear: year(asRecord(d.release_date).date),
    coverUrl: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${s.externalId}/library_600x900.jpg`,
    coverFallbackUrl: cover(d.header_image, ['.steamstatic.com', 'steamcdn-a.akamaihd.net']),
    canonicalUrl: s.canonicalUrl,
    isNsfw: Number(d.required_age ?? 0) >= 18 || descIds.includes(3),
  };
}

async function t1Bangumi(s: ExtractSourceMeta, locale: Locale, signal: AbortSignal): Promise<Candidate | null> {
  const item = asRecord(await providerJson(`https://api.bgm.tv/v0/subjects/${s.externalId}`, signal));
  const type = BGM_TYPE.get(Number(item.type));
  const native = text(item.name), chinese = text(item.name_cn);
  const title = locale.startsWith('zh') ? chinese || native : native || chinese;
  if (!type || !title) return null;
  const images = asRecord(item.images);
  const hosts = ['bgm.tv', '.bgm.tv', '.chii.in'];
  const infoEntry = records(item.infobox).find(e => /^(?:作者|导演|监督|开发|原作)$/u.test(text(e.key)));
  const infoVal = typeof infoEntry?.value === 'string' ? text(infoEntry.value, 160) : undefined;
  return {
    namespace: 'bangumi', externalId: s.externalId, title, ...type,
    altTitles: aliases([['zh-CN', chinese], [undefined, native]]),
    creator: infoVal || undefined,
    releaseYear: year(item.date),
    coverUrl: cover(images.large || images.common || images.medium, hosts),
    coverFallbackUrl: cover(images.common || images.medium || images.small, hosts),
    canonicalUrl: s.canonicalUrl,
    isNsfw: item.nsfw === true,
  };
}

async function t1Vndb(s: ExtractSourceMeta, locale: Locale, signal: AbortSignal): Promise<Candidate | null> {
  const data = asRecord(await providerJson('https://api.vndb.org/kana/vn', signal, jsonPost({
    filters: ['id', '=', s.externalId],
    fields: 'id,title,alttitle,titles{lang,title,main},released,image{url,sexual,violence},developers{name}',
  })));
  const item = records(data.results)[0];
  if (!item) return null;
  const original = text(item.title), other = text(item.alttitle);
  const entries = records(item.titles).sort((a, b) => Number(Boolean(b.main)) - Number(Boolean(a.main)))
    .map((t): [Locale | undefined, string] => [localeOf(t.lang), text(t.title)]);
  const altTitles = aliases([...entries, [undefined, original], [undefined, other]]);
  const localized = altTitles?.[locale]?.[0] || (locale === 'zh-TW' ? altTitles?.['zh-CN']?.[0] : '');
  const title = localized || (locale === 'ja' ? other || original : original || other);
  if (!title) return null;
  const image = asRecord(item.image);
  return {
    namespace: 'vndb', externalId: s.externalId, title, altTitles, mediaType: 'game', subtype: 'visual_novel',
    creator: creator(records(item.developers).map(dev => dev.name)),
    releaseYear: year(item.released),
    coverUrl: cover(image.url, ['.vndb.org']),
    canonicalUrl: s.canonicalUrl,
    isNsfw: Number(image.sexual ?? 0) >= 1 || Number(image.violence ?? 0) >= 2,
  };
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function t1Anilist(s: ExtractSourceMeta, locale: Locale, signal: AbortSignal): Promise<Candidate | null> {
  const [kind, numId] = s.externalId.split('/');
  const data = asRecord(await providerJson('https://graphql.anilist.co', signal, {
    ...jsonPost({ query: ANILIST_BY_ID_QUERY, variables: { id: Number(numId), type: kind.toUpperCase() } }),
    headers: { 'content-type': 'application/json', 'user-agent': BROWSER_UA },
  }));
  const item = asRecord(asRecord(data.data).Media);
  if (!item.id) return null;
  const titles = asRecord(item.title);
  const native = text(titles.native), romaji = text(titles.romaji), english = text(titles.english);
  const title = pickLocaleTitle(locale, native, english, native || english || romaji);
  if (!title) return null;
  const img = asRecord(item.coverImage);
  const hosts = ['.anilist.co', 's4.anilist.co'];
  return {
    namespace: 'anilist', externalId: s.externalId, title,
    altTitles: aliases([['ja', native], ['en', english], [undefined, romaji]]),
    mediaType: kind === 'anime' ? 'film' : 'book',
    subtype: kind === 'anime' ? 'anime' : (item.format === 'NOVEL' ? 'light_novel' : 'comic'),
    creator: creator(records(asRecord(item.studios).nodes).map(n => n.name)),
    releaseYear: year(asRecord(item.startDate).year),
    coverUrl: cover(img.large || img.medium, hosts), coverFallbackUrl: cover(img.medium, hosts),
    canonicalUrl: s.canonicalUrl, isNsfw: item.isAdult === true,
  };
}

async function t1Mal(s: ExtractSourceMeta, locale: Locale, signal: AbortSignal): Promise<Candidate | null> {
  const [kind, numId] = s.externalId.split('/');
  const item = asRecord(asRecord(await providerJson(`https://api.jikan.moe/v4/${kind}/${numId}`, signal)).data);
  if (!item.mal_id) return null;
  const defTitle = text(item.title), enTitle = text(item.title_english), jaTitle = text(item.title_japanese);
  const title = pickLocaleTitle(locale, jaTitle, enTitle, defTitle);
  if (!title) return null;
  const jpg = asRecord(asRecord(item.images).jpg);
  const isBook = kind === 'manga';
  return {
    namespace: 'mal', externalId: s.externalId, title,
    altTitles: aliases([[undefined, defTitle], ['en', enTitle], ['ja', jaTitle]]),
    mediaType: isBook ? 'book' : 'film',
    subtype: isBook ? (/novel/i.test(String(item.type ?? '')) ? 'light_novel' : 'comic') : 'anime',
    creator: creator(records(isBook ? item.authors : item.studios).map(x => x.name)),
    releaseYear: year(item.year || asRecord(item.aired).from || asRecord(item.published).from),
    coverUrl: cover(jpg.large_image_url || jpg.image_url, ['cdn.myanimelist.net']),
    coverFallbackUrl: cover(jpg.image_url, ['cdn.myanimelist.net']),
    canonicalUrl: s.canonicalUrl, isNsfw: /rx|r\+|hentai/i.test(String(item.rating ?? '')),
  };
}

async function t1Ranobedb(s: ExtractSourceMeta, locale: Locale, signal: AbortSignal): Promise<Candidate | null> {
  const isBook = s.canonicalUrl.includes('/book/');
  const raw = asRecord(await providerJson(`https://ranobedb.org/api/v0/${isBook ? 'book' : 'series'}/${s.externalId}`, signal));
  const item = asRecord(raw[isBook ? 'book' : 'series']).id ? asRecord(raw[isBook ? 'book' : 'series']) : raw;
  const titleEn = text(item.title), titleJa = text(item.title_orig), romaji = text(item.romaji_orig);
  const title = locale === 'ja' ? (titleJa || titleEn || romaji) : (titleEn || titleJa || romaji);
  if (!title) return null;
  const firstBook = records(item.books)[0];
  const img = asRecord(isBook ? item.image : (asRecord(firstBook?.image).filename ? firstBook.image : asRecord(item.book).image));
  const fn = typeof img.filename === 'string' ? img.filename.replace(/^\/+/, '') : '';
  const staffRows = records(item.staff);
  const authors = staffRows.filter(st => String(st.role_type ?? '').toLowerCase() === 'author');
  const creatorNames = (authors.length ? authors : staffRows).map(st => st.name || st.romaji);
  return {
    namespace: 'ranobedb', externalId: s.externalId, title, altTitles: aliases([['en', titleEn], ['ja', titleJa], [undefined, romaji]]),
    mediaType: 'book', subtype: 'light_novel', creator: creator(creatorNames),
    releaseYear: year(item.c_start_date || item.start_date || item.c_release_date),
    coverUrl: fn ? cover(`https://images.ranobedb.org/${fn}`, ['images.ranobedb.org']) : undefined, canonicalUrl: s.canonicalUrl, isNsfw: Boolean(img.nsfw),
  };
}

async function t1Syosetsu(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const api = s.isAdultNamespace ? 'novel18api' : 'novelapi';
  const raw = await providerJson(searchUrl(`https://api.syosetsu.com/${api}/api/`, { out: 'json', ncode: s.externalId, of: 't-n-w-g-f' }), signal);
  const item = Array.isArray(raw) ? asRecord(raw[1]) : {};
  const title = text(item.title);
  if (!title) return null;
  return {
    namespace: 'syosetsu', externalId: s.externalId, title, altTitles: aliases([['ja', title]]),
    mediaType: 'book', subtype: 'web_novel', creator: text(item.writer, 200) || undefined,
    releaseYear: year(item.general_firstup), canonicalUrl: s.canonicalUrl, isNsfw: Boolean(s.isAdultNamespace),
  };
}

async function t1OpenLibrary(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  let path = `/${s.canonicalUrl.includes('/books/') ? 'books' : 'works'}/${s.externalId}.json`;
  let data = asRecord(await providerJson(`https://openlibrary.org${path}`, signal));
  if (asRecord(data.type).key === '/type/redirect' && typeof data.location === 'string' && /^\/(?:works|books)\/OL\d+[WM]$/.test(data.location)) {
    path = `${data.location}.json`;
    data = asRecord(await providerJson(`https://openlibrary.org${path}`, signal));
  }
  const title = text(data.title);
  if (!title) return null;
  const covers = Array.isArray(data.covers) ? data.covers.filter(c => typeof c === 'number' && c > 0) : [];
  const authorKey = records(data.authors).map(a => text(asRecord(a.author).key || a.key, 100)).find(Boolean);
  let creatorName: string | undefined;
  if (authorKey && /^\/authors\/OL\d+A$/i.test(authorKey)) {
    try {
      const aData = asRecord(await providerJson(`https://openlibrary.org${authorKey}.json`, AbortSignal.timeout(1800)));
      creatorName = text(aData.name, 200) || undefined;
    } catch (error) {
      console.warn('[catalog-edge] OpenLibrary author lookup skipped:', error instanceof Error ? error.message : String(error));
    }
  }
  return {
    namespace: 'openlibrary', externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: 'book', creator: creatorName, releaseYear: year(data.first_publish_date || data.publish_date),
    coverUrl: covers[0] ? `https://covers.openlibrary.org/b/id/${covers[0]}-L.jpg` : undefined, canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1GoogleBooks(s: ExtractSourceMeta, env: Env, signal: AbortSignal): Promise<Candidate | null> {
  const key = env.GOOGLE_BOOKS_API_KEY?.trim();
  const item = asRecord(await providerJson(searchUrl(`https://www.googleapis.com/books/v1/volumes/${s.externalId}`, key ? { key } : {}), signal));
  const info = asRecord(item.volumeInfo);
  const title = text(info.title);
  if (!title) return null;
  const imgs = asRecord(info.imageLinks);
  const hosts = ['books.google.com', '.googleusercontent.com', '.gstatic.com'];
  return {
    namespace: 'googlebooks', externalId: s.externalId, title,
    altTitles: aliases([[localeOf(info.language), title]]), mediaType: 'book',
    creator: creator(Array.isArray(info.authors) ? info.authors.slice(0, 8) : []),
    releaseYear: year(info.publishedDate),
    coverUrl: cover(imgs.thumbnail || imgs.smallThumbnail, hosts),
    canonicalUrl: s.canonicalUrl, isNsfw: info.maturityRating === 'MATURE',
  };
}

async function t1MangaUpdates(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const numericId = /^\d+$/.test(s.externalId) ? s.externalId : String(Number.parseInt(s.externalId.toLowerCase(), 36));
  if (!/^\d+$/.test(numericId)) return null;
  const rec = asRecord(await providerJson(`https://api.mangaupdates.com/v1/series/${numericId}`, signal, {
    headers: { 'user-agent': BROWSER_UA },
  }));
  const title = text(decodeEntities(typeof rec.title === 'string' ? rec.title : ''));
  if (!title) return null;
  return {
    namespace: 'mangaupdates', externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: 'book', subtype: /novel/i.test(String(rec.type ?? '')) ? 'light_novel' : 'comic',
    creator: creator(records(rec.authors).map(a => a.name)),
    releaseYear: year(rec.year),
    coverUrl: cover(asRecord(asRecord(rec.image).url).original, ['.mangaupdates.com']),
    canonicalUrl: s.canonicalUrl,
    isNsfw: records(rec.genres).some(g => /hentai/i.test(String(g.genre ?? ''))),
  };
}

async function t1Apple(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const data = asRecord(await providerJson(searchUrl('https://itunes.apple.com/lookup', { id: s.externalId }), signal));
  const item = records(data.results)[0];
  if (!item) return null;
  const title = text(item.collectionName || item.trackName);
  if (!title) return null;
  const art = cover(item.artworkUrl600 || item.artworkUrl100 || item.artworkUrl60, ['.mzstatic.com']);
  const isPod = s.namespace === 'applepodcasts';
  return {
    namespace: s.namespace, externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: 'audio', subtype: isPod ? 'podcast' : 'album',
    creator: creator([item.artistName]), releaseYear: year(item.releaseDate),
    coverUrl: art?.replace(/\d+x\d+bb\.(jpg|png|webp)(?=$|\?)/i, '600x600bb.jpg'),
    coverFallbackUrl: art, canonicalUrl: s.canonicalUrl,
    isNsfw: item.collectionExplicitness === 'explicit',
  };
}

async function t1MusicBrainz(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const isRel = s.canonicalUrl.includes('/release/');
  const kind = isRel ? 'release' : 'release-group';
  const data = asRecord(await providerJson(searchUrl(`https://musicbrainz.org/ws/2/${kind}/${s.externalId}`, {
    fmt: 'json', inc: 'artist-credits',
  }), signal, { headers: { 'user-agent': 'touched.page/1.0 (+https://touched.page)' } }));
  const title = text(data.title);
  if (!title) return null;
  const credits = records(data['artist-credit']).map(ac => ac.name || asRecord(ac.artist).name);
  return {
    namespace: 'musicbrainz', externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: 'audio', subtype: 'album', creator: creator(credits),
    releaseYear: year(data['first-release-date'] || data.date),
    coverUrl: `https://coverartarchive.org/${kind}/${s.externalId}/front-500`,
    canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1Oembed(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const endpoint = s.namespace === 'spotify'
    ? searchUrl('https://open.spotify.com/oembed', { url: s.canonicalUrl })
    : searchUrl('https://www.youtube.com/oembed', { url: s.canonicalUrl, format: 'json' });
  const data = asRecord(await providerJson(endpoint, signal));
  const title = text(data.title);
  if (!title) return null;
  return {
    namespace: s.namespace, externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: 'audio', subtype: s.subtypeHint,
    creator: text(data.author_name, 200) || undefined,
    coverUrl: normalizeCoverUrl(typeof data.thumbnail_url === 'string' ? data.thumbnail_url : undefined),
    canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1Wikidata(s: ExtractSourceMeta, locale: Locale, signal: AbortSignal): Promise<Candidate | null> {
  const data = asRecord(await providerJson(`https://www.wikidata.org/wiki/Special:EntityData/${s.externalId}.json`, signal));
  const ent = asRecord(asRecord(data.entities)[s.externalId]);
  const labels = asRecord(ent.labels);
  const langKey = locale === 'zh-CN' ? 'zh-hans' : locale === 'zh-TW' ? 'zh-hant' : locale;
  const picked = text(asRecord(labels[langKey] || labels.zh || labels.en || labels.ja).value)
    || text(asRecord(Object.values(labels)[0]).value);
  if (!picked) return null;
  const claims = asRecord(ent.claims);
  const p31 = records(claims.P31).map(c => text(asRecord(asRecord(asRecord(c.mainsnak).datavalue).value).id));
  const mediaMatch = p31.map(q => WIKIDATA_MEDIA[q]).find(Boolean) ?? { mediaType: 'book' as const };
  const p577 = records(claims.P577)[0];
  const dateStr = asRecord(asRecord(asRecord(p577?.mainsnak).datavalue).value).time;
  const p18 = records(claims.P18)[0];
  const imgFile = text(asRecord(asRecord(p18?.mainsnak).datavalue).value, 200);
  return {
    namespace: 'wikidata', externalId: s.externalId, title: picked,
    altTitles: aliases([['zh-CN', text(asRecord(labels.zh).value)], ['en', text(asRecord(labels.en).value)], ['ja', text(asRecord(labels.ja).value)]]),
    ...mediaMatch, releaseYear: year(dateStr),
    coverUrl: imgFile ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(imgFile)}?width=600` : undefined,
    canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1Wikipedia(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const idx = s.externalId.indexOf(':');
  if (idx <= 0) return null;
  const lang = s.externalId.slice(0, idx), slug = s.externalId.slice(idx + 1);
  const data = asRecord(await providerJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${slug}`, signal));
  const title = text(data.title);
  if (!title) return null;
  const desc = `${String(data.description ?? '')} ${String(data.extract ?? '')}`.toLowerCase();
  const mediaType: Candidate['mediaType'] = /video game|电子游戏|コンピュータゲーム/.test(desc) ? 'game'
    : /album|single|song|专辑|音楽|음반/.test(desc) ? 'audio'
      : /film|movie|anime|television|电影|动画|映画|영화/.test(desc) ? 'film' : 'book';
  const thumb = text(asRecord(data.originalimage).source || asRecord(data.thumbnail).source, 2000);
  return {
    namespace: 'wikipedia', externalId: s.externalId, title, altTitles: aliases([[localeOf(lang), title]]),
    mediaType, coverUrl: normalizeCoverUrl(thumb), canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1Bilibili(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const isMd = s.externalId.startsWith('md');
  const url = isMd
    ? searchUrl('https://api.bilibili.com/pgc/review/user', { media_id: s.externalId.slice(2) })
    : searchUrl('https://api.bilibili.com/pgc/view/web/season', s.externalId.startsWith('ep') ? { ep_id: s.externalId.slice(2) } : { season_id: s.externalId.slice(2) });
  const data = asRecord(await providerJson(url, signal, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      referer: 'https://www.bilibili.com/',
    },
  }));
  const m = isMd ? asRecord(asRecord(data.result).media) : asRecord(data.result);
  const title = text(isMd ? m.title : (m.season_title || m.title));
  if (!title) return null;
  return {
    namespace: 'bilibili', externalId: s.externalId, title, altTitles: aliases([['zh-CN', title]]),
    mediaType: 'film', subtype: 'anime',
    ...(isMd ? {} : { releaseYear: year(asRecord(m.publish).pub_date) }),
    coverUrl: cover(m.cover, ['.hdslb.com', '.biliapi.net']), canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1Tmdb(s: ExtractSourceMeta, locale: Locale, env: Env, signal: AbortSignal): Promise<Candidate | null> {
  const token = env.TMDB_API_TOKEN?.trim();
  if (!token) return null;
  const item = asRecord(await providerJson(searchUrl(`https://api.themoviedb.org/3/${s.externalId}`, { language: TMDB_LANG[locale] }), signal, { headers: { authorization: `Bearer ${token}` } }));
  const isMovie = s.externalId.startsWith('movie/');
  const original = text(isMovie ? item.original_title : item.original_name), title = text(isMovie ? item.title : item.name) || original;
  if (!title) return null;
  const poster = id(item.poster_path, /^\/[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/i);
  return {
    namespace: 'tmdb', externalId: s.externalId, title, altTitles: aliases([[locale, title], [undefined, original === title ? '' : original]]),
    mediaType: 'film', subtype: isMovie ? 'movie' : 'tv', releaseYear: year(item.release_date || item.first_air_date),
    coverUrl: poster ? `https://image.tmdb.org/t/p/w500${poster}` : undefined, canonicalUrl: s.canonicalUrl, isNsfw: item.adult === true,
  };
}

async function t1Gog(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const data = asRecord(await providerJson(searchUrl('https://catalog.gog.com/v1/catalog', {
    limit: '4', query: `like:${s.externalId.replace(/[_-]+/g, ' ')}`, productType: 'in:game,pack',
  }), signal));
  const match = records(data.products).find(p => String(p.slug ?? '').toLowerCase() === s.externalId.toLowerCase());
  const title = text(match?.title);
  if (!match || !title) return null;
  return {
    namespace: 'gog', externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: 'game', creator: creator(Array.isArray(match.developers) ? match.developers : []),
    releaseYear: year(match.releaseDate),
    coverUrl: cover(match.coverVertical, ['.gog-statics.com', 'images.gog.com']),
    canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1Dlsite(s: ExtractSourceMeta, rawUrl: string, signal: AbortSignal): Promise<Candidate | null> {
  const site = /\/(maniax|home|pro|books|girls|bl)\//i.exec(rawUrl)?.[1]?.toLowerCase() ?? 'maniax';
  const data = asRecord(await providerJson(searchUrl(`https://www.dlsite.com/${site}/product/info/ajax`, {
    product_id: s.externalId,
  }), signal));
  const item = asRecord(data[s.externalId]);
  const title = text(item.work_name);
  if (!title) return null;
  const mediaType: Candidate['mediaType'] = /SOU|voice|audio/i.test(String(item.work_type ?? '')) ? 'audio' : 'game';
  return {
    namespace: 'dlsite', externalId: s.externalId, title, altTitles: aliases([['ja', title]]),
    mediaType, creator: text(item.maker_name, 200) || undefined,
    releaseYear: year(item.regist_date),
    coverUrl: normalizeCoverUrl(typeof item.work_image === 'string' ? item.work_image : undefined),
    canonicalUrl: s.canonicalUrl, isNsfw: true,
  };
}

async function t1Bgg(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const res = await safeFetchBytes(`https://boardgamegeek.com/xmlapi2/thing?id=${s.externalId}`, { timeoutMs: 4000, signal });
  if (res.status !== 200) return null;
  const xml = decodeHtmlBytes(res.bytes, res.headers.get('content-type') ?? '');
  const title = text(decodeEntities(/<name\b[^>]*type=["']primary["'][^>]*value=["']([^"']+)["']/i.exec(xml)?.[1] ?? ''));
  if (!title) return null;
  const img = /<image>([^<]+)<\/image>/i.exec(xml)?.[1];
  const yr = /<yearpublished\b[^>]*value=["'](\d{4})["']/i.exec(xml)?.[1];
  const designers = [...xml.matchAll(/<link\b[^>]*type=["']boardgamedesigner["'][^>]*value=["']([^"']+)["']/gi)].map(m => decodeEntities(m[1]));
  return {
    namespace: 'bgg', externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: 'game', subtype: 'board_game', creator: creator(designers),
    releaseYear: year(yr), coverUrl: normalizeCoverUrl(img),
    canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

async function t1Imdb(s: ExtractSourceMeta, signal: AbortSignal): Promise<Candidate | null> {
  const data = asRecord(await providerJson(`https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(s.externalId)}.json`, signal));
  const item = records(data.d).find(entry => String(entry.id ?? '').toLowerCase() === s.externalId.toLowerCase());
  const title = text(item?.l);
  if (!item || !title) return null;
  const qid = String(item.qid ?? '');
  return {
    namespace: 'imdb', externalId: s.externalId, title, altTitles: aliases([[undefined, title]]),
    mediaType: qid === 'videoGame' ? 'game' : 'film',
    subtype: qid.startsWith('tv') ? 'tv' : qid === 'videoGame' ? undefined : 'movie',
    creator: text(item.s, 200) || undefined,
    releaseYear: year(item.y),
    coverUrl: cover(asRecord(item.i).imageUrl, ['.media-amazon.com', 'm.media-amazon.com']),
    canonicalUrl: s.canonicalUrl, isNsfw: false,
  };
}

type Tier1Ctx = { s: ExtractSourceMeta; rawUrl: string; locale: Locale; env: Env; signal: AbortSignal };

const TIER1_HANDLERS: Record<string, (c: Tier1Ctx) => Promise<Candidate | null>> = {
  steam: c => t1Steam(c.s, c.locale, c.signal), bangumi: c => t1Bangumi(c.s, c.locale, c.signal),
  vndb: c => t1Vndb(c.s, c.locale, c.signal), anilist: c => t1Anilist(c.s, c.locale, c.signal),
  mal: c => t1Mal(c.s, c.locale, c.signal), ranobedb: c => t1Ranobedb(c.s, c.locale, c.signal),
  syosetsu: c => t1Syosetsu(c.s, c.signal), openlibrary: c => t1OpenLibrary(c.s, c.signal),
  googlebooks: c => t1GoogleBooks(c.s, c.env, c.signal), mangaupdates: c => t1MangaUpdates(c.s, c.signal),
  applemusic: c => t1Apple(c.s, c.signal), applepodcasts: c => t1Apple(c.s, c.signal),
  musicbrainz: c => t1MusicBrainz(c.s, c.signal), spotify: c => t1Oembed(c.s, c.signal),
  youtubemusic: c => t1Oembed(c.s, c.signal), wikidata: c => t1Wikidata(c.s, c.locale, c.signal),
  wikipedia: c => t1Wikipedia(c.s, c.signal), bilibili: c => t1Bilibili(c.s, c.signal),
  tmdb: c => t1Tmdb(c.s, c.locale, c.env, c.signal), gog: c => t1Gog(c.s, c.signal),
  dlsite: c => t1Dlsite(c.s, c.rawUrl, c.signal), bgg: c => t1Bgg(c.s, c.signal),
  imdb: c => t1Imdb(c.s, c.signal),
};

export async function extractTier1(
  s: ExtractSourceMeta, rawUrl: string, locale: Locale, env: Env, signal: AbortSignal,
): Promise<Candidate | null> {
  const fn = TIER1_HANDLERS[s.namespace];
  if (!fn) return null;
  try {
    return await fn({ s, rawUrl, locale, env, signal });
  } catch (error) {
    console.warn(`[catalog-edge] Tier1 ${s.namespace} fallback to HTML:`, error instanceof Error ? error.message : String(error));
    return null;
  }
}
