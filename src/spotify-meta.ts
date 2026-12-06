import { asRecord, creator, distinctAlbumTitle, stripOuterBookQuotes, text, year } from './catalog.ts';
import { cleanCreatorName, extractMetaTagValues, extractTitleTag, normalizeCoverUrl } from './html-utils.ts';

export const SPOTIFY_TITLE_SUFFIXES: readonly RegExp[] = [
  /\s*[-–—]\s*(?:Song(?:,\s*Lyrics,?\s*and\s*Music\s*Video)?|song\s+and\s+lyrics|Album|Single|EP|Compilation|Podcast(?:\s+on\s+Spotify)?|Episode)\s+by\s+.*$/i,
  /\s*\|\s*Listen\s+to\s+(?:the\s+)?(?:Podcast|Music|Album|Song|Show|Episode).*$/i,
  /\s*\|\s*(?:Podcast|Song|Album|Music|Show|Episode)\s+on\s+Spotify.*$/i,
  /\s*[-–—|｜]\s*Spotify\s*$/i,
  /\s+on\s+Spotify\s*$/i,
];

const SPOTIFY_SHELL_TITLE_RE = /^Spotify(?:\s*[–—-]\s*Web\s*Player(?:\s*:\s*Music\s*for\s*everyone)?)?$/i;
const SPOTIFY_LISTEN_PREFIX_SUFFIX_RE =
  /(?:\s*[-–—]\s*(?:Album|Single|EP|Compilation|Playlist|Podcast(?:\s+on\s+Spotify)?)\s+by\s+.*$|\s*\|\s*Listen\s+to\s+(?:the\s+)?(?:Podcast|Music|Album|Song|Show|Episode).*$|\s+on\s+Spotify\s*$)/i;
const SPOTIFY_TITLE_BY_RE =
  /(?:Song(?:,\s*Lyrics,?\s*and\s*Music\s*Video)?|song\s+and\s+lyrics|Album|Single|EP|Compilation)\s+by\s+(.+?)\s*\|\s*Spotify/i;
const MEDIA_KIND_TOKEN_RE = /^(?:Song|Album|Single|EP|Compilation|Track)$/i;
const LEADING_KIND_TOKEN_RE = /^(?:Podcast|Song|Track|Episode)$/i;
const YEAR_PART_RE = /^(1[89]\d{2}|20\d{2}|2100)\.?$/;
const NON_CREATOR_PART_RE = /^(?:\d{4}\.?|\d+\s+songs?\.?)$/i;

export interface SpotifyHtmlDetails {
  title?: string;
  creator?: string;
  albumTitle?: string;
  releaseYear?: number;
  coverUrl?: string;
}

interface ParsedBulletDescription {
  creator?: string;
  albumTitle?: string;
  releaseYear?: number;
}

export function cleanSpotifyTitle(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed || SPOTIFY_SHELL_TITLE_RE.test(collapsed)) return '';

  const hadListenWrapper = SPOTIFY_LISTEN_PREFIX_SUFFIX_RE.test(collapsed);
  let title = collapsed;
  for (const re of SPOTIFY_TITLE_SUFFIXES) {
    title = title.replace(re, '').trim();
  }
  if (hadListenWrapper) {
    title = title.replace(/^Listen\s+to\s+/i, '').trim();
  }
  if (!title || SPOTIFY_SHELL_TITLE_RE.test(title)) return '';
  return stripOuterBookQuotes(text(title));
}

function extractNextDataCover(entity: Record<string, unknown>, baseUrl?: string): string | undefined {
  const visualImages = Array.isArray(asRecord(entity.visualIdentity).image)
    ? (asRecord(entity.visualIdentity).image as unknown[])
    : [];
  const coverSources = Array.isArray(asRecord(entity.coverArt).sources)
    ? (asRecord(entity.coverArt).sources as unknown[])
    : [];
  const candidates = [...coverSources, ...visualImages]
    .map(item => asRecord(item))
    .filter(item => typeof item.url === 'string')
    .sort((a, b) => Number(b.width ?? b.maxWidth ?? 0) - Number(a.width ?? a.maxWidth ?? 0));
  for (const item of candidates) {
    const normalized = normalizeCoverUrl(String(item.url), baseUrl);
    if (normalized) return normalized;
  }
  return undefined;
}

function extractSpotifyNextData(html: string, baseUrl?: string): SpotifyHtmlDetails {
  const match = /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match?.[1]) return {};
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    const dataObj = asRecord(asRecord(asRecord(asRecord(asRecord(parsed).props).pageProps).state).data);
    const entity = asRecord(dataObj.entity);
    if (!Object.keys(entity).length) return {};

    const title = cleanSpotifyTitle(text(entity.name || entity.title)) || undefined;
    const rawArtists = Array.isArray(entity.artists)
      ? (entity.artists as unknown[]).map(item => (typeof item === 'string' ? item : asRecord(item).name))
      : [];
    let entityCreator = creator(rawArtists);
    if (!entityCreator) {
      const entityType = typeof entity.type === 'string' ? entity.type.trim().toLowerCase() : '';
      if (entityType === 'album' || entityType === 'show' || entityType === 'episode') {
        entityCreator = cleanCreatorName(typeof entity.subtitle === 'string' ? entity.subtitle : undefined, 200);
      }
    }

    const releaseObj = asRecord(entity.releaseDate);
    const releaseYear = year(
      releaseObj.isoString || (typeof entity.releaseDate === 'string' ? entity.releaseDate : undefined),
    );
    const coverUrl = extractNextDataCover(entity, baseUrl);

    return {
      ...(title ? { title } : {}),
      ...(entityCreator ? { creator: entityCreator } : {}),
      ...(releaseYear ? { releaseYear } : {}),
      ...(coverUrl ? { coverUrl } : {}),
    };
  } catch (error) {
    console.warn(
      '[catalog-edge] Spotify __NEXT_DATA__ parse failed:',
      error instanceof Error ? error.message : String(error),
    );
    return {};
  }
}

function trimSentencePeriod(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.endsWith('.')) return trimmed;
  if (/(?:\b[A-Z]\.|\b5pb\.)$/i.test(trimmed)) return trimmed;
  return trimmed.replace(/\.+$/, '').trim();
}

function parseSpotifyBulletDescription(rawDesc: string, titleHint?: string): ParsedBulletDescription {
  const trimmed = rawDesc.replace(/\s+/g, ' ').trim();
  if (!trimmed) return {};

  const stripped = trimmed.replace(/^Listen\s+to\s+.+?\s+on\s+Spotify(?:\.|\s*[·•-])\s*(?=\S)/i, '').trim();
  let descCreator: string | undefined;
  let albumTitle: string | undefined;
  let releaseYear: number | undefined;

  if (/[·•]/.test(stripped)) {
    const parts = stripped.split(/\s*[·•]\s*/).map(p => p.trim()).filter(Boolean);
    const kindIdx = parts.findIndex((part, idx) => idx >= 1 && MEDIA_KIND_TOKEN_RE.test(part));

    if (kindIdx >= 1) {
      descCreator = cleanCreatorName(parts[0], 200);
      if (kindIdx === 2 && /^(?:Song|Track)$/i.test(parts[kindIdx]) && titleHint) {
        albumTitle = distinctAlbumTitle(titleHint, parts[1]);
      }
      for (let i = kindIdx + 1; i < parts.length; i += 1) {
        if (YEAR_PART_RE.test(parts[i])) {
          releaseYear = year(parts[i]);
          if (releaseYear) break;
        }
      }
    } else if (parts.length >= 2 && LEADING_KIND_TOKEN_RE.test(parts[0])) {
      if (!NON_CREATOR_PART_RE.test(parts[1])) {
        descCreator = cleanCreatorName(parts[1], 200);
      }
      for (let i = 1; i < parts.length; i += 1) {
        if (YEAR_PART_RE.test(parts[i])) {
          releaseYear = year(parts[i]);
          if (releaseYear) break;
        }
      }
    }
  }

  if (!descCreator) {
    const onSpotifyMatch = /\bListen\s+to\s+.+?\s+by\s+(.+?)\s+on\s+Spotify\b/i.exec(trimmed);
    const genericByMatch = onSpotifyMatch
      ? null
      : /\bListen\s+to\s+.+?\s+by\s+(.+?)(?:\s*[·•|]|\.\s|$)/i.exec(trimmed);
    const rawArtist = onSpotifyMatch?.[1] ?? (genericByMatch?.[1] ? trimSentencePeriod(genericByMatch[1]) : undefined);
    descCreator = cleanCreatorName(rawArtist, 200);
  }

  return {
    ...(descCreator ? { creator: descCreator } : {}),
    ...(albumTitle ? { albumTitle } : {}),
    ...(releaseYear ? { releaseYear } : {}),
  };
}

function extractSpotifyTitleCreator(rawTitle: string): string | undefined {
  const m = SPOTIFY_TITLE_BY_RE.exec(rawTitle);
  return m?.[1] ? cleanCreatorName(m[1], 200) : undefined;
}

export function extractSpotifyHtmlDetails(
  html: string,
  meta: Map<string, string>,
  titleHint?: string,
  baseUrl?: string,
): SpotifyHtmlDetails {
  const nextInfo = extractSpotifyNextData(html, baseUrl);
  const ogTitle = meta.get('og:title') || '';
  const pageTitle = extractTitleTag(html);
  const resolvedTitle = titleHint || cleanSpotifyTitle(ogTitle) || cleanSpotifyTitle(pageTitle) || nextInfo.title;

  const musicianDescriptions = extractMetaTagValues(html, 'music:musician_description');
  const musicianDescCreator = creator(musicianDescriptions);

  const ogParsed = parseSpotifyBulletDescription(
    meta.get('og:description') || meta.get('twitter:description') || '',
    resolvedTitle,
  );
  const descParsed = parseSpotifyBulletDescription(meta.get('description') || '', resolvedTitle);
  const titleCreator = extractSpotifyTitleCreator(pageTitle) || extractSpotifyTitleCreator(ogTitle);

  const resolvedCreator =
    musicianDescCreator
    || nextInfo.creator
    || ogParsed.creator
    || descParsed.creator
    || titleCreator;

  const releaseYear =
    year(meta.get('music:release_date'))
    ?? nextInfo.releaseYear
    ?? ogParsed.releaseYear
    ?? descParsed.releaseYear;

  const albumTitle = ogParsed.albumTitle ?? descParsed.albumTitle;
  const coverUrl = normalizeCoverUrl(meta.get('og:image') || meta.get('twitter:image'), baseUrl) ?? nextInfo.coverUrl;

  return {
    ...(nextInfo.title ? { title: nextInfo.title } : {}),
    ...(resolvedCreator ? { creator: resolvedCreator } : {}),
    ...(albumTitle ? { albumTitle } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
  };
}
