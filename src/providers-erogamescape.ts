import { sanitizeCreatorText } from './shared/creator-sanitize.ts';
import { findMirrorSearchUrlForNamespace } from './shared/mirror-sources.ts';
import {
  aliases, CATALOG_EXTRACTOR_VERSION, cover, id, providerText, RESULTS_PER_PROVIDER, text, year,
  type Candidate, type ProviderInput,
} from './catalog.ts';
import { decodeEntities, extractTitleTag, stripTags } from './html-utils.ts';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EGS_CANONICAL_PREFIX = 'https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=';
const EGS_VERIFIED_IMAGE_HOSTS = [
  '.dmm.co.jp',
  '.getchu.com',
  '.dlsite.jp',
  '.dlsite.com',
  'erogamescape.dyndns.org',
  'erogamescape.org',
];
const QUERY_SCRIPT_RE = /[A-Za-z0-9\u3040-\u30ff\uff66-\uff9f\p{Script=Han}]/u;
const HAS_GAME_LINK_RE = /\bhref=["'](?:[^"']*\/)?game\.php\?[^"']*\bgame=\d+/i;
const HAS_BRAND_LINK_RE = /\bhref=["'](?:[^"']*\/)?brand\.php\?[^"']*\bbrand=\d+/i;
const ZERO_RESULT_RE = /該当する(?:ゲーム|データ)がありません/;
const GAME_LINK_RE = /<a\b[^>]*\bhref=["'](?:[^"']*\/)?game\.php\?[^"']*\bgame=(\d+)(?=[&#"'\s]|$)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
const BRAND_LINK_RE = /<a\b[^>]*\bhref=["'](?:[^"']*\/)?brand\.php\?[^"']*\bbrand=\d+[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
const SELLDAY_DATE_RE = /\b(19\d{2}|20\d{2}|21\d{2})-\d{2}-\d{2}\b/;
const DATA_COUNT_TD_RE = /<td\b[^>]*>\s*(\d+)\s*<\/td>/gi;

export function shouldQueryErogamescape(query: string): boolean {
  const q = query.trim();
  return q.length > 0 && QUERY_SCRIPT_RE.test(q);
}

function extractResultContainer(html: string): string {
  const startMatch = /<div\b[^>]*\bid=["']result["'][^>]*>/i.exec(html);
  if (!startMatch) return html;
  const startIdx = startMatch.index + startMatch[0].length;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = startIdx;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth--;
      if (depth === 0) return html.slice(startIdx, match.index);
    } else if (!match[0].endsWith('/>')) {
      depth++;
    }
  }
  return html.slice(startIdx);
}

function extractRowCoverUrl(row: string): string | undefined {
  for (const imgMatch of row.matchAll(/<img\b([^>]*)>/gi)) {
    const srcMatch = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(imgMatch[1]);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
    if (!rawSrc) continue;
    const verified = cover(decodeEntities(rawSrc), EGS_VERIFIED_IMAGE_HOSTS);
    if (verified) return verified;
  }
  return undefined;
}

export async function searchErogamescape({ query, signal }: ProviderInput): Promise<Candidate[]> {
  if (!shouldQueryErogamescape(query)) return [];
  const searchUrl = findMirrorSearchUrlForNamespace('erogamescape', query);
  if (!searchUrl) return [];

  const timeoutSignal = typeof AbortSignal.any === 'function'
    ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
    : AbortSignal.timeout(6000);

  const html = await providerText(
    searchUrl,
    timeoutSignal,
    { headers: { 'user-agent': BROWSER_UA, 'accept-language': 'ja,en;q=0.8' } },
    { maxBytes: 1536 * 1024 },
  );

  if (!/検索結果/.test(extractTitleTag(html))) {
    throw new Error('mirror_verification_failed');
  }
  if (!HAS_GAME_LINK_RE.test(html) || !HAS_BRAND_LINK_RE.test(html)) {
    if (ZERO_RESULT_RE.test(html)) return [];
    throw new Error('mirror_verification_failed');
  }

  const scope = extractResultContainer(html);
  const parsed: Array<{ candidate: Candidate; dataCount: number; index: number }> = [];
  const seen = new Set<string>();

  for (const rowMatch of scope.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1];
    let externalId = '';
    let title = '';
    for (const gm of row.matchAll(GAME_LINK_RE)) {
      const candidateId = id(gm[1]);
      const candidateTitle = text(stripTags(gm[2]));
      if (candidateId && candidateTitle) {
        externalId = candidateId;
        title = candidateTitle;
        break;
      }
    }
    if (!externalId || !title || seen.has(externalId)) continue;
    seen.add(externalId);

    let creatorName: string | undefined;
    for (const bm of row.matchAll(BRAND_LINK_RE)) {
      const brandText = sanitizeCreatorText(stripTags(bm[1]), 200);
      if (brandText) {
        creatorName = brandText;
        break;
      }
    }

    const dateMatch = SELLDAY_DATE_RE.exec(row);
    const releaseYear = dateMatch ? year(dateMatch[1]) : undefined;
    const coverUrl = extractRowCoverUrl(row);

    let dataCount = 0;
    for (const tdMatch of row.matchAll(DATA_COUNT_TD_RE)) {
      const count = Number(tdMatch[1]);
      if (Number.isSafeInteger(count)) dataCount = count;
    }

    parsed.push({
      dataCount,
      index: parsed.length,
      candidate: {
        namespace: 'erogamescape',
        externalId,
        title,
        altTitles: aliases([['ja', title]]),
        mediaType: 'game',
        subtype: 'visual_novel',
        ...(creatorName ? { creator: creatorName } : {}),
        ...(releaseYear ? { releaseYear } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        canonicalUrl: `${EGS_CANONICAL_PREFIX}${externalId}`,
        isNsfw: true,
        extractorVersion: CATALOG_EXTRACTOR_VERSION,
      },
    });
  }

  parsed.sort((a, b) => (b.dataCount - a.dataCount) || (a.index - b.index));
  return parsed.slice(0, RESULTS_PER_PROVIDER).map(entry => entry.candidate);
}
