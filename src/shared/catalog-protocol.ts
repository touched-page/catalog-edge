export const CATALOG_AUTH_TOKEN_PREFIX = 'tpc1' as const;
export const CATALOG_AUTH_HMAC_DOMAIN = 'touched-catalog-auth-v1|' as const;
export const CATALOG_KEY_FINGERPRINT_DOMAIN = 'touched-catalog-key-fp-v1|' as const;
export const CATALOG_AUTH_DEFAULT_TTL_SECONDS = 900;
export const CATALOG_AUTH_MAX_TTL_SECONDS = 3600;
export const CATALOG_AUTH_CLOCK_SKEW_SECONDS = 60;
export const CATALOG_AUTH_MAX_PAYLOAD_B64_LEN = 2048;
export const CATALOG_AUTH_MAX_SUB_LEN = 200;
export const CATALOG_AUTH_SIG_B64_LEN = 43;

export const CATALOG_SIG_TTL_SECONDS = 600;
export const CATALOG_SIG_TTL_SEC = CATALOG_SIG_TTL_SECONDS;
export const CATALOG_SIG_TTL_MS = CATALOG_SIG_TTL_SECONDS * 1000;
export const CATALOG_EXTRACTOR_VERSION = 2 as const;

export const CATALOG_B64URL_RE = /^[A-Za-z0-9_-]+$/;

export interface CatalogAuthClaims {
  v: 1;
  sub: string;
  iat: number;
  exp: number;
}

export interface ParsedCatalogAuthToken {
  prefix: typeof CATALOG_AUTH_TOKEN_PREFIX;
  payloadB64Url: string;
  sigB64Url: string;
}

export type ParseCatalogAuthPayloadResult =
  | { ok: true; record: Record<string, unknown> }
  | { ok: false; reason: 'invalid_payload' };

export type ValidateCatalogAuthClaimsResult =
  | { ok: true; claims: CatalogAuthClaims }
  | { ok: false; reason: 'invalid_claims' | 'token_expired' | 'token_not_yet_valid' | 'ttl_exceeded' };

export interface CatalogCanonicalCandidate {
  namespace: string;
  externalId: string;
  canonicalUrl: string;
  title: string;
  altTitles?: Record<string, string[]> | null;
  mediaType: string;
  subtype?: string | null;
  creator?: string | null;
  releaseYear?: number | null;
  isNsfw?: boolean;
  rawBlobSha256?: string | null;
  rawContentType?: string | null;
  rawByteSize?: number | null;
  rawFetchedAt?: string | null;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeBase64UrlStrict(input: string): Uint8Array<ArrayBuffer> | null {
  if (!input || !CATALOG_B64URL_RE.test(input) || input.length % 4 === 1) return null;
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch (error) {
    void error;
    return null;
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  if (encodeBase64Url(bytes) !== input) return null;
  return bytes;
}

export function buildCatalogAuthSigningInput(payloadB64Url: string): string {
  return `${CATALOG_AUTH_HMAC_DOMAIN}${payloadB64Url}`;
}

export function parseCatalogAuthTokenParts(rawToken: string): ParsedCatalogAuthToken | null {
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== CATALOG_AUTH_TOKEN_PREFIX) return null;
  const [, payloadB64Url, sigB64Url] = parts;
  if (
    !payloadB64Url ||
    payloadB64Url.length > CATALOG_AUTH_MAX_PAYLOAD_B64_LEN ||
    sigB64Url.length !== CATALOG_AUTH_SIG_B64_LEN ||
    !CATALOG_B64URL_RE.test(payloadB64Url) ||
    !CATALOG_B64URL_RE.test(sigB64Url)
  ) {
    return null;
  }
  return { prefix: CATALOG_AUTH_TOKEN_PREFIX, payloadB64Url, sigB64Url };
}

export function parseCatalogAuthPayload(payloadB64Url: string): ParseCatalogAuthPayloadResult {
  const payloadBytes = decodeBase64UrlStrict(payloadB64Url);
  if (!payloadBytes) return { ok: false, reason: 'invalid_payload' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes)) as unknown;
  } catch (error) {
    void error;
    return { ok: false, reason: 'invalid_payload' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  return { ok: true, record: parsed as Record<string, unknown> };
}

export function validateCatalogAuthClaims(
  record: Record<string, unknown>,
  nowSec: number,
): ValidateCatalogAuthClaimsResult {
  const { v, sub, iat, exp } = record;
  if (
    v !== 1 ||
    typeof sub !== 'string' ||
    sub.trim().length === 0 ||
    sub.length > CATALOG_AUTH_MAX_SUB_LEN ||
    typeof iat !== 'number' ||
    !Number.isSafeInteger(iat) ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp)
  ) {
    return { ok: false, reason: 'invalid_claims' };
  }
  if (exp <= nowSec) return { ok: false, reason: 'token_expired' };
  if (iat > nowSec + CATALOG_AUTH_CLOCK_SKEW_SECONDS) return { ok: false, reason: 'token_not_yet_valid' };
  if (exp <= iat || exp - iat > CATALOG_AUTH_MAX_TTL_SECONDS) {
    return { ok: false, reason: 'ttl_exceeded' };
  }
  return { ok: true, claims: { v: 1, sub, iat, exp } };
}

export function canonicalizeCatalogAltTitles(
  raw?: Record<string, string[]> | null,
): Array<[string, string[]]> {
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw)
    .map(([loc, list]) => [loc, Array.isArray(list) ? list.map(v => String(v)) : []] as [string, string[]])
    .filter(([, list]) => list.length > 0)
    .sort(([a], [b]) => a.localeCompare(b, 'en'));
}

export function canonicalizeCatalogCandidatePayload(
  candidate: CatalogCanonicalCandidate,
  expSec: number,
): string {
  const base: unknown[] = [
    expSec,
    candidate.namespace.trim().toLowerCase(),
    candidate.externalId.trim(),
    candidate.canonicalUrl.trim(),
    candidate.title.trim(),
    canonicalizeCatalogAltTitles(candidate.altTitles),
    candidate.mediaType,
    (candidate.subtype ?? '').trim(),
    (candidate.creator ?? '').trim(),
    candidate.releaseYear ?? null,
    Boolean(candidate.isNsfw),
  ];
  const rawSha = (candidate.rawBlobSha256 ?? '').trim().toLowerCase();
  if (rawSha) {
    base.push(
      rawSha,
      (candidate.rawContentType ?? '').trim(),
      candidate.rawByteSize ?? null,
      (candidate.rawFetchedAt ?? '').trim(),
    );
  }
  return JSON.stringify(base);
}

export function parseCatalogSignatureParts(
  sig: string,
): { expSec: number; macB64Url: string } | null {
  const trimmed = (sig ?? '').trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= trimmed.length - 1 || trimmed.indexOf('.', dotIdx + 1) !== -1) {
    return null;
  }
  const expStr = trimmed.slice(0, dotIdx);
  const macB64Url = trimmed.slice(dotIdx + 1);
  if (!/^\d{1,12}$/.test(expStr) || !/^[A-Za-z0-9_-]{20,128}$/.test(macB64Url)) {
    return null;
  }
  const expSec = Number(expStr);
  if (!Number.isSafeInteger(expSec)) return null;
  return { expSec, macB64Url };
}
