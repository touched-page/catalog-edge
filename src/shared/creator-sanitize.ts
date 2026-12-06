/**
 * Shared pure anti-URL creator sanitizer used across catalog-edge, web client,
 * browser extension, offline re-parser, personal overlay, and Tab 3 candidates.
 */

const PLACEHOLDER_CREATOR_RE = /^(?:safe|unknown|n\/a|none|null|undefined)$/i;

/**
 * Matches URL-like strings:
 * - explicit schemes (`http://`, `https://`, `ftp://`, `mailto:`, `javascript:`, `data:`)
 * - protocol-relative URLs (`//open.spotify.com/...`)
 * - `www.<domain>` prefixes
 * - bare `domain.tld/path` URLs (e.g. `open.spotify.com/artist/7lb...`, `bgm.tv/person/123`)
 *
 * Intentionally preserves valid creator/artist names with dots (e.g. `J.K. Rowling`,
 * `Dr. Dre`, `M.I.A.`, `will.i.am`, `5pb.`) or slashes without a domain (e.g. `AC/DC`,
 * `Type-Moon / ufotable`).
 */
export const URL_LIKE_CREATOR_RE =
  /(?:^|[\s(])(?:(?:https?|ftp):\/\/|mailto:|javascript:|data:|\/\/[a-z0-9.-]+\.[a-z]{2,}|www\.[a-z0-9.-]+\.[a-z]{2,}|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:com|org|net|io|co|jp|cn|tv|fm|me|gg|kr|tw|hk|uk|de|fr|ru|es|it|nl|se|no|au|ca|info|biz|xyz|top|site|app|dev|page|social|music|edu|gov|moe|cc|to|ly|be)\/[^\s]*)/i;

export function isUrlLikeCreator(raw?: string | null): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return false;
  if (trimmed.includes('://')) return true;
  return URL_LIKE_CREATOR_RE.test(trimmed);
}

function truncateCodePointsSafe(value: string, max: number): string {
  if (value.length <= max) return value;
  const points = Array.from(value);
  return points.length > max ? points.slice(0, max).join('').trim() : value;
}

export function sanitizeCreatorText(raw: unknown, maxLength = 200): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  if (PLACEHOLDER_CREATOR_RE.test(collapsed)) return undefined;
  if (isUrlLikeCreator(collapsed)) return undefined;
  const clipped = truncateCodePointsSafe(collapsed, maxLength);
  return clipped || undefined;
}
