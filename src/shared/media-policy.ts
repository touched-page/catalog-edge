import { URL_MAX_LEN } from './limits.ts';

export const ADULT_SOURCE_NAMESPACES = ['erogamescape', 'fanza', 'getchu', 'dlsite', 'novel18'] as const;
export type AdultSourceNamespace = (typeof ADULT_SOURCE_NAMESPACES)[number];

const ADULT_SOURCE_NAMESPACE_SET: ReadonlySet<string> = new Set(ADULT_SOURCE_NAMESPACES);

export const ADULT_SOURCE_HOSTS = [
  'erogamescape.dyndns.org',
  'erogamescape.org',
  'dlsite.com',
  'dlsite.jp',
  'dmm.co.jp',
  'fanza.co.jp',
  'fanza.com',
  'getchu.com',
  'novel18.syosetsu.com',
] as const;

export function isAdultSourceNamespace(ns?: string | null): boolean {
  if (!ns) return false;
  return ADULT_SOURCE_NAMESPACE_SET.has(ns.trim().toLowerCase());
}

export function isAdultSourceHost(hostname?: string | null): boolean {
  const host = (hostname ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  return ADULT_SOURCE_HOSTS.some(domain => host === domain || host.endsWith(`.${domain}`));
}

export function isAdultSourceUrl(rawUrl?: string | null): boolean {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return isAdultSourceHost(parsed.hostname);
  } catch (error) {
    void error;
    return false;
  }
}

export function stripUrlFragment(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hashIdx = trimmed.indexOf('#');
  return hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx).trim();
}

export function isAllowedBaseProxyUrl(rawUrl?: string | null): boolean {
  const trimmed = stripUrlFragment(rawUrl ?? '');
  if (!trimmed || trimmed.length > URL_MAX_LEN) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    void error;
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || !host.includes('.')) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (host.startsWith('[') || host.includes(':')) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bareHost)) return false;
  if (/^(?:\d+|0x[0-9a-f]+)(?:\.(?:\d+|0x[0-9a-f]+))*$/i.test(bareHost)) return false;
  if (isAdultSourceHost(host) || isAdultSourceUrl(trimmed)) return false;
  return true;
}

function parseCleanHttpsUrl(rawUrl?: string | null): URL | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed || !trimmed.startsWith('https://')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed;
  } catch (error) {
    void error;
    return null;
  }
}

function hostMatchesDomainSuffix(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Lossless domain-anchored HD cover URL normalization safe for all rendering, ingest, and proxy paths:
 * - Novelpia: `https://images.novelpia.com/imagebox/cover/..._ori.wimg` -> `..._ori.file`
 * - Qidian:   `https://bookcover.yuewen.com/qdbimg/<d>/<d>/180[/]` -> `/600`
 */
export function normalizeKnownHdCoverUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl ?? '').trim();
  const parsed = parseCleanHttpsUrl(trimmed);
  if (!parsed) return trimmed;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'images.novelpia.com' &&
    parsed.pathname.startsWith('/imagebox/cover/') &&
    /_ori\.wimg$/i.test(parsed.pathname)
  ) {
    parsed.pathname = parsed.pathname.replace(/\.wimg$/i, '.file');
    return parsed.toString();
  }
  if (host === 'bookcover.yuewen.com' && /^\/qdbimg\/\d+\/\d+\/180\/?$/i.test(parsed.pathname)) {
    parsed.pathname = parsed.pathname.replace(/\/180\/?$/i, '/600');
    return parsed.toString();
  }
  return trimmed;
}

const WEREAD_COVER_DOMAINS = ['weread.qq.com', 'myqcloud.com', 'qpic.cn'] as const;

/**
 * Domain-anchored WeRead cover upgrade (`s_` -> `t6_`) for provider search results with fallback.
 */
export function upgradeWeReadCoverUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl ?? '').trim();
  const parsed = parseCleanHttpsUrl(trimmed);
  if (!parsed) return trimmed;
  const host = parsed.hostname.toLowerCase();
  if (!WEREAD_COVER_DOMAINS.some(domain => hostMatchesDomainSuffix(host, domain))) return trimmed;
  if (!/\/s_[^/]+$/.test(parsed.pathname)) return trimmed;
  parsed.pathname = parsed.pathname.replace(/\/s_([^/]+)$/, '/t6_$1');
  return parsed.toString();
}

/**
 * Domain-anchored Naver Series cover upgrade (`type=m79` -> `type=m260`) for provider search results with fallback.
 */
export function upgradeNaverSeriesCoverUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl ?? '').trim();
  const parsed = parseCleanHttpsUrl(trimmed);
  if (!parsed) return trimmed;
  const host = parsed.hostname.toLowerCase();
  if (!hostMatchesDomainSuffix(host, 'pstatic.net')) return trimmed;
  if (!/([?&]type=)m79\b/.test(parsed.search)) return trimmed;
  parsed.search = parsed.search.replace(/([?&]type=)m79\b/, '$1m260');
  return parsed.toString();
}
