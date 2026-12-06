import {
  aliases, asRecord, cover, creator, localeOf, providerJson, records,
  RESULTS_PER_PROVIDER, rows, searchUrl, text, year,
  type Candidate, type ExtractSourceMeta, type Locale, type ProviderInput, type RawUpstreamCaptureHandler,
} from './catalog.ts';

const NEODB_EXT_ID_RE =
  /^\/?((?:book|movie|game|album|podcast|tv\/season|tv|performance\/production|performance)\/[A-Za-z0-9_-]{8,64})\/?$/;
const BARE_SEASON_LABEL_RE =
  /^(?:season\s*\d+|s\d{1,2}|第\s*[0-9一二三四五六七八九十百]+\s*季|シーズン\s*\d+|시즌\s*\d+)$/iu;
const PRIMARY_CREDIT_ROLES = new Set(['author', 'director', 'developer', 'artist', 'host', 'creator', 'composer']);
const NEODB_IMAGE_HOSTS = ['neodb.social', '.neodb.social'];

export function parseNeodbExternalId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let path = raw.trim();
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) {
    if (!URL.canParse(path)) return '';
    const parsed = new URL(path);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'neodb.social' && host !== 'www.neodb.social') return '';
    path = parsed.pathname;
  }
  const match = NEODB_EXT_ID_RE.exec(path);
  if (!match) return '';
  const parts = match[1].split('/');
  const uuid = parts.pop()!;
  return `${parts.map(seg => seg.toLowerCase()).join('/')}/${uuid}`;
}

function mapNeodbCategory(
  rawCategory: unknown,
  externalId: string,
  allowPerformance: boolean,
): Pick<Candidate, 'mediaType' | 'subtype'> | null {
  const cat = text(rawCategory).toLowerCase();
  const prefix = externalId.split('/')[0];
  if (cat === 'book' || prefix === 'book') return { mediaType: 'book' };
  if (cat === 'movie' || prefix === 'movie') return { mediaType: 'film', subtype: 'movie' };
  if (cat === 'tv' || prefix === 'tv') return { mediaType: 'film', subtype: 'tv' };
  if (cat === 'game' || prefix === 'game') return { mediaType: 'game' };
  if (cat === 'music' || prefix === 'album') return { mediaType: 'audio', subtype: 'album' };
  if (cat === 'podcast' || prefix === 'podcast') return { mediaType: 'audio', subtype: 'podcast' };
  if (allowPerformance && (cat === 'performance' || prefix === 'performance')) {
    return { mediaType: 'other', subtype: 'performance' };
  }
  return null;
}

function parseVerifiedResourceKey(rawUrl: string): string | null {
  if (!URL.canParse(rawUrl)) return null;
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname;
  if (host === 'douban.com' || host.endsWith('.douban.com')) {
    const m = /^\/(?:(?:book|movie|music)\/)?(?:subject|game)\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `douban:${m[1]}` : null;
  }
  if (host === 'imdb.com' || host === 'm.imdb.com') {
    const m = /^\/title\/(tt\d+)(?:\/|$)/i.exec(path);
    return m ? `imdb:${m[1].toLowerCase()}` : null;
  }
  if (host === 'themoviedb.org') {
    const m = /^\/(movie|tv)\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `tmdb:${m[1].toLowerCase()}/${m[2]}` : null;
  }
  if (host === 'bgm.tv' || host === 'bangumi.tv' || host === 'chii.in') {
    const m = /^\/subject\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `bangumi:${m[1]}` : null;
  }
  if (host === 'goodreads.com') {
    const m = /^\/book\/show\/(\d+)(?:[.\-/]|$)/i.exec(path);
    return m ? `goodreads:${m[1]}` : null;
  }
  if (host === 'store.steampowered.com') {
    const m = /^\/(?:agecheck\/)?app\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `steam:${m[1]}` : null;
  }
  if (host === 'xbox.com') {
    const m = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?games\/store\/(?:[^/]+\/)?([A-Za-z0-9]{12})(?:\/|$)/i.exec(path);
    return m ? `xbox:${m[1].toUpperCase()}` : null;
  }
  if (host === 'musicbrainz.org') {
    const m = /^\/(release-group|release|recording)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i.exec(path);
    if (!m) return null;
    const kind = m[1].toLowerCase(), mbid = m[2].toLowerCase();
    return kind === 'recording' ? `musicbrainz:recording/${mbid}` : `musicbrainz:${mbid}`;
  }
  if (host === 'openlibrary.org') {
    const m = /^\/(?:works|books)\/(OL\d+[WM])(?:\/|$)/i.exec(path);
    return m ? `openlibrary:${m[1].toUpperCase()}` : null;
  }
  if (host === 'vndb.org') {
    const m = /^\/(v\d+)(?:\/|$)/i.exec(path);
    return m ? `vndb:${m[1].toLowerCase()}` : null;
  }
  if (host === 'igdb.com') {
    const m = /^\/games\/([a-z0-9-]+)(?:\/|$)/i.exec(path);
    return m ? `igdb:${m[1].toLowerCase()}` : null;
  }
  if (host === 'discogs.com') {
    const m = /^\/(?:[a-z]{2}\/)?(release|master)\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `discogs:${m[1].toLowerCase()}/${m[2]}` : null;
  }
  if (host === 'podcasts.apple.com') {
    const m = /^\/(?:[a-z]{2}\/)?podcast\/(?:[^/]+\/)?id(\d+)(?:\/|$)/i.exec(path);
    return m ? `applepodcasts:${m[1]}` : null;
  }
  if (host === 'letterboxd.com') {
    const m = /^\/film\/([a-z0-9-]+)(?:\/|$)/i.exec(path);
    return m ? `letterboxd:${m[1].toLowerCase()}` : null;
  }
  if (host === 'myanimelist.net') {
    const m = /^\/(anime|manga)\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `mal:${m[1].toLowerCase()}/${m[2]}` : null;
  }
  if (host === 'anilist.co') {
    const m = /^\/(anime|manga)\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `anilist:${m[1].toLowerCase()}/${m[2]}` : null;
  }
  if (host === 'wikidata.org') {
    const m = /^\/(?:wiki|entity)\/(Q\d+)(?:\/|$)/i.exec(path);
    return m ? `wikidata:${m[1].toUpperCase()}` : null;
  }
  if (host === 'app.thestorygraph.com' || host === 'thestorygraph.com') {
    const m = /^\/books\/([a-z0-9-]+)(?:\/|$)/i.exec(path);
    return m ? `storygraph:${m[1]}` : null;
  }
  if (host === 'boardgamegeek.com') {
    const m = /^\/boardgame\/(\d+)(?:\/|$)/i.exec(path);
    return m ? `bgg:${m[1]}` : null;
  }
  return null;
}

export function parseNeodbExternalResources(raw: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of records(raw)) {
    const rawUrl = typeof entry.url === 'string' ? entry.url.trim() : '';
    if (!rawUrl) continue;
    const key = parseVerifiedResourceKey(rawUrl);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(key);
      if (out.length >= 8) break;
    }
  }
  return out;
}

function extractNeodbCreator(item: Record<string, unknown>): string | undefined {
  const names: unknown[] = [];
  for (const field of ['author', 'director', 'developer', 'artist', 'host', 'hosts', 'orig_creator', 'playwright']) {
    const val = item[field];
    if (Array.isArray(val)) names.push(...val);
    else if (typeof val === 'string' && val.trim()) names.push(val);
    if (names.length >= 3) break;
  }
  if (names.length === 0) {
    for (const credit of records(item.credits)) {
      const role = text(credit.role).toLowerCase();
      if (PRIMARY_CREDIT_ROLES.has(role) && credit.name) names.push(credit.name);
      if (names.length >= 3) break;
    }
  }
  const unique = [...new Set(names.map(v => text(v, 200)).filter(Boolean))];
  return creator(unique);
}

function resolveNeodbCover(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.startsWith('/') ? `https://neodb.social${trimmed}` : trimmed;
  return cover(normalized, NEODB_IMAGE_HOSTS);
}

export function normalizeNeodbItem(
  item: Record<string, unknown>,
  locale: Locale,
  allowPerformance = false,
): Candidate | null {
  const externalId = parseNeodbExternalId(item.url) || parseNeodbExternalId(item.id);
  if (!externalId) return null;
  const mapped = mapNeodbCategory(item.category, externalId, allowPerformance);
  if (!mapped) return null;

  const displayTitle = text(item.display_title);
  const rawTitle = text(item.title);
  const origTitle = text(item.orig_title);
  const locEntries: Array<[Locale | undefined, string]> = [];
  for (const entry of records(item.localized_title)) {
    const label = text(entry.text);
    if (!label || BARE_SEASON_LABEL_RE.test(label)) continue;
    locEntries.push([localeOf(entry.lang), label]);
  }
  const altTitles = aliases([
    ...locEntries,
    [undefined, displayTitle],
    [undefined, rawTitle],
    [undefined, origTitle],
  ]);
  const localized = altTitles?.[locale]?.[0] || (locale === 'zh-TW' ? altTitles?.['zh-CN']?.[0] : '');
  const title = localized || displayTitle || rawTitle || origTitle;
  if (!title) return null;

  const relatedSourceKeys = parseNeodbExternalResources(item.external_resources);
  const coverUrl = resolveNeodbCover(item.cover_image_url);
  const releaseYear = year(item.year ?? item.pub_year ?? item.release_date ?? item.opening_date);

  return {
    namespace: 'neodb',
    externalId,
    title,
    ...(altTitles ? { altTitles } : {}),
    ...mapped,
    creator: extractNeodbCreator(item),
    releaseYear,
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: `https://neodb.social/${externalId}`,
    isNsfw: item.nsfw === true || item.is_nsfw === true,
    ...(relatedSourceKeys.length ? { relatedSourceKeys } : {}),
  };
}

export async function searchNeodb({ query, media, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const categories: Array<string | undefined> =
    media === 'book' ? ['book']
      : media === 'game' ? ['game']
        : media === 'film' ? ['movie', 'tv']
          : media === 'audio' ? ['music', 'podcast']
            : [undefined];

  const fetchCategory = async (category?: string): Promise<Candidate[]> => {
    const params: Record<string, string> = { query, page: '1', ...(category ? { category } : {}) };
    const data = asRecord(await providerJson(searchUrl('https://neodb.social/api/catalog/search', params), signal));
    const list = data.data === undefined ? [] : rows(data.data);
    const out: Candidate[] = [];
    for (const item of list) {
      const normalized = normalizeNeodbItem(item, locale, false);
      if (!normalized) continue;
      if (media !== 'all' && normalized.mediaType !== media) continue;
      out.push(normalized);
      if (out.length >= RESULTS_PER_PROVIDER) break;
    }
    return out;
  };

  if (categories.length === 1) return fetchCategory(categories[0]);

  const settled = await Promise.allSettled(categories.map(fetchCategory));
  const lists = settled.filter((r): r is PromiseFulfilledResult<Candidate[]> => r.status === 'fulfilled').map(r => r.value);
  if (lists.length === 0) {
    const firstErr = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    throw firstErr?.reason ?? new Error('neodb_search_failed');
  }
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const maxLen = lists.reduce((m, l) => Math.max(m, l.length), 0);
  for (let i = 0; i < maxLen && out.length < RESULTS_PER_PROVIDER; i += 1) {
    for (const list of lists) {
      const cand = list[i];
      if (!cand || seen.has(cand.externalId)) continue;
      seen.add(cand.externalId);
      out.push(cand);
      if (out.length >= RESULTS_PER_PROVIDER) break;
    }
  }
  return out;
}

export async function extractNeodbTier1(
  s: ExtractSourceMeta,
  locale: Locale,
  signal: AbortSignal,
  onRaw?: RawUpstreamCaptureHandler,
): Promise<Candidate | null> {
  const item = asRecord(await providerJson(`https://neodb.social/api/${s.externalId}`, signal, undefined, onRaw));
  if (!item.uuid && !item.id && !item.title) return null;
  const normalized = normalizeNeodbItem(
    { ...item, url: item.url || `/${s.externalId}`, id: item.id || s.canonicalUrl },
    locale,
    true,
  );
  if (!normalized) return null;
  return { ...normalized, externalId: s.externalId, canonicalUrl: s.canonicalUrl };
}
