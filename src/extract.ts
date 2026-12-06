import { sanitizeCreatorText } from './shared/creator-sanitize.ts';
import {
  findMirrorFallbackForSource,
  findMirrorRuleByHost,
  isKnownMirrorHost,
  matchMirrorSourceUrl,
} from './shared/mirror-sources.ts';
import {
  CATALOG_EXTRACTOR_VERSION, LOCALES, normalizeCandidateTitles, signCandidate, type Candidate, type Env, type ExtractResponse,
  type ExtractSourceMeta, type Locale, type RawUpstreamCapture,
} from './catalog.ts';
import { classifySourceUrl } from './extract-source-map.ts';
import { extractTier1 } from './extract-tier1.ts';
import { BOOK_TIER2_NAMESPACES, extractTier2Books } from './extract-tier2-books.ts';
import { extractGenericHtmlOrRss, extractTier2Media, MEDIA_TIER2_NAMESPACES } from './extract-tier2-media.ts';
import { decodeHtmlBytes, extractTitleTag, normalizeCoverUrl } from './html-utils.ts';
import { detectChallengeBlock, isBlockedTitle, safeFetchBytes, SsrfError, validateExternalUrl } from './ssrf.ts';

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const OK_CACHE_CONTROL = 'public, max-age=10800';
const MAX_POST_BYTES = 4096;
const EROGAMESCAPE_OFFICIAL_TIMEOUT_MS = 3500;
const EROGAMESCAPE_MIRROR_FALLBACK_TIMEOUT_MS = 5500;
const NO_TIER3_FALLBACK_NAMESPACES = new Set(['erogamescape', 'amazon', 'bnf', 'sfacg', 'spotify']);

async function parseExtractInput(request: Request, url: URL): Promise<{ url: string; locale: Locale } | { error: string; status: number }> {
  if (request.method === 'GET') {
    if (url.search.length > 4096) return { error: 'invalid_query', status: 400 };
    const seen = new Set<string>();
    for (const key of url.searchParams.keys()) {
      if ((key !== 'url' && key !== 'locale') || seen.has(key)) return { error: 'invalid_query', status: 400 };
      seen.add(key);
    }
    const rawUrl = url.searchParams.get('url') ?? '';
    const locale = (url.searchParams.get('locale') ?? 'zh-CN') as Locale;
    if (!LOCALES.includes(locale)) return { error: 'invalid_query', status: 400 };
    return { url: rawUrl, locale };
  }

  if (url.search.length > 0) return { error: 'invalid_query', status: 400 };
  const cl = Number(request.headers.get('content-length'));
  if (Number.isFinite(cl) && cl > MAX_POST_BYTES) return { error: 'invalid_payload', status: 400 };

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch (error) {
    console.warn('[catalog-edge] Extract request body read failed:', error instanceof Error ? error.message : String(error));
    return { error: 'invalid_payload', status: 400 };
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_POST_BYTES) return { error: 'invalid_payload', status: 400 };

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody) as unknown;
  } catch (error) {
    console.warn('[catalog-edge] Invalid JSON body on /v1/extract:', error instanceof Error ? error.message : String(error));
    return { error: 'invalid_payload', status: 400 };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'invalid_payload', status: 400 };
  const record = parsed as Record<string, unknown>;
  const rawUrl = typeof record.url === 'string' ? record.url : '';
  const locale = (typeof record.locale === 'string' ? record.locale : 'zh-CN') as Locale;
  if (!LOCALES.includes(locale)) return { error: 'invalid_query', status: 400 };
  return { url: rawUrl, locale };
}

function cacheResult(
  cache: Cache | undefined, ctx: ExecutionContext, keyHref: string, payload: ExtractResponse, maxAgeHeader: string,
): void {
  if (!cache) return;
  const entry = Response.json(payload, { headers: { 'Cache-Control': maxAgeHeader } });
  ctx.waitUntil(cache.put(keyHref, entry).catch(err => {
    console.warn('[catalog-edge] Extract cache write failed:', err instanceof Error ? err.message : String(err));
  }));
}

export async function handleExtractRequest(
  request: Request, env: Env, ctx: ExecutionContext, headers: Headers,
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const parsed = await parseExtractInput(request, reqUrl);
  if ('error' in parsed) {
    return Response.json({ ok: false, status: 'error', reason: parsed.error, cached: false } satisfies ExtractResponse, {
      status: parsed.status, headers,
    });
  }

  const validated = validateExternalUrl(parsed.url);
  if (!validated) {
    return Response.json({ ok: false, status: 'error', reason: 'invalid_url', cached: false } satisfies ExtractResponse, {
      status: 400, headers,
    });
  }

  const initialSource = classifySourceUrl(validated.href);
  const cache = (globalThis.caches as (CacheStorage & { default?: Cache }) | undefined)?.default;
  const cacheKey = new URL('/__catalog-cache/v6/extract', reqUrl.origin);
  cacheKey.search = new URLSearchParams({ url: initialSource.canonicalUrl, locale: parsed.locale }).toString();
  const secret = env.CATALOG_EDGE_HMAC_SECRET?.trim();

  if (cache) {
    try {
      const hit = await cache.match(cacheKey.href);
      if (hit?.ok) {
        const cachedPayload = await hit.json() as ExtractResponse;
        if (cachedPayload.ok) {
          let cleanCached = normalizeCandidateTitles(cachedPayload.candidate);
          if (cleanCached.creator !== undefined) {
            const cleanCreator = sanitizeCreatorText(cleanCached.creator, 200);
            if (cleanCreator) cleanCached = { ...cleanCached, creator: cleanCreator };
            else {
              const { creator: _dropped, ...rest } = cleanCached;
              cleanCached = rest;
            }
          }
          const candidate = secret ? await signCandidate(cleanCached, secret) : cleanCached;
          return Response.json({ ...cachedPayload, candidate, cached: true } satisfies ExtractResponse, { headers });
        }
      }
    } catch (error) {
      console.warn('[catalog-edge] Extract cache read failed:', error instanceof Error ? error.message : String(error));
    }
  }

  let rawCapture: RawUpstreamCapture | null = null;
  let candidate: Candidate | null = await extractTier1(
    initialSource,
    validated.href,
    parsed.locale,
    env,
    AbortSignal.timeout(5000),
    capture => {
      rawCapture = capture;
    },
  );
  let tier: 1 | 2 | 3 = 1;
  let source: ExtractSourceMeta = initialSource;
  let fetchedStatus = 200;
  let fetchedHeaders = new Headers();
  let html = '';

  if (candidate && isBlockedTitle(candidate.title)) candidate = null;

  if (!candidate) {
    rawCapture = null;
    let fetched;
    let usedMirror = false;
    const isQidian = initialSource.namespace === 'qidian' && /^\d+$/.test(initialSource.externalId);
    const mirrorSource = matchMirrorSourceUrl(validated.href);
    const mirrorFallback = findMirrorFallbackForSource(initialSource.namespace, initialSource.externalId);
    const fetchHeaders = isQidian
      ? { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' }
      : undefined;
    try {
      if (initialSource.isMirror && mirrorSource) {
        usedMirror = true;
        fetched = await safeFetchBytes(mirrorSource.mirrorFetchUrl, {
          timeoutMs: 7500, maxBytes: 1_536_000, maxRedirects: 4,
        });
      } else if (mirrorFallback) {
        let shouldFallback = false;
        try {
          fetched = await safeFetchBytes(validated.href, {
            timeoutMs: EROGAMESCAPE_OFFICIAL_TIMEOUT_MS, maxBytes: 1_536_000, maxRedirects: 4,
          });
          if (fetched.status >= 500) {
            console.warn(`[catalog-edge] Official ${initialSource.namespace} returned HTTP ${fetched.status}, falling back to mirror ${mirrorFallback.mirrorHost}`);
            shouldFallback = true;
          }
        } catch (officialError) {
          if (officialError instanceof SsrfError) throw officialError;
          console.warn(`[catalog-edge] Official ${initialSource.namespace} failed, falling back to mirror ${mirrorFallback.mirrorHost}:`, officialError instanceof Error ? officialError.message : String(officialError));
          shouldFallback = true;
        }
        if (shouldFallback) {
          usedMirror = true;
          fetched = await safeFetchBytes(mirrorFallback.mirrorFetchUrl, {
            timeoutMs: EROGAMESCAPE_MIRROR_FALLBACK_TIMEOUT_MS, maxBytes: 1_536_000, maxRedirects: 4,
          });
        }
      } else {
        const isDoubanCanonical = initialSource.namespace === 'douban' && initialSource.canonicalUrl !== validated.href;
        const fetchTarget = isQidian
          ? `https://m.qidian.com/book/${initialSource.externalId}/`
          : isDoubanCanonical
            ? initialSource.canonicalUrl
            : validated.href;
        fetched = await safeFetchBytes(fetchTarget, { timeoutMs: 7500, maxBytes: 1_536_000, maxRedirects: 4, headers: fetchHeaders });
      }
    } catch (error) {
      if (error instanceof SsrfError) {
        const httpStatus = error.code === 'body_too_large' ? 413 : 400;
        return Response.json({ ok: false, status: 'error', source, reason: error.code, cached: false } satisfies ExtractResponse, {
          status: httpStatus, headers,
        });
      }
      console.warn('[catalog-edge] Extract fetch failed:', error instanceof Error ? error.message : String(error));
      const errRes: ExtractResponse = { ok: false, status: 'error', source, reason: 'upstream_fetch_failed', cached: false };
      return Response.json(errRes, { headers });
    }

    if (!fetched) {
      const errRes: ExtractResponse = { ok: false, status: 'error', source, reason: 'upstream_fetch_failed', cached: false };
      return Response.json(errRes, { headers });
    }

    fetchedStatus = fetched.status;
    fetchedHeaders = fetched.headers;
    if (mirrorSource || mirrorFallback) {
      source = usedMirror ? { ...initialSource, isMirror: true } : initialSource;
    } else if (!isQidian && fetched.url !== validated.href) {
      const redirectedSource = classifySourceUrl(fetched.url);
      source = redirectedSource.verified || !initialSource.verified ? redirectedSource : initialSource;
    }

    html = decodeHtmlBytes(fetched.bytes, fetched.headers.get('content-type') ?? '', source.defaultCharset);
    rawCapture = {
      body: html,
      contentType: fetched.headers.get('content-type') || 'text/html; charset=utf-8',
      finalUrl: fetched.url,
    };
    if (fetched.headers.get('cf-mitigated')?.toLowerCase() === 'challenge') {
      const blockedRes: ExtractResponse = { ok: false, status: 'challenge_blocked', source, reason: 'cf_mitigated', cached: false };
      return Response.json(blockedRes, { headers });
    }

    if (fetched.status === 202 && html.trim().length < 4096) {
      const wafRes: ExtractResponse = { ok: false, status: 'challenge_blocked', source, reason: 'http_202_challenge', cached: false };
      return Response.json(wafRes, { headers });
    }

    if (fetched.status === 404 || fetched.status === 410) {
      const nfRes: ExtractResponse = { ok: false, status: 'not_found', source, reason: `upstream_${fetched.status}`, cached: false };
      return Response.json(nfRes, { headers });
    }

    const blockReason = detectChallengeBlock(fetched.status, fetched.headers, html);
    if (blockReason) {
      const snippetTitle = /<title[^>]*>([\s\S]{0,120}?)<\/title>/i.exec(html.slice(0, 16_384))?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
      console.warn(`[catalog-edge] Blocked ${source.namespace} (${fetched.status}, ${blockReason}): ${snippetTitle}`);
      const blockedRes: ExtractResponse = { ok: false, status: 'challenge_blocked', source, reason: blockReason, cached: false };
      return Response.json(blockedRes, { headers });
    }

    if (fetched.status >= 400) {
      const status = (fetched.status === 403 || fetched.status === 412 || fetched.status === 429 || fetched.status === 503) ? 'challenge_blocked' : 'error';
      const httpErrRes: ExtractResponse = { ok: false, status, source, reason: `upstream_http_${fetched.status}`, cached: false };
      return Response.json(httpErrRes, { headers });
    }

    const fetchedMirrorMatch = matchMirrorSourceUrl(fetched.url);
    const fetchedFromMirror = usedMirror || Boolean(fetchedMirrorMatch) || isKnownMirrorHost(fetched.url);
    const requiredMirrorPattern =
      mirrorSource?.requiredTitlePattern
      ?? fetchedMirrorMatch?.requiredTitlePattern
      ?? mirrorFallback?.requiredTitlePattern
      ?? findMirrorRuleByHost(fetched.url)?.requiredTitlePattern;
    if (fetchedFromMirror && requiredMirrorPattern && !requiredMirrorPattern.test(extractTitleTag(html))) {
      console.warn(`[catalog-edge] Mirror verification failed for ${source.namespace}:${source.externalId}`);
      const mirrorErrRes: ExtractResponse = { ok: false, status: 'error', source, reason: 'mirror_verification_failed', cached: false };
      return Response.json(mirrorErrRes, { headers });
    }

    if (BOOK_TIER2_NAMESPACES.has(source.namespace)) {
      candidate = await extractTier2Books(source, html, fetched.url);
      tier = 2;
    } else if (MEDIA_TIER2_NAMESPACES.has(source.namespace)) {
      candidate = extractTier2Media(fetchedFromMirror ? { ...source, isMirror: true } : source, html, fetched.url);
      tier = 2;
    }
    if (!candidate && !fetchedFromMirror && !NO_TIER3_FALLBACK_NAMESPACES.has(source.namespace)) {
      candidate = extractGenericHtmlOrRss(html, fetched.url, fetched.headers.get('content-type') ?? '', source);
      tier = 3;
    }
    if (!candidate && source.namespace === 'amazon') {
      const amzRes: ExtractResponse = { ok: false, status: 'challenge_blocked', source, reason: 'amazon_shell_page', cached: false };
      return Response.json(amzRes, { headers });
    }
    if (!candidate && source.namespace === 'bnf') {
      const isBnfErrPage = /\/error\d+\.do(?:$|[?#])/i.test(fetched.url) || /<h1\b[^>]*>\s*ERREUR\s*\d+/i.test(html);
      const bnfRes: ExtractResponse = isBnfErrPage
        ? { ok: false, status: 'not_found', source, reason: 'bnf_error_page', cached: false }
        : { ok: false, status: 'challenge_blocked', source, reason: 'bnf_shell_page', cached: false };
      return Response.json(bnfRes, { headers });
    }
  }

  if (!candidate || !candidate.title.trim()) {
    const emptyRes: ExtractResponse = { ok: false, status: 'error', source, reason: 'metadata_not_found', cached: false };
    return Response.json(emptyRes, { headers });
  }

  const finalBlock = isBlockedTitle(candidate.title, fetchedStatus)
    ? 'blocked_title'
    : detectChallengeBlock(fetchedStatus, fetchedHeaders, html, candidate.title);
  if (finalBlock) {
    const blockedRes: ExtractResponse = { ok: false, status: 'challenge_blocked', source, reason: finalBlock, cached: false };
    return Response.json(blockedRes, { headers });
  }

  if (candidate.namespace === 'podcast_rss') {
    source = {
      namespace: 'podcast_rss', externalId: candidate.externalId, url: candidate.canonicalUrl, canonicalUrl: candidate.canonicalUrl,
      verified: false, mediaTypeHint: 'audio', subtypeHint: 'podcast',
    };
  }
  candidate = normalizeCandidateTitles(candidate);
  if (candidate.creator !== undefined) {
    const cleanCreator = sanitizeCreatorText(candidate.creator, 200);
    if (cleanCreator) candidate = { ...candidate, creator: cleanCreator };
    else {
      const { creator: _dropped, ...rest } = candidate;
      candidate = rest;
    }
  }
  if (source.isAdultNamespace) candidate.isNsfw = true;
  if (candidate.coverUrl) candidate.coverUrl = normalizeCoverUrl(candidate.coverUrl);
  if (candidate.coverFallbackUrl) candidate.coverFallbackUrl = normalizeCoverUrl(candidate.coverFallbackUrl);
  candidate.extractorVersion = CATALOG_EXTRACTOR_VERSION;


  const unsignedRes: ExtractResponse = { ok: true, status: 'ok', candidate, source, tier, cached: false };
  cacheResult(cache, ctx, cacheKey.href, unsignedRes, OK_CACHE_CONTROL);
  const signedCandidate = secret ? await signCandidate(candidate, secret) : candidate;
  return Response.json({ ...unsignedRes, candidate: signedCandidate } satisfies ExtractResponse, { headers });
}
