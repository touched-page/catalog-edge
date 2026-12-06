import { sanitizeCreatorText } from './shared/creator-sanitize.ts';
import {
  aliases, asRecord, cover, creator, id, jsonPost, localeOf, providerJson, records,
  RESULTS_PER_PROVIDER, rows, searchUrl, text, year,
  type Candidate, type KeylessProvider, type KeylessProviderEntry, type ProviderInput,
} from './catalog.ts';
import { decodeEntities } from './html-utils.ts';
import {
  interleaveUniqueCandidates, isRateLimitError, mapMusicBrainzRecording, mapMusicBrainzReleaseGroup, sleepAbortable,
} from './musicbrainz-helpers.ts';
import { CJK_BOOK_PROVIDERS } from './providers-books-cjk.ts';
import { searchDouban } from './providers-douban.ts';
import { searchErogamescape } from './providers-erogamescape.ts';

export type { KeylessProviderEntry };

const CJK_SCRIPT_RE = /[\u3040-\u30ff\uff66-\uff9f\p{Script=Han}\p{Script=Hangul}]/u;
const GOG_STOPWORDS = new Set(['the', 'of', 'and', 'in', 'to', 'for', 'on', 'at', 'by', 'a', 'an']);

const resultCap = String(RESULTS_PER_PROVIDER);
const IMDB_QIDS = new Set(['movie', 'tvSeries', 'tvMiniSeries', 'tvMovie', 'tvSpecial', 'short']);

const ANILIST_SEARCH_QUERY = `
query ($q: String, $type: MediaType) {
  Page(perPage: ${RESULTS_PER_PROVIDER}) {
    media(search: $q, type: $type, sort: SEARCH_MATCH) {
      id type format isAdult
      title { native romaji english }
      startDate { year }
      coverImage { large medium }
      studios(isMain: true) { nodes { name } }
    }
  }
}`.trim();

async function ranobedb({ query, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson(searchUrl('https://ranobedb.org/api/v0/series', {
    q: query, limit: resultCap,
  }), signal));
  return rows(data.series).flatMap(item => {
    const externalId = id(item.id);
    const titleEn = text(item.title), titleJa = text(item.title_orig), romaji = text(item.romaji_orig);
    const title = locale === 'ja' ? (titleJa || titleEn || romaji) : (titleEn || titleJa || romaji);
    if (!externalId || !title) return [];
    const image = asRecord(asRecord(item.book).image);
    const filename = typeof image.filename === 'string' ? image.filename.replace(/^\/+/, '') : '';
    const coverUrl = filename ? cover(`https://images.ranobedb.org/${filename}`, ['images.ranobedb.org']) : undefined;
    return [{
      namespace: 'ranobedb', externalId, title,
      altTitles: aliases([['en', titleEn], ['ja', titleJa], [undefined, romaji]]),
      mediaType: 'book', subtype: 'light_novel',
      releaseYear: year(item.c_start_date || item.start_date),
      coverUrl, canonicalUrl: `https://ranobedb.org/series/${externalId}`,
      isNsfw: Boolean(image.nsfw),
    }];
  });
}

async function syosetsu({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const raw = await providerJson(searchUrl('https://api.syosetsu.com/novelapi/api/', {
    out: 'json', lim: resultCap, word: query, of: 't-n-w-g-f',
  }), signal);
  const items = rows(raw).slice(1);
  return items.flatMap(item => {
    const externalId = id(item.ncode, /^[a-z0-9]+$/i).toLowerCase();
    const title = text(item.title);
    if (!externalId || !title) return [];
    return [{
      namespace: 'syosetsu', externalId, title, altTitles: aliases([['ja', title]]),
      mediaType: 'book', subtype: 'web_novel',
      creator: sanitizeCreatorText(item.writer, 200),
      releaseYear: year(item.general_firstup),
      canonicalUrl: `https://ncode.syosetsu.com/${externalId}/`,
      isNsfw: false,
    }];
  });
}

async function openlibrary({ query, signal }: ProviderInput): Promise<Candidate[]> {
  if (Array.from(query.trim()).length < 3) return [];
  const data = asRecord(await providerJson(searchUrl('https://openlibrary.org/search.json', {
    q: query, limit: resultCap, fields: 'key,title,author_name,first_publish_year,cover_i,language',
  }), signal));
  return rows(data.docs).flatMap(item => {
    const rawKey = typeof item.key === 'string' ? item.key.replace(/^\/works\//, '') : '';
    const externalId = id(rawKey, /^[a-z0-9_-]+$/i);
    const title = text(item.title);
    if (!externalId || !title) return [];
    const coverId = id(item.cover_i);
    const langs = Array.isArray(item.language) ? item.language : [];
    const langLocale = langs.length === 1 ? localeOf(langs[0]) : undefined;
    return [{
      namespace: 'openlibrary', externalId, title, altTitles: aliases([[langLocale, title]]),
      mediaType: 'book',
      creator: creator(Array.isArray(item.author_name) ? item.author_name : []),
      releaseYear: year(item.first_publish_year),
      coverUrl: coverId ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg` : undefined,
      coverFallbackUrl: coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : undefined,
      canonicalUrl: `https://openlibrary.org/works/${externalId}`,
      isNsfw: false,
    }];
  });
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function mangaupdates({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson('https://api.mangaupdates.com/v1/series/search', signal, {
    ...jsonPost({ search: query, perpage: RESULTS_PER_PROVIDER }),
    headers: { 'content-type': 'application/json', 'user-agent': BROWSER_UA },
  }));
  return rows(data.results).flatMap(entry => {
    const rec = asRecord(entry.record);
    const slugMatch = typeof rec.url === 'string' ? /\/series\/([a-z0-9]+)(?:\/|$)/i.exec(rec.url) : null;
    const externalId = id(slugMatch?.[1] ?? rec.series_id, /^[a-z0-9]+$/i);
    const title = text(decodeEntities(typeof rec.title === 'string' ? rec.title : ''));
    if (!externalId || !title) return [];
    const imageUrl = asRecord(asRecord(rec.image).url).original;
    return [{
      namespace: 'mangaupdates', externalId, title, altTitles: aliases([[undefined, title]]),
      mediaType: 'book', subtype: /novel/i.test(String(rec.type ?? '')) ? 'light_novel' : 'comic',
      releaseYear: year(rec.year),
      coverUrl: cover(imageUrl, ['.mangaupdates.com']),
      canonicalUrl: `https://www.mangaupdates.com/series/${externalId}`,
      isNsfw: false,
    }];
  });
}

async function anilist({ query, media, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const typeVar = media === 'film' ? 'ANIME' : media === 'book' ? 'MANGA' : undefined;
  const data = asRecord(await providerJson('https://graphql.anilist.co', signal, {
    ...jsonPost({
      query: ANILIST_SEARCH_QUERY,
      variables: { q: query, ...(typeVar ? { type: typeVar } : {}) },
    }),
    headers: { 'content-type': 'application/json', 'user-agent': BROWSER_UA },
  }));
  const mediaRows = rows(asRecord(asRecord(data.data).Page).media);
  return mediaRows.flatMap(item => {
    const kind = item.type === 'ANIME' ? 'anime' : item.type === 'MANGA' ? 'manga' : '';
    const rawId = id(item.id);
    if (!kind || !rawId) return [];
    const mediaType: Candidate['mediaType'] = kind === 'anime' ? 'film' : 'book';
    if (media !== 'all' && media !== mediaType) return [];
    const titles = asRecord(item.title);
    const native = text(titles.native), romaji = text(titles.romaji), english = text(titles.english);
    const title = locale === 'ja' ? (native || romaji || english)
      : locale === 'en' ? (english || romaji || native)
        : (native || english || romaji);
    if (!title) return [];
    const coverImg = asRecord(item.coverImage);
    const hosts = ['.anilist.co', 's4.anilist.co'];
    const externalId = `${kind}/${rawId}`;
    return [{
      namespace: 'anilist', externalId, title,
      altTitles: aliases([['ja', native], ['en', english], [undefined, romaji]]),
      mediaType,
      subtype: kind === 'anime' ? 'anime' : (item.format === 'NOVEL' ? 'light_novel' : 'comic'),
      creator: creator(records(asRecord(item.studios).nodes).map(node => node.name)),
      releaseYear: year(asRecord(item.startDate).year),
      coverUrl: cover(coverImg.large || coverImg.medium, hosts),
      coverFallbackUrl: cover(coverImg.medium, hosts),
      canonicalUrl: `https://anilist.co/${externalId}`,
      isNsfw: item.isAdult === true,
    }];
  });
}

async function imdb({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const slug = encodeURIComponent(query.slice(0, 60));
  const data = asRecord(await providerJson(`https://v3.sg.media-imdb.com/suggestion/x/${slug}.json`, signal));
  const items = data.d === undefined ? [] : rows(data.d);
  return items.flatMap(item => {
    const externalId = id(item.id, /^tt\d+$/);
    const qid = typeof item.qid === 'string' ? item.qid : '';
    const title = text(item.l);
    if (!externalId || !IMDB_QIDS.has(qid) || !title) return [];
    return [{
      namespace: 'imdb', externalId, title, altTitles: aliases([[undefined, title]]),
      mediaType: 'film', subtype: qid.startsWith('tv') ? 'tv' : 'movie',
      creator: sanitizeCreatorText(item.s, 200),
      releaseYear: year(item.y),
      coverUrl: cover(asRecord(item.i).imageUrl, ['.media-amazon.com', 'm.media-amazon.com']),
      canonicalUrl: `https://www.imdb.com/title/${externalId}/`,
      isNsfw: false,
    }];
  });
}

async function mal({ query, media, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const isBook = media === 'book';
  const kind = isBook ? 'manga' : 'anime';
  const data = asRecord(await providerJson(searchUrl(`https://api.jikan.moe/v4/${kind}`, {
    q: query, limit: resultCap, sfw: 'false',
  }), signal));
  return rows(data.data).flatMap(item => {
    const rawId = id(item.mal_id);
    if (!rawId) return [];
    const defTitle = text(item.title), enTitle = text(item.title_english), jaTitle = text(item.title_japanese);
    const title = locale === 'ja' ? (jaTitle || defTitle || enTitle)
      : locale === 'en' ? (enTitle || defTitle || jaTitle)
        : (defTitle || enTitle || jaTitle);
    if (!title) return [];
    const jpg = asRecord(asRecord(item.images).jpg);
    const hosts = ['cdn.myanimelist.net'];
    const airedFrom = asRecord(asRecord(item.aired).prop).from;
    const externalId = `${kind}/${rawId}`;
    return [{
      namespace: 'mal', externalId, title,
      altTitles: aliases([[undefined, defTitle], ['en', enTitle], ['ja', jaTitle]]),
      mediaType: isBook ? 'book' : 'film',
      subtype: isBook ? (/novel/i.test(String(item.type ?? '')) ? 'light_novel' : 'comic') : 'anime',
      creator: creator(records(isBook ? item.authors : item.studios).map(entry => entry.name)),
      releaseYear: year(item.year || asRecord(airedFrom).year || asRecord(item.aired).from || asRecord(item.published).from),
      coverUrl: cover(jpg.large_image_url || jpg.image_url, hosts),
      coverFallbackUrl: cover(jpg.image_url, hosts),
      canonicalUrl: `https://myanimelist.net/${externalId}`,
      isNsfw: /rx|r\+|hentai/i.test(String(item.rating ?? '')),
    }];
  });
}

async function gog({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const latinTokens = query.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
  if (CJK_SCRIPT_RE.test(query) && latinTokens.length === 0) return [];
  const filteredTokens = latinTokens.filter(tok => !GOG_STOPWORDS.has(tok));
  const tokens = filteredTokens.length > 0 ? filteredTokens : latinTokens;
  const normPhrase = query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const minMatches = Math.max(1, Math.ceil(tokens.length * 0.6));

  const data = asRecord(await providerJson(searchUrl('https://catalog.gog.com/v1/catalog', {
    limit: resultCap, query: `like:${query}`, productType: 'in:game,pack',
  }), signal));
  const items = data.products === undefined ? [] : rows(data.products);
  return items.flatMap(item => {
    const externalId = id(item.slug, /^[a-z0-9_-]+$/i);
    const title = text(item.title);
    if (!externalId || !title) return [];
    const haystack = `${title} ${externalId.replace(/[_-]+/g, ' ')}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const matchesPhrase = Boolean(normPhrase && haystack.includes(normPhrase));
    const matchedTokens = tokens.filter(tok => haystack.includes(tok)).length;
    if (!matchesPhrase && (tokens.length === 0 || matchedTokens < minMatches)) return [];
    return [{
      namespace: 'gog', externalId, title, altTitles: aliases([[undefined, title]]),
      mediaType: 'game',
      creator: creator(Array.isArray(item.developers) ? item.developers : []),
      releaseYear: year(item.releaseDate),
      coverUrl: cover(item.coverVertical, ['.gog-statics.com', 'images.gog.com']),
      canonicalUrl: `https://www.gog.com/en/game/${externalId}`,
      isNsfw: false,
    }];
  });
}

async function applepodcasts({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson(searchUrl('https://itunes.apple.com/search', {
    term: query, media: 'podcast', entity: 'podcast', limit: resultCap,
  }), signal));
  return rows(data.results).flatMap(item => {
    const externalId = id(item.collectionId);
    const title = text(item.collectionName);
    if (!externalId || !title) return [];
    return [{
      namespace: 'applepodcasts', externalId, title, altTitles: aliases([[undefined, title]]),
      mediaType: 'audio', subtype: 'podcast',
      creator: creator([item.artistName]),
      releaseYear: year(item.releaseDate),
      coverUrl: cover(item.artworkUrl600 || item.artworkUrl100, ['.mzstatic.com']),
      coverFallbackUrl: cover(item.artworkUrl100, ['.mzstatic.com']),
      canonicalUrl: `https://podcasts.apple.com/podcast/id${externalId}`,
      isNsfw: item.collectionExplicitness === 'explicit',
    }];
  });
}

async function musicbrainz({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const mbInit = { headers: { 'user-agent': 'touched.page/1.0 (+https://touched.page)' } };
  const fetchRecordings = async (): Promise<Candidate[]> => {
    const data = asRecord(await providerJson(searchUrl('https://musicbrainz.org/ws/2/recording', {
      query, limit: resultCap, fmt: 'json',
    }), signal, mbInit));
    const list = data.recordings === undefined ? [] : rows(data.recordings);
    return list.flatMap(rec => {
      const mapped = mapMusicBrainzRecording(rec);
      return mapped ? [mapped] : [];
    });
  };
  const fetchReleaseGroups = async (): Promise<Candidate[]> => {
    const data = asRecord(await providerJson(searchUrl('https://musicbrainz.org/ws/2/release-group', {
      query, limit: resultCap, fmt: 'json',
    }), signal, mbInit));
    const list = data['release-groups'] === undefined ? [] : rows(data['release-groups']);
    return list.flatMap(rg => {
      const mapped = mapMusicBrainzReleaseGroup(rg);
      return mapped ? [mapped] : [];
    });
  };

  // MusicBrainz enforces a strict 1 req/sec rate limit per source IP/UA; space recording and
  // release-group queries politely and tolerate single-endpoint 503 responses without degrading.
  let recordings: Candidate[] = [];
  let releaseGroups: Candidate[] = [];
  let recErr: unknown;
  let rgErr: unknown;

  try {
    recordings = await fetchRecordings();
  } catch (error) {
    if (isRateLimitError(error) && !signal.aborted) {
      await sleepAbortable(1100, signal);
      try {
        recordings = await fetchRecordings();
      } catch (retryErr) {
        recErr = retryErr;
      }
    } else {
      recErr = error;
    }
  }

  if (!signal.aborted) {
    await sleepAbortable(1100, signal);
    try {
      releaseGroups = await fetchReleaseGroups();
    } catch (error) {
      if (isRateLimitError(error) && recordings.length === 0 && !signal.aborted) {
        await sleepAbortable(1100, signal);
        try {
          releaseGroups = await fetchReleaseGroups();
        } catch (retryErr) {
          rgErr = retryErr;
        }
      } else {
        rgErr = error;
      }
    }
  } else {
    rgErr = signal.reason ?? new Error('Aborted');
  }

  if (recErr !== undefined && rgErr !== undefined) throw recErr;
  return interleaveUniqueCandidates(recordings, releaseGroups);
}

export const KEYLESS_PROVIDER_REGISTRY: Record<KeylessProvider, KeylessProviderEntry> = {
  ranobedb: { media: 'book', search: ranobedb },
  syosetsu: { media: 'book', search: syosetsu },
  openlibrary: { media: 'book', search: openlibrary },
  mangaupdates: { media: 'book', search: mangaupdates },
  anilist: { mediaTypes: ['film', 'book'], search: anilist },
  imdb: { media: 'film', search: imdb },
  mal: { mediaTypes: ['film', 'book'], search: mal },
  gog: { media: 'game', search: gog },
  applepodcasts: { media: 'audio', search: applepodcasts },
  musicbrainz: { media: 'audio', search: musicbrainz },
  erogamescape: { media: 'game', search: searchErogamescape },
  douban: { mediaTypes: ['book', 'film', 'audio'], search: searchDouban },
  ...CJK_BOOK_PROVIDERS,
};
