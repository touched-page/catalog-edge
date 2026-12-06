import {
  canonicalizeCatalogCandidatePayload,
  CATALOG_EXTRACTOR_VERSION,
  CATALOG_SIG_TTL_SECONDS,
  encodeBase64Url,
} from './shared/catalog-protocol.ts';
import { sanitizeCreatorText } from './shared/creator-sanitize.ts';

export { CATALOG_EXTRACTOR_VERSION };

export const LOCALES = ['zh-CN', 'zh-TW', 'ja', 'ko', 'en'] as const;
export const MEDIA = ['all', 'game', 'film', 'book', 'audio'] as const;
export const FALLBACK_PROVIDERS = ['bangumi', 'vndb', 'itunes', 'googlebooks', 'neodb', 'xbox'] as const;
export const KEYLESS_PROVIDERS = [
  'ranobedb', 'syosetsu', 'openlibrary', 'mangaupdates', 'anilist',
  'imdb', 'mal', 'gog', 'applepodcasts', 'musicbrainz',
  'weread', 'qidian', 'naverseries', 'novelpia', 'bookwalker',
  'erogamescape', 'douban',
] as const;

export type Locale = (typeof LOCALES)[number];
export type Media = (typeof MEDIA)[number];
export type KeylessProvider = (typeof KEYLESS_PROVIDERS)[number];
export type Provider = (typeof FALLBACK_PROVIDERS)[number] | KeylessProvider | 'steam' | 'tmdb' | 'igdb';

export interface Env {
  ALLOWED_ORIGINS?: string;
  CATALOG_EDGE_HMAC_SECRET?: string;
  CATALOG_EDGE_API_KEYS?: string;
  TOUCHED_AUTH_VERIFY_URL?: string;
  TMDB_API_TOKEN?: string;
  IGDB_CLIENT_ID?: string;
  IGDB_CLIENT_SECRET?: string;
  GOOGLE_BOOKS_API_KEY?: string;
}

export interface ProviderInput {
  query: string;
  media: Media;
  locale: Locale;
  env: Env;
  signal: AbortSignal;
}

export interface Candidate {
  namespace: string;
  externalId: string;
  title: string;
  altTitles?: Record<string, string[]>;
  mediaType: Exclude<Media, 'all'> | 'other';
  subtype?: string;
  creator?: string;
  albumTitle?: string;
  releaseYear?: number;
  coverUrl?: string;
  coverFallbackUrl?: string;
  canonicalUrl: string;
  isNsfw: boolean;
  extractorVersion?: number;
  relatedSourceKeys?: string[];
  rawBlobSha256?: string;
  rawContentType?: string;
  rawByteSize?: number;
  rawFetchedAt?: string;
}

export interface SignedCandidate extends Candidate {
  catalogSig: string;
}

export interface KeylessProviderEntry {
  media?: Candidate['mediaType'];
  mediaTypes?: readonly Candidate['mediaType'][];
  search: (input: ProviderInput) => Promise<Candidate[]>;
}

export interface ExtractSourceMeta {
  namespace: string;
  externalId: string;
  url: string;
  canonicalUrl: string;
  verified: boolean;
  mediaTypeHint?: Candidate['mediaType'];
  subtypeHint?: string;
  isAdultNamespace?: boolean;
  defaultCharset?: string;
  isMirror?: boolean;
}

export type ExtractResponse =
  | { ok: true; status: 'ok'; candidate: Candidate | SignedCandidate; source: ExtractSourceMeta; tier: 1 | 2 | 3; cached: boolean }
  | { ok: false; status: 'challenge_blocked' | 'not_found' | 'unsupported' | 'error'; source?: ExtractSourceMeta; reason: string; cached: boolean };

const encoder = new TextEncoder();
export const CATALOG_SIG_TTL_SEC = CATALOG_SIG_TTL_SECONDS;
export const RESULTS_PER_PROVIDER = 8;

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function signCandidate(
  candidate: Candidate,
  secret: string,
  now = Date.now(),
  key?: CryptoKey,
): Promise<SignedCandidate> {
  const hmacKey = key ?? await importHmacKey(secret);
  const expiry = Math.floor(now / 1000) + CATALOG_SIG_TTL_SEC;
  const payload = canonicalizeCatalogCandidatePayload(candidate, expiry);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(payload)));
  return { ...candidate, catalogSig: `${expiry}.${encodeBase64Url(mac)}` };
}

export async function signCandidates(candidates: Candidate[], secret: string, now = Date.now()): Promise<SignedCandidate[]> {
  const key = await importHmacKey(secret);
  return Promise.all(candidates.map(candidate => signCandidate(candidate, secret, now, key)));
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function records(value: unknown) {
  return Array.isArray(value) ? value.slice(0, 64).map(asRecord) : [];
}

export function rows(value: unknown) {
  if (!Array.isArray(value)) throw new Error('invalid_upstream_shape');
  return records(value);
}

export function text(value: unknown, max = 300): string {
  return typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, max).replace(/[\uD800-\uDBFF]$/u, '').trimEnd()
    : '';
}

export function id(value: unknown, pattern = /^\d+$/) {
  const str = typeof value === 'number' && Number.isSafeInteger(value) ? String(value)
    : typeof value === 'string' ? value.trim() : '';
  return str.length <= 200 && pattern.test(str) ? str : '';
}

export function year(value: unknown): number | undefined {
  const s = String(value ?? '').trim();
  const compact = /^(1[89]\d{2}|20\d{2}|21\d{2}|2200)(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.exec(s);
  if (compact) return Number(compact[1]);
  const m = /(?:^|[^\d])(1[89]\d{2}|20\d{2}|21\d{2}|2200)(?=[^\d]|$)/.exec(s);
  return m ? Number(m[1]) : undefined;
}

export function localeOf(value: unknown): Locale | undefined {
  const loc = text(value).toLowerCase().replace(/_/g, '-');
  if (/^zh-(tw|hant|hk|mo)$/.test(loc)) return 'zh-TW';
  if (/^zh(?:-(cn|hans|sg))?$/.test(loc)) return 'zh-CN';
  return /^(en|ja|ko)(?:-|$)/.exec(loc)?.[1] as Locale | undefined;
}

export function inferLocale(title: string): Locale {
  if (/[\u3040-\u30ff\uff66-\uff9f]/u.test(title)) return 'ja';
  if (/\p{Script=Hangul}/u.test(title)) return 'ko';
  if (/\p{Script=Han}/u.test(title)) return 'zh-CN';
  return 'en';
}

const OUTER_BOOK_QUOTES_RE = /^(?:《([^《》]+)》|『([^『』]+)』)$/;

/** Strips accidental matching outer CJK book quotes (`《...》` / `『...』`) around a single title. */
export function stripOuterBookQuotes(raw?: string | null): string {
  let current = (raw ?? '').trim();
  for (let pass = 0; pass < 3; pass += 1) {
    const match = OUTER_BOOK_QUOTES_RE.exec(current);
    if (!match) break;
    const inner = (match[1] ?? match[2] ?? '').trim();
    if (!inner) break;
    current = inner;
  }
  return current;
}

export function aliases(entries: Array<[Locale | undefined, string]>) {
  const out: Record<string, string[]> = {};
  for (const [locale, rawTitle] of entries) {
    const title = stripOuterBookQuotes(rawTitle);
    if (!title || /https?:\/\//i.test(title)) continue;
    const key = locale ?? inferLocale(title);
    const list = out[key] ??= [];
    if (list.length < 8 && !list.some(item => item.toLowerCase() === title.toLowerCase())) list.push(title);
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizeCandidateTitles<T extends Candidate>(candidate: T): T {
  const cleanTitle = stripOuterBookQuotes(candidate.title) || candidate.title.trim();
  if (!candidate.altTitles) {
    return cleanTitle === candidate.title ? candidate : { ...candidate, title: cleanTitle };
  }
  const entries: Array<[Locale | undefined, string]> = [];
  for (const [loc, list] of Object.entries(candidate.altTitles)) {
    const normalizedLoc = localeOf(loc);
    for (const item of list) {
      const cleaned = stripOuterBookQuotes(item);
      if (cleaned) entries.push([normalizedLoc, cleaned]);
    }
  }
  const cleanAlt = aliases(entries);
  const next = { ...candidate, title: cleanTitle };
  if (cleanAlt) next.altTitles = cleanAlt;
  else delete next.altTitles;
  return next;
}

export function cover(value: unknown, hosts: string[]): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 2048) return;
  const trimmed = value.trim();
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed.replace(/^\s*http:\/\//i, 'https://');
  if (!URL.canParse(normalized)) return;
  const url = new URL(normalized);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  if (!hosts.some(host => host.startsWith('.') ? (url.hostname.endsWith(host) || url.hostname === host.slice(1)) : url.hostname === host)) return;
  if (url.searchParams.get('edge') === 'curl') url.searchParams.delete('edge');
  return url.href;
}

export function creator(names: unknown[]): string | undefined {
  const cleanNames = names
    .map(name => sanitizeCreatorText(name, 200))
    .filter((name): name is string => Boolean(name))
    .slice(0, 3);
  if (!cleanNames.length) return undefined;
  return sanitizeCreatorText(cleanNames.join(', '), 200);
}

export function distinctAlbumTitle(trackTitle: string, rawAlbum: unknown): string | undefined {
  const album = text(rawAlbum);
  if (!album) return undefined;
  const normAlbum = album.replace(/\s*-\s*(?:Single|EP)$/i, '').trim().toLowerCase();
  return normAlbum && normAlbum !== trackTitle.trim().toLowerCase() ? album : undefined;
}

export function searchUrl(endpoint: string, params: Record<string, string>): URL {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params).toString();
  return url;
}

export interface RawUpstreamCapture {
  body: string;
  contentType: string;
  finalUrl: string;
}

export type RawUpstreamCaptureHandler = (capture: RawUpstreamCapture) => void;

async function readUpstreamJsonWithRaw(response: Response): Promise<{ data: unknown; rawText: string }> {
  const maxBytes = 512 * 1024;
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('invalid_upstream_size');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let result = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        const rawText = result + decoder.decode();
        return { data: JSON.parse(rawText) as unknown, rawText };
      }
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('invalid_upstream_size');
      }
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function providerJson(
  url: URL | string,
  signal: AbortSignal,
  init?: RequestInit,
  onRaw?: RawUpstreamCaptureHandler,
): Promise<unknown> {
  const headers = new Headers(init?.headers);
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  if (!headers.has('user-agent')) headers.set('user-agent', 'touched.page catalog-edge/1.0 (+https://touched.page)');
  // Cloudflare Workers supports 'manual' (not 'error'); any 3xx/opaqueredirect fails !response.ok below.
  const response = await fetch(String(url), { ...init, headers, signal, redirect: 'manual' });
  if (response.type === 'opaqueredirect' || !response.ok) {
    await response.body?.cancel();
    throw new Error(`upstream_http_${response.status || 302}`);
  }
  const { data, rawText } = await readUpstreamJsonWithRaw(response);
  if (onRaw) {
    onRaw({
      body: rawText,
      contentType: response.headers.get('content-type') || 'application/json; charset=utf-8',
      finalUrl: response.url || String(url),
    });
  }
  return data;
}

export async function providerText(
  url: URL | string,
  signal: AbortSignal,
  init?: RequestInit,
  opts?: { maxBytes?: number; allow404Empty?: boolean },
): Promise<string> {
  const headers = new Headers(init?.headers);
  if (!headers.has('accept')) headers.set('accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
  if (!headers.has('user-agent')) headers.set('user-agent', 'touched.page catalog-edge/1.0 (+https://touched.page)');
  const response = await fetch(String(url), { ...init, headers, signal, redirect: 'manual' });
  if (response.type === 'opaqueredirect') {
    await response.body?.cancel();
    throw new Error(`upstream_http_${response.status || 302}`);
  }
  if (opts?.allow404Empty && response.status === 404) {
    await response.body?.cancel();
    return '';
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`upstream_http_${response.status || 302}`);
  }
  const maxBytes = opts?.maxBytes ?? 1536 * 1024;
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    await response.body?.cancel();
    throw new Error('invalid_upstream_size');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let result = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('invalid_upstream_size');
      }
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export function jsonPost(body: object): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
