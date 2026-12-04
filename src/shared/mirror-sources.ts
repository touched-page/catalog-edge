export type MirrorMediaTypeHint = 'game' | 'film' | 'book' | 'audio';

export interface MirrorUrlMatchFields {
  externalId: string;
  canonicalUrl: string;
  mirrorFetchUrl?: string;
}

export interface MirrorSourceRule {
  readonly id: string;
  readonly namespace: string;
  readonly mirrorHosts: readonly string[];
  readonly mediaTypeHint?: MirrorMediaTypeHint;
  readonly subtypeHint?: string;
  readonly isAdultNamespace?: boolean;
  readonly requiredTitlePattern: RegExp;
  readonly matchUrl: (url: URL, host: string, path: string) => MirrorUrlMatchFields | null;
  readonly buildMirrorFetchUrl?: (externalId: string) => string | null;
  readonly buildMirrorSearchUrl?: (query: string) => string | null;
}

export interface MatchedMirrorSource {
  ruleId: string;
  namespace: string;
  externalId: string;
  canonicalUrl: string;
  mirrorHost: string;
  mirrorFetchUrl: string;
  requiredTitlePattern: RegExp;
  mediaTypeHint?: MirrorMediaTypeHint;
  subtypeHint?: string;
  isAdultNamespace?: boolean;
}

export interface MirrorFallbackSource {
  ruleId: string;
  namespace: string;
  externalId: string;
  canonicalUrl: string;
  mirrorHost: string;
  mirrorFetchUrl: string;
  requiredTitlePattern: RegExp;
}

export const MIRROR_SOURCE_RULES: readonly MirrorSourceRule[] = Object.freeze([
  {
    id: 'erogamescape-koko-mirror',
    namespace: 'erogamescape',
    mirrorHosts: Object.freeze(['koko.kyara.top']),
    mediaTypeHint: 'game',
    subtypeHint: 'visual_novel',
    isAdultNamespace: true,
    requiredTitlePattern: /ErogameScape/i,
    matchUrl(url: URL, _host: string, path: string): MirrorUrlMatchFields | null {
      if (!/^\/game\.php$/i.test(path)) return null;
      const id = url.searchParams.get('game') ?? '';
      if (!/^\d+$/.test(id)) return null;
      return {
        externalId: id,
        canonicalUrl: `https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=${id}`,
        mirrorFetchUrl: `https://koko.kyara.top/game.php?game=${id}`,
      };
    },
    buildMirrorFetchUrl(externalId: string): string | null {
      const id = externalId.trim();
      if (!/^\d+$/.test(id)) return null;
      return `https://koko.kyara.top/game.php?game=${id}`;
    },
    buildMirrorSearchUrl(query: string): string | null {
      const q = query.trim();
      if (!q) return null;
      const params = new URLSearchParams({
        mode: 'normal',
        category: 'game',
        word_category: 'name',
        word: q,
      });
      return `https://koko.kyara.top/kensaku.php?${params.toString()}`;
    },
  },
]);

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.+$/, '');
}

function parseMirrorCandidateHost(hostnameOrUrl?: string | null): string {
  const trimmed = (hostnameOrUrl ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('://') || trimmed.includes('/')) {
    if (!URL.canParse(trimmed)) return '';
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      return '';
    }
    return normalizeHost(parsed.hostname);
  }
  return normalizeHost(trimmed);
}

export function findMirrorRuleByHost(hostnameOrUrl?: string | null): MirrorSourceRule | null {
  const host = parseMirrorCandidateHost(hostnameOrUrl);
  if (!host) return null;
  for (const rule of MIRROR_SOURCE_RULES) {
    if (rule.mirrorHosts.some(mirrorHost => normalizeHost(mirrorHost) === host)) {
      return rule;
    }
  }
  return null;
}

export function isKnownMirrorHost(hostnameOrUrl?: string | null): boolean {
  return findMirrorRuleByHost(hostnameOrUrl) !== null;
}

export function matchMirrorSourceUrl(rawUrl?: string | null): MatchedMirrorSource | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed || !URL.canParse(trimmed)) return null;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = normalizeHost(parsed.hostname);
  if (!host) return null;
  const path = parsed.pathname || '/';

  for (const rule of MIRROR_SOURCE_RULES) {
    if (!rule.mirrorHosts.some(mirrorHost => normalizeHost(mirrorHost) === host)) continue;
    const fields = rule.matchUrl(parsed, host, path);
    if (!fields) continue;
    const mirrorFetchUrl = fields.mirrorFetchUrl ?? rule.buildMirrorFetchUrl?.(fields.externalId) ?? parsed.href;
    return {
      ruleId: rule.id,
      namespace: rule.namespace,
      externalId: fields.externalId,
      canonicalUrl: fields.canonicalUrl,
      mirrorHost: host,
      mirrorFetchUrl,
      requiredTitlePattern: rule.requiredTitlePattern,
      ...(rule.mediaTypeHint ? { mediaTypeHint: rule.mediaTypeHint } : {}),
      ...(rule.subtypeHint ? { subtypeHint: rule.subtypeHint } : {}),
      ...(rule.isAdultNamespace !== undefined ? { isAdultNamespace: rule.isAdultNamespace } : {}),
    };
  }
  return null;
}

export function resolveCanonicalMirrorUrl(rawUrl: string): string {
  return matchMirrorSourceUrl(rawUrl)?.canonicalUrl ?? rawUrl;
}

export function findMirrorFallbackForSource(namespace: string, externalId: string): MirrorFallbackSource | null {
  const ns = namespace.trim().toLowerCase();
  const ext = externalId.trim();
  if (!ns || !ext) return null;
  for (const rule of MIRROR_SOURCE_RULES) {
    if (rule.namespace.toLowerCase() !== ns) continue;
    const mirrorFetchUrl = rule.buildMirrorFetchUrl?.(ext);
    if (!mirrorFetchUrl) continue;
    const matched = matchMirrorSourceUrl(mirrorFetchUrl);
    if (!matched) continue;
    return {
      ruleId: matched.ruleId,
      namespace: matched.namespace,
      externalId: matched.externalId,
      canonicalUrl: matched.canonicalUrl,
      mirrorHost: matched.mirrorHost,
      mirrorFetchUrl: matched.mirrorFetchUrl,
      requiredTitlePattern: matched.requiredTitlePattern,
    };
  }
  return null;
}

export function findMirrorSearchUrlForNamespace(namespace: string, query: string): string | null {
  const ns = namespace.trim().toLowerCase();
  const q = query.trim();
  if (!ns || !q) return null;
  for (const rule of MIRROR_SOURCE_RULES) {
    if (rule.namespace.toLowerCase() !== ns) continue;
    const searchUrl = rule.buildMirrorSearchUrl?.(q);
    if (searchUrl) return searchUrl;
  }
  return null;
}
