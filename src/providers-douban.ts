import { sanitizeCreatorText } from './shared/creator-sanitize.ts';
import {
  aliases, asRecord, CATALOG_EXTRACTOR_VERSION, cover, id, providerJson,
  RESULTS_PER_PROVIDER, searchUrl, text, year,
  type Candidate, type ProviderInput,
} from './catalog.ts';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DOUBAN_TIMEOUT_MS = 5000;
const DOUBAN_IMAGE_HOSTS = ['.doubanio.com'];
const NON_SUBJECT_TYPES = new Set(['celebrity', 'person', 'author', 'musician', 'artist']);

type DoubanBucket = 'book' | 'film' | 'audio';

interface DoubanEndpointSpec {
  bucket: DoubanBucket;
  subhost: 'book' | 'movie' | 'music';
  mediaType: 'book' | 'film' | 'audio';
  referer: string;
}

const DOUBAN_ENDPOINTS: Record<DoubanBucket, DoubanEndpointSpec> = {
  book: {
    bucket: 'book',
    subhost: 'book',
    mediaType: 'book',
    referer: 'https://book.douban.com/',
  },
  film: {
    bucket: 'film',
    subhost: 'movie',
    mediaType: 'film',
    referer: 'https://movie.douban.com/',
  },
  audio: {
    bucket: 'audio',
    subhost: 'music',
    mediaType: 'audio',
    referer: 'https://music.douban.com/',
  },
};

function upgradeDoubanCoverUrl(rawUrl: string): string {
  return rawUrl
    .replace(/\/view\/subject\/s\/public\//i, '/view/subject/l/public/')
    .replace(/\/spic\//i, '/lpic/');
}

function resolveSubjectId(item: Record<string, unknown>): string {
  const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
  if (rawUrl) {
    const m = /\/subject\/(\d+)(?:\/|[?#]|$)/i.exec(rawUrl);
    if (!m) return '';
    return id(m[1]);
  }
  return id(item.id);
}

function mapSuggestRow(raw: unknown, spec: DoubanEndpointSpec): Candidate | null {
  const item = asRecord(raw);
  const rawType = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
  if (rawType && NON_SUBJECT_TYPES.has(rawType)) return null;

  const externalId = resolveSubjectId(item);
  const title = text(item.title);
  if (!externalId || !title) return null;

  const subTitle = text(item.sub_title);
  const creatorText = sanitizeCreatorText(item.author_name || item.performer, 200);
  const releaseYear = year(item.year);

  const rawPic = cover(item.pic || item.img, DOUBAN_IMAGE_HOSTS);
  const upgradedPic = rawPic ? upgradeDoubanCoverUrl(rawPic) : undefined;
  const coverUrl = upgradedPic || rawPic;
  const coverFallbackUrl = rawPic && upgradedPic && rawPic !== upgradedPic ? rawPic : undefined;

  const altEntries: Array<[undefined, string]> = [[undefined, title]];
  if (subTitle && subTitle.toLowerCase() !== title.toLowerCase()) {
    altEntries.push([undefined, subTitle]);
  }

  let subtype: string | undefined;
  if (spec.mediaType === 'film') {
    subtype = text(item.episode) ? 'tv' : 'movie';
  } else if (spec.mediaType === 'audio') {
    subtype = 'album';
  }

  return {
    namespace: 'douban',
    externalId,
    title,
    altTitles: aliases(altEntries),
    mediaType: spec.mediaType,
    ...(subtype ? { subtype } : {}),
    ...(creatorText ? { creator: creatorText } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    ...(coverFallbackUrl ? { coverFallbackUrl } : {}),
    canonicalUrl: `https://${spec.subhost}.douban.com/subject/${externalId}/`,
    isNsfw: false,
    extractorVersion: CATALOG_EXTRACTOR_VERSION,
  };
}

async function fetchDoubanBucket(
  query: string,
  spec: DoubanEndpointSpec,
  outerSignal: AbortSignal,
): Promise<Candidate[]> {
  const timeoutSignal = typeof AbortSignal.any === 'function'
    ? AbortSignal.any([outerSignal, AbortSignal.timeout(DOUBAN_TIMEOUT_MS)])
    : AbortSignal.timeout(DOUBAN_TIMEOUT_MS);

  const url = searchUrl(`https://${spec.subhost}.douban.com/j/subject_suggest`, { q: query });
  let payload: unknown;
  try {
    payload = await providerJson(url, timeoutSignal, {
      headers: {
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'user-agent': BROWSER_UA,
        referer: spec.referer,
      },
    });
  } catch (error) {
    console.warn(
      `[catalog-edge] douban/${spec.subhost} subject_suggest skipped:`,
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }

  if (!Array.isArray(payload)) return [];
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const row of payload) {
    const candidate = mapSuggestRow(row, spec);
    if (!candidate || seen.has(candidate.externalId)) continue;
    seen.add(candidate.externalId);
    out.push(candidate);
    if (out.length >= RESULTS_PER_PROVIDER) break;
  }
  return out;
}

export async function searchDouban({ query, media, signal }: ProviderInput): Promise<Candidate[]> {
  const q = query.trim();
  if (!q || media === 'game') return [];

  if (media === 'book' || media === 'film' || media === 'audio') {
    return fetchDoubanBucket(q, DOUBAN_ENDPOINTS[media], signal);
  }

  const buckets: DoubanEndpointSpec[] = [
    DOUBAN_ENDPOINTS.book,
    DOUBAN_ENDPOINTS.film,
    DOUBAN_ENDPOINTS.audio,
  ];
  const lists = await Promise.all(buckets.map(spec => fetchDoubanBucket(q, spec, signal)));
  const merged: Candidate[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < RESULTS_PER_PROVIDER && merged.length < RESULTS_PER_PROVIDER; i++) {
    for (const list of lists) {
      const item = list[i];
      if (!item || seen.has(item.externalId) || merged.length >= RESULTS_PER_PROVIDER) continue;
      seen.add(item.externalId);
      merged.push(item);
    }
  }
  return merged;
}
