import { sanitizeCreatorText } from './shared/creator-sanitize.ts';
import { verifyCatalogEdgeAuth } from './auth.ts';
import {
  FALLBACK_PROVIDERS, KEYLESS_PROVIDERS, LOCALES, MEDIA, normalizeCandidateTitles, RESULTS_PER_PROVIDER, signCandidates,
  type Candidate, type Env, type KeylessProvider, type Locale, type Media, type Provider, type ProviderInput,
} from './catalog.ts';
import { handleExtractRequest } from './extract.ts';
import { shouldQueryErogamescape } from './providers-erogamescape.ts';
import { KEYLESS_PROVIDER_REGISTRY, type KeylessProviderEntry } from './providers-keyless.ts';
import { PROVIDERS } from './providers.ts';

type SearchRoute = Provider | 'fallback' | 'keyless';
type Route = SearchRoute | 'extract';

const ROUTES: ReadonlyMap<string, Route> = new Map([
  ['/v1/steam/search', 'steam'],
  ['/v1/tmdb/search', 'tmdb'],
  ['/v1/igdb/search', 'igdb'],
  ['/v1/neodb/search', 'neodb'],
  ['/v1/xbox/search', 'xbox'],
  ['/v1/fallback/search', 'fallback'],
  ['/v1/ranobedb/search', 'ranobedb'],
  ['/v1/syosetsu/search', 'syosetsu'],
  ['/v1/openlibrary/search', 'openlibrary'],
  ['/v1/mangaupdates/search', 'mangaupdates'],
  ['/v1/anilist/search', 'anilist'],
  ['/v1/imdb/search', 'imdb'],
  ['/v1/mal/search', 'mal'],
  ['/v1/gog/search', 'gog'],
  ['/v1/applepodcasts/search', 'applepodcasts'],
  ['/v1/musicbrainz/search', 'musicbrainz'],
  ['/v1/weread/search', 'weread'],
  ['/v1/qidian/search', 'qidian'],
  ['/v1/naverseries/search', 'naverseries'],
  ['/v1/novelpia/search', 'novelpia'],
  ['/v1/bookwalker/search', 'bookwalker'],
  ['/v1/erogamescape/search', 'erogamescape'],
  ['/v1/douban/search', 'douban'],
  ['/v1/keyless/search', 'keyless'],
  ['/v1/extract', 'extract'],
]);

const NON_CJK_KEYLESS_PROVIDERS: readonly KeylessProvider[] = [
  'douban', 'ranobedb', 'syosetsu', 'openlibrary', 'mangaupdates', 'anilist',
  'imdb', 'mal', 'gog', 'applepodcasts', 'musicbrainz',
];

function defaultKeylessProviders(query: string): readonly KeylessProvider[] {
  const hasHangul = /\p{Script=Hangul}/u.test(query);
  const hasHan = /\p{Script=Han}/u.test(query);
  const hasKana = /[\u3040-\u30ff\uff66-\uff9f]/u.test(query);
  const extra: KeylessProvider[] = [];
  if (hasHan) extra.push('weread', 'qidian');
  if (hasHangul) extra.push('naverseries', 'novelpia');
  if (hasKana) extra.push('bookwalker');
  if (shouldQueryErogamescape(query)) extra.push('erogamescape');
  return extra.length ? [...NON_CJK_KEYLESS_PROVIDERS, ...extra] : NON_CJK_KEYLESS_PROVIDERS;
}

const CACHE_CONTROL = 'public, max-age=86400';
const DEFAULT_ORIGIN = 'https://touched.page';
const ALLOWED_PREFLIGHT_HEADERS = new Set(['accept', 'content-type', 'authorization', 'x-api-key']);

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

interface Query {
  query: string;
  media: Media;
  locale: Locale;
  limit: number;
  providers: readonly Provider[];
}

type ProviderEntry = KeylessProviderEntry | { media?: Candidate['mediaType']; search: (input: ProviderInput) => Promise<Candidate[]> };

function getProviderEntry(provider: Provider): ProviderEntry {
  if ((KEYLESS_PROVIDERS as readonly string[]).includes(provider)) {
    return KEYLESS_PROVIDER_REGISTRY[provider as KeylessProvider];
  }
  return PROVIDERS[provider as keyof typeof PROVIDERS];
}

function supportsMedia(entry: ProviderEntry, media: Media): boolean {
  if (media === 'all') return true;
  if ('mediaTypes' in entry && entry.mediaTypes) return entry.mediaTypes.includes(media);
  return !entry.media || entry.media === media;
}

function isAllowedOrigin(origin: string | null, env: Env): origin is string {
  if (!origin) return false;
  if (origin === DEFAULT_ORIGIN) return true;
  if (!/^https?:\/\/[^/?#\\\s@]+$/.test(origin) || !URL.canParse(origin) || new URL(origin).origin !== origin) return false;
  return (env.ALLOWED_ORIGINS ?? '').split(',').some(allowed => allowed.trim() === origin);
}

function parseQuery(url: URL, route: SearchRoute): Query | undefined {
  if (url.search.length > 4096) return;
  const params = url.searchParams;
  const isBundled = route === 'fallback' || route === 'keyless';
  const allowed = new Set([
    'q', 'media', 'locale', 'limit',
    ...(route === 'douban' ? ['type', 'category'] : []),
    ...(route === 'keyless' ? ['category'] : []),
    ...(isBundled ? ['providers', 'provider'] : []),
  ]);
  const encountered = new Set<string>();
  for (const key of params.keys()) {
    if (!allowed.has(key) || encountered.has(key)) return;
    encountered.add(key);
  }
  const mediaParamKeys = ['media', 'type', 'category'].filter(k => params.has(k));
  if (mediaParamKeys.length > 1) return;
  const query = (params.get('q') ?? '').trim().replace(/\s+/gu, ' ');
  if (!query || Array.from(query).length > 120 || /[\u0000-\u001f\u007f]/u.test(query)) return;
  const rawMedia = (mediaParamKeys.length ? params.get(mediaParamKeys[0]) : null) ?? 'all';
  const media = (rawMedia === 'movie' || rawMedia === 'screen' ? 'film' : rawMedia === 'music' ? 'audio' : rawMedia) as Media;
  const locale = (params.get('locale') ?? 'zh-CN') as Locale;
  if (!MEDIA.includes(media) || !LOCALES.includes(locale)) return;
  const rawLimit = params.get('limit');
  const limit = rawLimit === null ? 16 : Number(rawLimit);
  if (rawLimit !== null && (!/^\d{1,2}$/.test(rawLimit) || limit < 1 || limit > 24)) return;
  if (!isBundled) return { query, media, locale, limit, providers: [route] };

  const pool = route === 'fallback' ? FALLBACK_PROVIDERS : KEYLESS_PROVIDERS;
  const rawProviders = params.get('providers');
  const rawProvider = params.get('provider');
  if (rawProviders !== null && rawProvider !== null) return;
  const selection = rawProviders ?? rawProvider;
  if (selection === null) {
    return {
      query, media, locale, limit,
      providers: route === 'fallback' ? FALLBACK_PROVIDERS : defaultKeylessProviders(query),
    };
  }
  const providers = selection.split(',').map(value => value.trim());
  if (providers.some(value => !(pool as readonly string[]).includes(value))) return;
  return { query, media, locale, limit, providers: [...new Set(providers)] as Provider[] };
}

function providerEnabled(provider: Provider, env: Env): boolean {
  if (provider === 'tmdb') return Boolean(env.TMDB_API_TOKEN?.trim());
  if (provider === 'igdb') return Boolean(env.IGDB_CLIENT_ID?.trim() && env.IGDB_CLIENT_SECRET?.trim());
  return true;
}

function sanitizeCandidate(candidate: Candidate): Candidate {
  const normalized = normalizeCandidateTitles(candidate);
  if (normalized.creator === undefined) return normalized;
  const cleanCreator = sanitizeCreatorText(normalized.creator, 200);
  if (cleanCreator) return cleanCreator === normalized.creator ? normalized : { ...normalized, creator: cleanCreator };
  const { creator: _dropped, ...rest } = normalized;
  return rest;
}

async function fetchCandidates(origin: string, provider: Provider, query: Query, env: Env, ctx: ExecutionContext) {
  // Dedicated versioned key uses only normalized public fields; never clone incoming headers.
  const key = new URL('/__catalog-cache/v6/' + provider, origin);
  key.search = new URLSearchParams({ q: query.query, locale: query.locale, media: query.media }).toString();
  const cache = (globalThis.caches as (CacheStorage & { default?: Cache }) | undefined)?.default;
  if (cache) {
    try {
      const hit = await cache.match(key.href);
      if (hit?.ok) {
        const cachedCandidates = (await hit.json() as Candidate[]).map(sanitizeCandidate);
        return { candidates: cachedCandidates, cached: true };
      }
    } catch (error) {
      console.warn('[catalog-edge] Cache read failed:', error instanceof Error ? error.message : String(error));
    }
  }
  const candidates = (await getProviderEntry(provider).search({
    query: query.query, media: query.media, locale: query.locale, env, signal: AbortSignal.timeout(7500),
  })).slice(0, RESULTS_PER_PROVIDER).map(sanitizeCandidate);
  if (cache) {
    const entry = Response.json(candidates, { headers: { 'Cache-Control': CACHE_CONTROL } });
    ctx.waitUntil(cache.put(key.href, entry).catch(err => {
      console.warn('[catalog-edge] Cache write failed:', err instanceof Error ? err.message : String(err));
    }));
  }
  return { candidates, cached: false };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') {
      const healthHeaders = new Headers({
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (request.method !== 'GET') {
        healthHeaders.set('Allow', 'GET');
        return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: healthHeaders });
      }
      return Response.json({ ok: true, authRequired: true }, { status: 200, headers: healthHeaders });
    }

    const route = ROUTES.get(url.pathname);
    const headers = new Headers({
      Vary: 'Origin, Authorization',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (!route) return Response.json({ error: 'not_found' }, { status: 404, headers });

    const origin = request.headers.get('origin');
    if (origin !== null) {
      if (!isAllowedOrigin(origin, env)) {
        return Response.json({ error: 'origin_not_allowed' }, { status: 403, headers });
      }
      headers.set('Access-Control-Allow-Origin', origin);
    } else if (request.method === 'OPTIONS') {
      return Response.json({ error: 'origin_not_allowed' }, { status: 403, headers });
    }

    if (request.method === 'OPTIONS') {
      headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      const askedMethod = request.headers.get('Access-Control-Request-Method');
      const askedHeaders = (request.headers.get('Access-Control-Request-Headers') ?? '').toLowerCase().split(',')
        .map(header => header.trim()).filter(Boolean);
      const validMethod = route === 'extract'
        ? (askedMethod === 'GET' || askedMethod === 'POST')
        : askedMethod === 'GET';
      if (!validMethod || askedHeaders.some(h => !ALLOWED_PREFLIGHT_HEADERS.has(h))) {
        return Response.json({ error: 'preflight_not_allowed' }, { status: 403, headers });
      }
      headers.set('Access-Control-Allow-Methods', route === 'extract' ? 'GET, POST, OPTIONS' : 'GET, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
      headers.set('Access-Control-Max-Age', '86400');
      return new Response(null, { status: 204, headers });
    }

    const auth = await verifyCatalogEdgeAuth(request, env, ctx);
    if (!auth.ok) {
      if (auth.status === 401) {
        headers.set('WWW-Authenticate', 'Bearer realm="touched-catalog"');
      }
      return Response.json({ error: auth.error }, { status: auth.status, headers });
    }

    if (route === 'extract') {
      if (request.method !== 'GET' && request.method !== 'POST') {
        headers.set('Allow', 'GET, POST, OPTIONS');
        return Response.json({ error: 'method_not_allowed' }, { status: 405, headers });
      }
      return handleExtractRequest(request, env, ctx, headers);
    }

    if (request.method !== 'GET') {
      headers.set('Allow', 'GET, OPTIONS');
      return Response.json({ error: 'method_not_allowed' }, { status: 405, headers });
    }
    const input = parseQuery(url, route);
    if (!input) return Response.json({ error: 'invalid_query' }, { status: 400, headers });

    const providers = input.providers.filter(provider =>
      supportsMedia(getProviderEntry(provider), input.media) && providerEnabled(provider, env));
    const settled = await Promise.allSettled(providers.map(provider => fetchCandidates(url.origin, provider, input, env, ctx)));
    const providersUsed: Provider[] = [], degradedProviders: Provider[] = [];
    const lists: Candidate[][] = [];
    let cacheHits = 0;
    settled.forEach((result, index) => {
      const provider = providers[index];
      if (result.status === 'fulfilled') {
        providersUsed.push(provider);
        lists.push(result.value.candidates);
        if (result.value.cached) cacheHits++;
      } else {
        const msg = result.reason instanceof Error ? result.reason.message : String(result.reason);
        console.warn(`[catalog-edge] ${provider} unavailable: ${msg}`);
        degradedProviders.push(provider);
      }
    });
    const candidates: Candidate[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < RESULTS_PER_PROVIDER && candidates.length < input.limit; i++) {
      for (const list of lists) {
        const item = list[i];
        if (!item || candidates.length >= input.limit) continue;
        const key = `${item.namespace}:${item.externalId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(item);
      }
    }
    const secret = env.CATALOG_EDGE_HMAC_SECRET?.trim();
    return Response.json({
      query: input.query, media: input.media,
      candidates: secret && candidates.length ? await signCandidates(candidates, secret) : candidates,
      providersUsed, degradedProviders, cached: cacheHits > 0 && cacheHits === providers.length,
    }, { headers });
  },
};
