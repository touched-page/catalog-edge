import {
  aliases, asRecord, cover, creator, distinctAlbumTitle, id, jsonPost, localeOf, providerJson, records,
  RESULTS_PER_PROVIDER, rows, searchUrl, stripOuterBookQuotes, text, year,
  type Candidate, type FALLBACK_PROVIDERS, type Locale, type ProviderInput,
} from './catalog.ts';
import { searchNeodb } from './providers-neodb.ts';
import { searchXbox } from './providers-xbox.ts';

type LegacyProvider = (typeof FALLBACK_PROVIDERS)[number] | 'steam' | 'tmdb' | 'igdb';

const steamLocale: Record<Locale, string> = {
  'zh-CN': 'schinese', 'zh-TW': 'tchinese', ja: 'japanese', ko: 'koreana', en: 'english',
};
const tmdbLocale: Record<Locale, string> = {
  'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', ja: 'ja-JP', ko: 'ko-KR', en: 'en-US',
};
const resultCap = String(RESULTS_PER_PROVIDER);

async function steam({ query, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson(searchUrl('https://store.steampowered.com/api/storesearch/', {
    term: query, l: steamLocale[locale], cc: 'us',
  }), signal));
  // Steam's empty response may only include total: 0.
  const items = data.total === 0 && data.items === undefined ? [] : rows(data.items);
  return items.flatMap(item => {
    const externalId = id(item.id), title = stripOuterBookQuotes(text(item.name));
    if (!externalId || !title) return [];
    return [{
      namespace: 'steam', externalId, title, altTitles: aliases([[locale, title]]), mediaType: 'game',
      coverUrl: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${externalId}/library_600x900.jpg`,
      coverFallbackUrl: cover(item.tiny_image, ['.steamstatic.com', 'steamcdn-a.akamaihd.net']),
      canonicalUrl: `https://store.steampowered.com/app/${externalId}/`, isNsfw: false,
    }];
  });
}

async function tmdb({ query, locale, env, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson(searchUrl('https://api.themoviedb.org/3/search/multi', {
    query, language: tmdbLocale[locale], include_adult: 'false',
  }), signal, { headers: { authorization: `Bearer ${env.TMDB_API_TOKEN!.trim()}` } }));
  return rows(data.results).flatMap(item => {
    const kind = item.media_type;
    if (kind !== 'movie' && kind !== 'tv') return [];
    const rawId = id(item.id);
    const original = text(kind === 'movie' ? item.original_title : item.original_name);
    const title = text(kind === 'movie' ? item.title : item.name) || original;
    if (!rawId || !title) return [];
    const poster = id(item.poster_path, /^\/[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/i);
    return [{
      namespace: 'tmdb', externalId: `${kind}/${rawId}`, title,
      altTitles: aliases([[locale, title], [undefined, original === title ? '' : original]]),
      mediaType: 'film', subtype: kind, releaseYear: year(item.release_date || item.first_air_date),
      coverUrl: poster ? `https://image.tmdb.org/t/p/w500${poster}` : undefined,
      coverFallbackUrl: poster ? `https://image.tmdb.org/t/p/w342${poster}` : undefined,
      canonicalUrl: `https://www.themoviedb.org/${kind}/${rawId}`, isNsfw: item.adult === true,
    }];
  });
}

// Cache resolved credentials (not fetch promises, which are scoped to one Worker request).
let twitchToken: { clientId: string; clientSecret: string; token: string; expiresAt: number } | undefined;

async function igdb({ query, env, signal }: ProviderInput): Promise<Candidate[]> {
  const clientId = env.IGDB_CLIENT_ID!.trim(), clientSecret = env.IGDB_CLIENT_SECRET!.trim();
  const cached = twitchToken;
  let token = cached?.clientId === clientId && cached.clientSecret === clientSecret && cached.expiresAt > Date.now()
    ? cached.token : '';
  if (!token) {
    const data = asRecord(await providerJson('https://id.twitch.tv/oauth2/token', signal, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }),
    }));
    token = typeof data.access_token === 'string' ? data.access_token.trim() : '';
    if (!token) throw new Error('invalid_twitch_token');
    const ttl = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) ? data.expires_in : 0;
    twitchToken = { clientId, clientSecret, token, expiresAt: Date.now() + Math.max(0, ttl - 60) * 1000 };
  }
  const safeQuery = query.replace(/["\\\u0000-\u001f\u007f]/gu, ' ').trim();
  if (!safeQuery) return [];
  let data: unknown;
  try {
    data = await providerJson('https://api.igdb.com/v4/games', signal, {
      method: 'POST',
      headers: { 'client-id': clientId, authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      body: `search "${safeQuery}"; fields id,name,slug,first_release_date,cover.image_id,involved_companies.developer,involved_companies.company.name,themes,alternative_names.name; limit ${resultCap};`,
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'upstream_http_401' && twitchToken?.token === token) twitchToken = undefined;
    throw error;
  }
  return rows(data).flatMap(item => {
    const externalId = id(item.slug, /^[a-z0-9-]+$/) || id(item.id), title = text(item.name);
    if (!externalId || !title) return [];
    const imageId = id(asRecord(item.cover).image_id, /^[a-z0-9_-]+$/i);
    const companies = records(item.involved_companies);
    const developers = companies.filter(company => company.developer === true);
    const names = (developers.length ? developers : companies).map(entry => asRecord(entry.company).name);
    const time = typeof item.first_release_date === 'number' ? item.first_release_date : NaN;
    return [{
      namespace: 'igdb', externalId, title,
      altTitles: aliases([[undefined, title], ...records(item.alternative_names).map(
        (alt): [undefined, string] => [undefined, text(alt.name)],
      )]),
      mediaType: 'game', creator: creator(names),
      releaseYear: year(new Date(time * 1000).getUTCFullYear()),
      coverUrl: imageId ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${imageId}.jpg` : undefined,
      canonicalUrl: `https://www.igdb.com/games/${externalId}`,
      isNsfw: Array.isArray(item.themes) && item.themes.includes(42),
    }];
  });
}

const bangumiType = new Map<number, Pick<Candidate, 'mediaType' | 'subtype'>>([
  [1, { mediaType: 'book' }], [2, { mediaType: 'film', subtype: 'anime' }], [3, { mediaType: 'audio' }],
  [4, { mediaType: 'game' }], [6, { mediaType: 'film', subtype: 'movie' }],
]);

async function bangumi({ query, media, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const types = [...bangumiType].filter(([, m]) => m.mediaType === media).map(([type]) => type);
  const data = asRecord(await providerJson(searchUrl('https://api.bgm.tv/v0/search/subjects', { limit: resultCap }), signal, jsonPost({
    keyword: query, sort: 'match', ...(types.length ? { filter: { type: types } } : {}),
  })));
  return rows(data.data).flatMap(item => {
    const externalId = id(item.id), type = bangumiType.get(Number(item.type));
    const native = text(item.name), chinese = text(item.name_cn);
    const title = locale.startsWith('zh') ? chinese || native : native || chinese;
    if (!externalId || !type || !title || (media !== 'all' && media !== type.mediaType)) return [];
    const images = asRecord(item.images);
    const hosts = ['bgm.tv', '.bgm.tv', '.chii.in'];
    return [{
      namespace: 'bangumi', externalId, title, ...type, altTitles: aliases([['zh-CN', chinese], [undefined, native]]),
      releaseYear: year(item.date), canonicalUrl: `https://bgm.tv/subject/${externalId}`, isNsfw: item.nsfw === true,
      coverUrl: cover(images.large || images.common || images.medium || item.image, hosts),
      coverFallbackUrl: cover(images.common || images.medium || images.small, hosts),
    }];
  });
}

async function vndb({ query, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson('https://api.vndb.org/kana/vn', signal, jsonPost({
    filters: ['search', '=', query], results: RESULTS_PER_PROVIDER,
    fields: 'id,title,alttitle,titles{lang,title,main},released,image{url,sexual,violence},developers{name}',
  })));
  return rows(data.results).flatMap(item => {
    const externalId = id(item.id, /^v\d+$/), original = text(item.title), other = text(item.alttitle);
    const entries = records(item.titles).sort((a, b) => Number(Boolean(b.main)) - Number(Boolean(a.main)))
      .map((t): [Locale | undefined, string] => [localeOf(t.lang), text(t.title)]);
    const altTitles = aliases([...entries, [undefined, original], [undefined, other]]);
    const localized = altTitles?.[locale]?.[0] || (locale === 'zh-TW' ? altTitles?.['zh-CN']?.[0] : '');
    const title = localized || (locale === 'ja' ? other || original : original || other);
    if (!externalId || !title) return [];
    const image = asRecord(item.image);
    return [{
      namespace: 'vndb', externalId, title, altTitles, mediaType: 'game', subtype: 'visual_novel',
      creator: creator(records(item.developers).map(dev => dev.name)), releaseYear: year(item.released),
      coverUrl: cover(image.url, ['.vndb.org']), canonicalUrl: `https://vndb.org/${externalId}`,
      isNsfw: Number(image.sexual ?? 0) >= 1 || Number(image.violence ?? 0) >= 2,
    }];
  });
}

async function itunes({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const fetchEntity = async (entity: 'song' | 'album') => {
    const data = asRecord(await providerJson(searchUrl('https://itunes.apple.com/search', {
      term: query, media: 'music', entity, limit: resultCap,
    }), signal));
    return rows(data.results);
  };
  const [songRes, albumRes] = await Promise.allSettled([fetchEntity('song'), fetchEntity('album')]);
  if (songRes.status === 'rejected' && albumRes.status === 'rejected') throw songRes.reason;
  const songs: Candidate[] = (songRes.status === 'fulfilled' ? songRes.value : []).flatMap(item => {
    if (item.wrapperType && item.wrapperType !== 'track') return [];
    if (item.kind && item.kind !== 'song') return [];
    const trackId = id(item.trackId), title = text(item.trackName);
    if (!trackId || !title) return [];
    const art = cover(item.artworkUrl100 || item.artworkUrl60, ['.mzstatic.com']);
    const albumTitle = distinctAlbumTitle(title, item.collectionName);
    return [{
      namespace: 'applemusic', externalId: `song/${trackId}`, title, altTitles: aliases([[undefined, title]]),
      mediaType: 'audio', subtype: 'single', creator: creator([item.artistName]),
      ...(albumTitle ? { albumTitle } : {}), releaseYear: year(item.releaseDate),
      coverUrl: art?.replace(/\d+x\d+bb\.(jpg|png|webp)(?=$|\?)/i, '600x600bb.jpg'),
      coverFallbackUrl: art, canonicalUrl: `https://music.apple.com/song/${trackId}`, isNsfw: false,
    }];
  });
  const albums: Candidate[] = (albumRes.status === 'fulfilled' ? albumRes.value : []).flatMap(item => {
    if (item.wrapperType && item.wrapperType !== 'collection') return [];
    const externalId = id(item.collectionId), title = text(item.collectionName);
    if (!externalId || !title) return [];
    const art = cover(item.artworkUrl100 || item.artworkUrl60, ['.mzstatic.com']);
    return [{
      namespace: 'applemusic', externalId, title, altTitles: aliases([[undefined, title]]), mediaType: 'audio',
      subtype: 'album', creator: creator([item.artistName]), releaseYear: year(item.releaseDate),
      coverUrl: art?.replace(/\d+x\d+bb\.(jpg|png|webp)(?=$|\?)/i, '600x600bb.jpg'),
      coverFallbackUrl: art, canonicalUrl: `https://music.apple.com/album/${externalId}`, isNsfw: false,
    }];
  });
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(songs.length, albums.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (songs[i] && !seen.has(songs[i].externalId)) { seen.add(songs[i].externalId); out.push(songs[i]); }
    if (albums[i] && !seen.has(albums[i].externalId)) { seen.add(albums[i].externalId); out.push(albums[i]); }
  }
  return out;
}

async function googlebooks({ query, env, signal }: ProviderInput): Promise<Candidate[]> {
  const key = env.GOOGLE_BOOKS_API_KEY?.trim();
  const data = asRecord(await providerJson(searchUrl('https://www.googleapis.com/books/v1/volumes', {
    q: query, maxResults: resultCap, ...(key ? { key } : {}),
  }), signal));
  const items = data.totalItems === 0 && data.items === undefined ? [] : rows(data.items);
  return items.flatMap(item => {
    const externalId = id(item.id, /^[a-z0-9_-]+$/i), info = asRecord(item.volumeInfo), title = text(info.title);
    if (!externalId || !title) return [];
    const images = asRecord(info.imageLinks), hosts = ['books.google.com', '.googleusercontent.com', '.gstatic.com'];
    return [{
      namespace: 'googlebooks', externalId, title, altTitles: aliases([[localeOf(info.language), title]]), mediaType: 'book',
      creator: creator(Array.isArray(info.authors) ? info.authors.slice(0, 8) : []), releaseYear: year(info.publishedDate),
      coverUrl: cover(images.thumbnail || images.smallThumbnail, hosts),
      coverFallbackUrl: cover(images.smallThumbnail, hosts), canonicalUrl: `https://books.google.com/books?id=${externalId}`,
      isNsfw: info.maturityRating === 'MATURE',
    }];
  });
}

export const PROVIDERS: Record<LegacyProvider, { media?: Candidate['mediaType']; search: (input: ProviderInput) => Promise<Candidate[]> }> = {
  steam: { media: 'game', search: steam }, tmdb: { media: 'film', search: tmdb }, igdb: { media: 'game', search: igdb },
  bangumi: { search: bangumi }, vndb: { media: 'game', search: vndb },
  itunes: { media: 'audio', search: itunes }, googlebooks: { media: 'book', search: googlebooks },
  neodb: { search: searchNeodb }, xbox: { media: 'game', search: searchXbox },
};
