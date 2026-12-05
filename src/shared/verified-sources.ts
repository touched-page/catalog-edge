import {
  DEFAULT_UNVERIFIED_BADGE,
  validateRuleBadge,
  type DeclarativeRuleBadge,
} from './badge-schema.ts';
import {
  AUTHORITATIVE_VERIFIED_SOURCES,
  type VerifiedSourceDefinition,
} from './verified-sources-data.ts';

export { AUTHORITATIVE_VERIFIED_SOURCES, type VerifiedSourceDefinition };

export interface SourceRefLike {
  namespace?: string | null;
  externalId?: string | null;
  canonicalUrl?: string | null;
  url?: string | null;
  rawUrl?: string | null;
  label?: string | null;
  createdByUserId?: string | null;
  isPendingConsensus?: boolean;
}

export interface ResolvedSourceBadge {
  badge: DeclarativeRuleBadge;
  verified: boolean;
  namespace: string;
  displayName: string;
}

function buildVerifiedRegistry(): readonly VerifiedSourceDefinition[] {
  const byNamespace = new Map<string, VerifiedSourceDefinition>();
  for (const entry of AUTHORITATIVE_VERIFIED_SOURCES) {
    const validated = validateRuleBadge(entry.badge);
    const ns = entry.namespace.trim().toLowerCase();
    byNamespace.set(ns, {
      ...entry,
      namespace: ns,
      hosts: Object.freeze([...new Set(entry.hosts.map(h => h.trim().toLowerCase()))]),
      badge: validated.ok ? validated.badge : DEFAULT_UNVERIFIED_BADGE,
    });
  }
  return Object.freeze([...byNamespace.values()]);
}

export const VERIFIED_SOURCE_REGISTRY: readonly VerifiedSourceDefinition[] = buildVerifiedRegistry();

export const VERIFIED_SOURCE_NAMESPACES: readonly string[] = Object.freeze(
  VERIFIED_SOURCE_REGISTRY.map(def => def.namespace),
);

const VERIFIED_BY_NAMESPACE = new Map<string, VerifiedSourceDefinition>();
const VERIFIED_HOST_SET = new Set<string>();
for (const def of VERIFIED_SOURCE_REGISTRY) {
  VERIFIED_BY_NAMESPACE.set(def.namespace.toLowerCase(), def);
  for (const alias of def.aliases ?? []) {
    VERIFIED_BY_NAMESPACE.set(alias.toLowerCase(), def);
  }
  for (const host of def.hosts) {
    VERIFIED_HOST_SET.add(host.toLowerCase());
  }
}

export const VERIFIED_SOURCE_ALL_NAMESPACES: readonly string[] = Object.freeze([
  ...VERIFIED_BY_NAMESPACE.keys(),
]);

export const VERIFIED_SOURCE_HOSTS: readonly string[] = Object.freeze([...VERIFIED_HOST_SET].sort());

export function matchesHostPattern(hostname: string, pattern: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  const normalized = pattern.trim().toLowerCase();
  if (!host || !normalized) return false;
  if (normalized.startsWith('*.')) {
    const suffix = normalized.slice(1); // ".domain.tld"
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return host === normalized;
}

export function parseSafeHttpHostname(rawUrl?: string | null): string | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    return host || null;
  } catch (error) {
    void error;
    return null;
  }
}

export function matchVerifiedSourceByHost(hostname?: string | null): VerifiedSourceDefinition | undefined {
  const host = (hostname ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return undefined;
  return VERIFIED_SOURCE_REGISTRY.find(def => def.hosts.some(pattern => matchesHostPattern(host, pattern)));
}

export function isVerifiedSourceHost(hostname?: string | null): boolean {
  return Boolean(matchVerifiedSourceByHost(hostname));
}

export function matchVerifiedSourceByNamespace(namespace?: string | null): VerifiedSourceDefinition | undefined {
  const ns = (namespace ?? '').trim().toLowerCase();
  return ns ? VERIFIED_BY_NAMESPACE.get(ns) : undefined;
}

export function matchVerifiedSourceByUrl(rawUrl?: string | null): VerifiedSourceDefinition | undefined {
  const host = parseSafeHttpHostname(rawUrl);
  if (!host) return undefined;
  return matchVerifiedSourceByHost(host);
}

export function isVerifiedSourceUrl(rawUrl?: string | null): boolean {
  return Boolean(matchVerifiedSourceByUrl(rawUrl));
}

export function isVerifiedSourceRef(ref?: SourceRefLike | null): boolean {
  if (!ref) return false;
  const candidateUrl = (ref.canonicalUrl ?? ref.url ?? ref.rawUrl ?? '').trim();
  if (candidateUrl) return isVerifiedSourceUrl(candidateUrl);
  const ns = (ref.namespace ?? '').trim().toLowerCase();
  return Boolean(ns && VERIFIED_BY_NAMESPACE.has(ns));
}

/**
 * Recognizes the synthetic internal `web` anchor automatically synthesized for manually
 * created works with no external URL (`https://touched.page/works/<slug>` or `/works/<slug>`).
 */
export function isInternalManualSourceRef(ref?: SourceRefLike | null): boolean {
  if (!ref) return false;
  if ((ref.namespace ?? '').trim().toLowerCase() !== 'web') return false;
  const candidateUrl = (ref.canonicalUrl ?? ref.url ?? ref.rawUrl ?? '').trim();
  return !candidateUrl || /^https:\/\/touched\.page\/works\//i.test(candidateUrl) || /^\/works\//i.test(candidateUrl);
}

/**
 * Single source of truth for whether a `source_ref` qualifies a work for Public WorkDB
 * and public discovery traffic (Scheme A):
 * - Must belong to a real Verified namespace (`VERIFIED_SOURCE_NAMESPACES` / alias, never `web`)
 * - Must have a non-empty `externalId`
 * - Must pass `isVerifiedSourceRef(ref)` and, when a URL is present, match the same Verified source definition
 */
export function isVerifiedWorkSourceRef(ref?: SourceRefLike | null): boolean {
  if (!ref || ref.isPendingConsensus || isInternalManualSourceRef(ref)) return false;
  const ns = (ref.namespace ?? '').trim().toLowerCase();
  if (!ns || ns === 'web') return false;
  const nsDef = VERIFIED_BY_NAMESPACE.get(ns);
  if (!nsDef) return false;
  const extId = (ref.externalId ?? '').trim();
  if (!extId) return false;
  if (!isVerifiedSourceRef(ref)) return false;
  const candidateUrl = (ref.canonicalUrl ?? ref.url ?? ref.rawUrl ?? '').trim();
  if (candidateUrl) {
    const urlDef = matchVerifiedSourceByUrl(candidateUrl);
    if (!urlDef || urlDef.namespace !== nsDef.namespace) return false;
  }
  return true;
}

/**
 * Returns true if the work has at least 1 Verified `source_ref` qualifying it for
 * public WorkDB search and public discovery surfaces.
 */
export function hasVerifiedWorkSource(refs?: readonly SourceRefLike[] | null): boolean {
  if (!refs || refs.length === 0) return false;
  return refs.some(ref => isVerifiedWorkSourceRef(ref));
}

/**
 * Public catalog search gate (Scheme A):
 * A work qualifies for public WorkDB search for guests and other users ONLY IF
 * it has >= 1 real Verified `source_ref`.
 */
export function passesPublicCatalogSourceGate(refs: readonly SourceRefLike[]): boolean {
  return hasVerifiedWorkSource(refs);
}

export function filterPublicSourceRefs<T extends SourceRefLike>(
  refs: readonly T[],
  options: { includeUnverified?: boolean; includePending?: boolean } = {},
): T[] {
  if (options.includeUnverified) return [...refs];
  if (options.includePending) return refs.filter(ref => Boolean(ref.isPendingConsensus) || isVerifiedSourceRef(ref));
  return refs.filter(ref => !ref.isPendingConsensus && isVerifiedSourceRef(ref));
}

export function getVerifiedSourceDisplayName(namespace?: string | null, rawUrl?: string | null): string | undefined {
  const byUrl = matchVerifiedSourceByUrl(rawUrl);
  if (byUrl) return byUrl.displayName;
  return matchVerifiedSourceByNamespace(namespace)?.displayName;
}

export function resolveSourceBadge(
  ref?: SourceRefLike | null,
  customBadge?: unknown,
): ResolvedSourceBadge {
  const candidateUrl = (ref?.canonicalUrl ?? ref?.url ?? ref?.rawUrl ?? '').trim();
  const rawNs = (ref?.namespace ?? '').trim().toLowerCase();
  const matchedByUrl = candidateUrl ? matchVerifiedSourceByUrl(candidateUrl) : undefined;
  const matchedByNs = !candidateUrl && rawNs ? VERIFIED_BY_NAMESPACE.get(rawNs) : undefined;
  const matched = matchedByUrl ?? matchedByNs;

  if (matched) {
    return {
      badge: matched.badge,
      verified: true,
      namespace: matched.namespace,
      displayName: matched.displayName,
    };
  }

  const parsedCustom = customBadge !== undefined ? validateRuleBadge(customBadge) : undefined;
  const fallbackHost = parseSafeHttpHostname(candidateUrl) ?? rawNs;
  return {
    badge: parsedCustom?.ok ? parsedCustom.badge : DEFAULT_UNVERIFIED_BADGE,
    verified: false,
    namespace: rawNs || fallbackHost || 'web',
    displayName: (ref?.label && ref.label !== rawNs ? ref.label : fallbackHost || rawNs || 'Web'),
  };
}
