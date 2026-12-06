import {
  aliases, asRecord, creator, distinctAlbumTitle, id, records, text, year,
  type Candidate,
} from './catalog.ts';

export const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BestMusicBrainzRelease {
  releaseId?: string;
  rgId?: string;
  albumTitle?: string;
  releaseDate?: string;
}

function scoreRelease(rel: Record<string, unknown>): number {
  let score = 0;
  const status = String(rel.status ?? '').toLowerCase();
  if (status === 'official') score += 40;
  else if (status === 'bootleg') score -= 20;

  const rg = asRecord(rel['release-group']);
  const primary = String(rg['primary-type'] ?? '').toLowerCase();
  if (primary === 'album') score += 25;
  else if (primary === 'single' || primary === 'ep') score += 20;

  const secTypes = Array.isArray(rg['secondary-types'])
    ? rg['secondary-types'].map(s => String(s).toLowerCase())
    : [];
  if (secTypes.includes('compilation')) score -= 18;
  if (secTypes.includes('live')) score -= 10;
  if (secTypes.includes('remix') || secTypes.includes('dj-mix')) score -= 8;

  const ac = records(rel['artist-credit']);
  if (ac.some(entry => /various artists/i.test(String(entry.name || asRecord(entry.artist).name || '')))) {
    score -= 15;
  }
  if (id(rg.id, MBID_RE)) score += 6;
  if (text(rel.date)) score += 2;
  return score;
}

export function pickBestMusicBrainzRelease(rawReleases: unknown): BestMusicBrainzRelease {
  const list = records(rawReleases);
  if (!list.length) return {};

  let best = list[0];
  let bestScore = scoreRelease(best);
  for (let i = 1; i < list.length; i += 1) {
    const sc = scoreRelease(list[i]);
    if (sc > bestScore) {
      best = list[i];
      bestScore = sc;
    }
  }

  const rg = asRecord(best['release-group']);
  const releaseId = id(best.id, MBID_RE).toLowerCase() || undefined;
  const rgId = id(rg.id, MBID_RE).toLowerCase() || undefined;
  const albumTitle = text(rg.title || best.title) || undefined;
  const releaseDate = text(rg['first-release-date'] || best.date, 40) || undefined;
  return { releaseId, rgId, albumTitle, releaseDate };
}

export function mapMusicBrainzReleaseGroup(rg: Record<string, unknown>): Candidate | null {
  const externalId = id(rg.id, MBID_RE).toLowerCase();
  const title = text(rg.title);
  if (!externalId || !title) return null;
  const credits = records(rg['artist-credit']).map(ac => ac.name || asRecord(ac.artist).name);
  return {
    namespace: 'musicbrainz',
    externalId,
    title,
    altTitles: aliases([[undefined, title]]),
    mediaType: 'audio',
    subtype: 'album',
    creator: creator(credits),
    releaseYear: year(rg['first-release-date']),
    coverUrl: `https://coverartarchive.org/release-group/${externalId}/front-500`,
    canonicalUrl: `https://musicbrainz.org/release-group/${externalId}`,
    isNsfw: false,
  };
}

export function mapMusicBrainzRecording(rec: Record<string, unknown>, explicitMbid?: string): Candidate | null {
  const mbid = (explicitMbid ? id(explicitMbid, MBID_RE) : id(rec.id, MBID_RE)).toLowerCase();
  const title = text(rec.title);
  if (!mbid || !title) return null;

  const credits = records(rec['artist-credit']).map(ac => ac.name || asRecord(ac.artist).name);
  const bestRel = pickBestMusicBrainzRelease(rec.releases);
  const albumTitle = distinctAlbumTitle(title, bestRel.albumTitle);
  const rgCover = bestRel.rgId ? `https://coverartarchive.org/release-group/${bestRel.rgId}/front-500` : undefined;
  const relCover = bestRel.releaseId ? `https://coverartarchive.org/release/${bestRel.releaseId}/front-500` : undefined;
  const coverUrl = rgCover || relCover;
  const coverFallbackUrl = rgCover && relCover ? relCover : undefined;

  return {
    namespace: 'musicbrainz',
    externalId: `recording/${mbid}`,
    title,
    altTitles: aliases([[undefined, title]]),
    mediaType: 'audio',
    subtype: 'single',
    creator: creator(credits),
    ...(albumTitle ? { albumTitle } : {}),
    releaseYear: year(rec['first-release-date'] || bestRel.releaseDate),
    ...(coverUrl ? { coverUrl } : {}),
    ...(coverFallbackUrl ? { coverFallbackUrl } : {}),
    canonicalUrl: `https://musicbrainz.org/recording/${mbid}`,
    isNsfw: false,
  };
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function isRateLimitError(error: unknown): boolean {
  return error instanceof Error && /upstream_http_(?:429|503)/.test(error.message);
}

export function interleaveUniqueCandidates(primary: readonly Candidate[], secondary: readonly Candidate[]): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(primary.length, secondary.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = primary[i];
    if (a && !seen.has(a.externalId)) {
      seen.add(a.externalId);
      out.push(a);
    }
    const b = secondary[i];
    if (b && !seen.has(b.externalId)) {
      seen.add(b.externalId);
      out.push(b);
    }
  }
  return out;
}
