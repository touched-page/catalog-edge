import {
  aliases, asRecord, cover, creator, inferLocale, localeOf, providerJson, records,
  RESULTS_PER_PROVIDER, rows, searchUrl, stripOuterBookQuotes, text, year,
  type Candidate, type ExtractSourceMeta, type Locale, type ProviderInput, type RawUpstreamCaptureHandler,
} from './catalog.ts';

export const XBOX_IMAGE_HOSTS = [
  'store-images.s-microsoft.com',
  'store-images.microsoft.com',
  'images-eds-ssl.xboxlive.com',
  'images-eds.xboxlive.com',
  '.xboxlive.com',
];

const BIGID_RE = /^[A-Z0-9]{12}$/i;
const DC_PRODUCTS_URL = 'https://displaycatalog.mp.microsoft.com/v7.0/products';
const DC_GAME_SEARCH_URL = 'https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/Games/products';
const APPS_SEARCH_URL = 'https://apps.microsoft.com/api/products/search';

const NON_GAME_CATEGORY_RE =
  /^(?:add-?ons?|dlc|加载项|附加元件|追加コンテンツ|アドオン|추가\s*기능|애드온|utilities|productivity|developer\s*tools|entertainment|photo\s*&\s*video|music|lifestyle|business|education|social|books\s*&\s*reference)$/i;
const NON_GAME_TITLE_SUFFIX_RE =
  /(?:[(（\[【](?:dlc|add-?on)[)）\]】]|[\s\-–—:](?:add-?on|dlc|season\s*pass|expansion\s*pass|car\s*pass|welcome\s*pack)|(?:车辆通行证|欢迎包))$/iu;

interface XboxMarketConfig {
  market: string;
  dcLang: string;
  gl: string;
  hl: string;
  locale: Locale;
}

const MARKET_BY_LOCALE: Record<Locale, XboxMarketConfig> = {
  'zh-CN': { market: 'US', dcLang: 'zh-CN,en-US', gl: 'US', hl: 'zh-cn', locale: 'zh-CN' },
  'zh-TW': { market: 'TW', dcLang: 'zh-TW,zh-CN,en-US', gl: 'TW', hl: 'zh-tw', locale: 'zh-TW' },
  ja: { market: 'JP', dcLang: 'ja-JP,en-US', gl: 'JP', hl: 'ja-jp', locale: 'ja' },
  ko: { market: 'KR', dcLang: 'ko-KR,en-US', gl: 'KR', hl: 'ko-kr', locale: 'ko' },
  en: { market: 'US', dcLang: 'en-US', gl: 'US', hl: 'en-us', locale: 'en' },
};

export function normalizeXboxBigId(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return BIGID_RE.test(s) ? s.toUpperCase() : '';
}

export function xboxCanonicalUrl(bigId: string): string {
  return `https://www.xbox.com/games/store/_/${bigId}`;
}

function cleanXboxTitle(raw: unknown): string {
  return stripOuterBookQuotes(text(raw));
}

function xboxReleaseYear(raw: unknown): number | undefined {
  const parsed = year(raw);
  if (parsed === undefined) return undefined;
  return parsed > new Date().getUTCFullYear() + 5 ? undefined : parsed;
}

function xboxTitleLocale(title: string, explicitLang: unknown, fallbackLocale: Locale): Locale {
  const parsed = localeOf(explicitLang);
  if (parsed) return parsed;
  const inferred = inferLocale(title);
  if (inferred === 'zh-CN' && fallbackLocale === 'zh-TW') return 'zh-TW';
  return inferred;
}

function pickXboxMarketConfig(query: string, viewerLocale: Locale): XboxMarketConfig {
  if (/[\u3040-\u30ff\uff66-\uff9f]/u.test(query)) return MARKET_BY_LOCALE.ja;
  if (/\p{Script=Hangul}/u.test(query)) return MARKET_BY_LOCALE.ko;
  if (/\p{Script=Han}/u.test(query)) {
    return viewerLocale === 'zh-TW' ? MARKET_BY_LOCALE['zh-TW'] : MARKET_BY_LOCALE['zh-CN'];
  }
  return MARKET_BY_LOCALE[viewerLocale];
}

function pickRankedCovers(
  entries: Array<{ purpose: string; url: string; area: number }>,
): { coverUrl?: string; coverFallbackUrl?: string } {
  let bestPoster: { url: string; area: number } | undefined;
  let bestKeyArt: { url: string; area: number } | undefined;
  let bestBoxArt: { url: string; area: number } | undefined;

  for (const entry of entries) {
    if (entry.purpose === 'poster') {
      if (!bestPoster || entry.area > bestPoster.area) bestPoster = entry;
    } else if (entry.purpose === 'brandedkeyart') {
      if (!bestKeyArt || entry.area > bestKeyArt.area) bestKeyArt = entry;
    } else if (entry.purpose === 'boxart') {
      if (!bestBoxArt || entry.area > bestBoxArt.area) bestBoxArt = entry;
    }
  }

  const ordered: string[] = [];
  for (const cand of [bestPoster?.url, bestKeyArt?.url, bestBoxArt?.url]) {
    if (cand && !ordered.includes(cand)) ordered.push(cand);
  }
  return {
    ...(ordered[0] ? { coverUrl: ordered[0] } : {}),
    ...(ordered[1] ? { coverFallbackUrl: ordered[1] } : {}),
  };
}

function selectDisplayCatalogCovers(rawImages: unknown): { coverUrl?: string; coverFallbackUrl?: string } {
  const entries: Array<{ purpose: string; url: string; area: number }> = [];
  for (const img of records(rawImages)) {
    const purpose = text(img.ImagePurpose ?? img.imageType).toLowerCase();
    if (purpose !== 'poster' && purpose !== 'brandedkeyart' && purpose !== 'boxart') continue;
    const normalized = cover(img.Uri ?? img.Url ?? img.url, XBOX_IMAGE_HOSTS);
    if (!normalized) continue;
    const w = Number(img.Width ?? img.width) || 0;
    const h = Number(img.Height ?? img.height) || 0;
    entries.push({ purpose, url: normalized, area: w > 0 && h > 0 ? w * h : 0 });
  }
  return pickRankedCovers(entries);
}

function selectAppsStoreCovers(item: Record<string, unknown>): { coverUrl?: string; coverFallbackUrl?: string } {
  const entries: Array<{ purpose: string; url: string; area: number }> = [];
  for (const img of records(item.images)) {
    const purpose = text(img.imageType ?? img.ImagePurpose).toLowerCase();
    if (purpose !== 'poster' && purpose !== 'brandedkeyart' && purpose !== 'boxart') continue;
    const normalized = cover(img.url ?? img.Uri, XBOX_IMAGE_HOSTS);
    if (!normalized) continue;
    const w = Number(img.width ?? img.Width) || 0;
    const h = Number(img.height ?? img.Height) || 0;
    entries.push({ purpose, url: normalized, area: w > 0 && h > 0 ? w * h : 0 });
  }
  const directPoster = cover(item.posterArtUrl, XBOX_IMAGE_HOSTS);
  if (directPoster) entries.push({ purpose: 'poster', url: directPoster, area: 1 });
  const directBox = cover(item.boxArtUrl, XBOX_IMAGE_HOSTS);
  if (directBox) entries.push({ purpose: 'boxart', url: directBox, area: 1 });
  return pickRankedCovers(entries);
}

function isNonGameAppsItem(item: Record<string, unknown>, title: string): boolean {
  if (item.isApplication === true || item.isGame === false) return true;
  if (
    item.isTheme === true ||
    item.isSubscription === true ||
    item.isMovie === true ||
    item.isTvSeries === true ||
    item.isHardware === true
  ) {
    return true;
  }
  const family = text(item.productFamilyName).toLowerCase();
  if (family && family !== 'games') return true;
  const pType = text(item.productType).toLowerCase();
  if (pType && pType !== 'game') return true;
  const tag = text(item.typeTag).toLowerCase();
  if (tag && tag !== 'app' && tag !== 'game') return true;
  if (Array.isArray(item.categories)) {
    for (const cat of item.categories) {
      if (typeof cat === 'string' && NON_GAME_CATEGORY_RE.test(cat.trim())) return true;
    }
  }
  return NON_GAME_TITLE_SUFFIX_RE.test(title);
}

function mapDisplayCatalogCandidate(
  product: Record<string, unknown>,
  fallbackLocale: Locale,
  requireGameKind: boolean,
): Candidate | null {
  if (requireGameKind && text(product.ProductKind).toLowerCase() !== 'game') return null;
  const bigId = normalizeXboxBigId(product.ProductId);
  const lp = records(product.LocalizedProperties)[0];
  if (!bigId || !lp) return null;
  const title = cleanXboxTitle(lp.ProductTitle);
  if (!title) return null;
  const mp = records(product.MarketProperties)[0];
  const creatorName = creator([lp.DeveloperName]) || creator([lp.PublisherName]);
  const releaseYear = xboxReleaseYear(mp?.OriginalReleaseDate);
  const covers = selectDisplayCatalogCovers(lp.Images);
  const titleLocale = xboxTitleLocale(title, lp.Language, fallbackLocale);
  const altTitles = aliases([[titleLocale, title]]);
  return {
    namespace: 'xbox',
    externalId: bigId,
    title,
    ...(altTitles ? { altTitles } : {}),
    mediaType: 'game',
    ...(creatorName ? { creator: creatorName } : {}),
    ...(releaseYear !== undefined ? { releaseYear } : {}),
    ...covers,
    canonicalUrl: xboxCanonicalUrl(bigId),
    isNsfw: false,
  };
}

function mapAppsStoreCandidate(item: Record<string, unknown>, fallbackLocale: Locale): Candidate | null {
  const bigId = normalizeXboxBigId(item.productId ?? item.ProductId);
  const title = cleanXboxTitle(item.title);
  if (!bigId || !title || isNonGameAppsItem(item, title)) return null;
  const creatorName = creator([item.developerName]) || creator([item.publisherName]);
  const releaseYear = xboxReleaseYear(item.releaseDateUtc);
  const covers = selectAppsStoreCovers(item);
  const titleLocale = xboxTitleLocale(title, undefined, fallbackLocale);
  const altTitles = aliases([[titleLocale, title]]);
  return {
    namespace: 'xbox',
    externalId: bigId,
    title,
    ...(altTitles ? { altTitles } : {}),
    mediaType: 'game',
    ...(creatorName ? { creator: creatorName } : {}),
    ...(releaseYear !== undefined ? { releaseYear } : {}),
    ...covers,
    canonicalUrl: xboxCanonicalUrl(bigId),
    isNsfw: false,
  };
}

function mergeAltTitles(primary?: Record<string, string[]>, secondary?: Record<string, string[]>) {
  const entries: Array<[Locale | undefined, string]> = [];
  for (const source of [primary, secondary]) {
    if (!source) continue;
    for (const [loc, list] of Object.entries(source)) {
      const normalized = localeOf(loc);
      for (const title of list) entries.push([normalized, title]);
    }
  }
  return aliases(entries);
}

function mergeXboxCandidates(dc: Candidate, app: Candidate): Candidate {
  const coverUrl = dc.coverUrl || app.coverUrl;
  const coverFallbackUrl =
    dc.coverFallbackUrl ||
    (app.coverUrl && app.coverUrl !== coverUrl ? app.coverUrl : undefined) ||
    (app.coverFallbackUrl && app.coverFallbackUrl !== coverUrl ? app.coverFallbackUrl : undefined);
  const altTitles = mergeAltTitles(dc.altTitles, app.altTitles);
  const releaseYear = dc.releaseYear ?? app.releaseYear;
  const creatorName = dc.creator || app.creator;
  return {
    namespace: 'xbox',
    externalId: dc.externalId,
    title: dc.title,
    ...(altTitles ? { altTitles } : {}),
    mediaType: 'game',
    ...(creatorName ? { creator: creatorName } : {}),
    ...(releaseYear !== undefined ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    ...(coverFallbackUrl ? { coverFallbackUrl } : {}),
    canonicalUrl: dc.canonicalUrl,
    isNsfw: false,
  };
}

export async function searchXbox({ query, locale, signal }: ProviderInput): Promise<Candidate[]> {
  const cfg = pickXboxMarketConfig(query, locale);
  const dcUrl = searchUrl(DC_GAME_SEARCH_URL, {
    query,
    market: cfg.market,
    languages: cfg.dcLang,
    $top: '10',
  });
  const appsUrl = searchUrl(APPS_SEARCH_URL, {
    gl: cfg.gl,
    hl: cfg.hl,
    query,
    mediaType: 'games',
    cursor: '',
  });

  const [dcRes, appsRes] = await Promise.allSettled([
    providerJson(dcUrl, signal),
    providerJson(appsUrl, signal),
  ]);

  if (dcRes.status === 'rejected' && appsRes.status === 'rejected') {
    throw dcRes.reason;
  }
  if (dcRes.status === 'rejected') {
    console.warn('[catalog-edge] Xbox DisplayCatalog search failed:', dcRes.reason instanceof Error ? dcRes.reason.message : String(dcRes.reason));
  }
  if (appsRes.status === 'rejected') {
    console.warn('[catalog-edge] Xbox Apps Store search failed:', appsRes.reason instanceof Error ? appsRes.reason.message : String(appsRes.reason));
  }

  const dcList: Candidate[] = [];
  if (dcRes.status === 'fulfilled') {
    const dcData = asRecord(dcRes.value);
    const products = dcData.Products === undefined ? [] : rows(dcData.Products);
    for (const product of products) {
      const candidate = mapDisplayCatalogCandidate(product, cfg.locale, true);
      if (candidate) dcList.push(candidate);
    }
  }

  const appsList: Candidate[] = [];
  const appsById = new Map<string, Candidate>();
  if (appsRes.status === 'fulfilled') {
    const appsData = asRecord(appsRes.value);
    const rawItems = appsData.productsList ?? appsData.products ?? appsData.items;
    const items = rawItems === undefined ? [] : rows(rawItems);
    for (const item of items) {
      const candidate = mapAppsStoreCandidate(item, cfg.locale);
      if (candidate && !appsById.has(candidate.externalId)) {
        appsById.set(candidate.externalId, candidate);
        appsList.push(candidate);
      }
    }
  }

  const out: Candidate[] = [];
  const seen = new Set<string>();
  const seenTitleYears = new Set<string>();
  const titleYearKey = (cand: Candidate) =>
    `${cand.title.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')}::${cand.releaseYear ?? ''}`;
  for (const dc of dcList) {
    if (out.length >= RESULTS_PER_PROVIDER) return out;
    if (seen.has(dc.externalId)) continue;
    const appMatch = appsById.get(dc.externalId);
    const merged = appMatch ? mergeXboxCandidates(dc, appMatch) : dc;
    const tyKey = titleYearKey(merged);
    if (tyKey !== '::' && seenTitleYears.has(tyKey)) continue;
    seen.add(dc.externalId);
    if (tyKey !== '::') seenTitleYears.add(tyKey);
    out.push(merged);
  }
  for (const app of appsList) {
    if (out.length >= RESULTS_PER_PROVIDER) break;
    if (seen.has(app.externalId)) continue;
    const tyKey = titleYearKey(app);
    if (tyKey !== '::' && seenTitleYears.has(tyKey)) continue;
    seen.add(app.externalId);
    if (tyKey !== '::') seenTitleYears.add(tyKey);
    out.push(app);
  }
  return out;
}

interface Tier1LocalizedHit {
  reqLocale: Locale;
  actualLocale: Locale;
  title: string;
  creatorName?: string;
  releaseYear?: number;
  covers: { coverUrl?: string; coverFallbackUrl?: string };
  rawProduct?: Record<string, unknown>;
  finalUrl?: string;
}

async function fetchDisplayCatalogMarket(
  bigId: string,
  market: string,
  langs: ReadonlyArray<[Locale, string]>,
  signal: AbortSignal,
): Promise<{ hits: Tier1LocalizedHit[]; fulfilledCount: number; firstError?: unknown }> {
  const urls = langs.map(([, dcLang]) => searchUrl(DC_PRODUCTS_URL, { bigIds: bigId, market, languages: dcLang }));
  const settled = await Promise.allSettled(urls.map(u => providerJson(u, signal)));
  const hits: Tier1LocalizedHit[] = [];
  let fulfilledCount = 0;
  let firstError: unknown;

  settled.forEach((res, idx) => {
    const [reqLocale] = langs[idx];
    if (res.status === 'rejected') {
      if (firstError === undefined) firstError = res.reason;
      return;
    }
    fulfilledCount += 1;
    const data = asRecord(res.value);
    const products = data.Products === undefined ? [] : rows(data.Products);
    const product = products.find(p => normalizeXboxBigId(p.ProductId) === bigId) ?? products[0];
    if (!product) return;
    const lp = records(product.LocalizedProperties)[0];
    if (!lp) return;
    const title = cleanXboxTitle(lp.ProductTitle);
    if (!title) return;
    const mp = records(product.MarketProperties)[0];
    hits.push({
      reqLocale,
      actualLocale: xboxTitleLocale(title, lp.Language, reqLocale),
      title,
      creatorName: creator([lp.DeveloperName]) || creator([lp.PublisherName]),
      releaseYear: xboxReleaseYear(mp?.OriginalReleaseDate),
      covers: selectDisplayCatalogCovers(lp.Images),
      rawProduct: product,
      finalUrl: urls[idx].href,
    });
  });

  return { hits, fulfilledCount, firstError };
}

export async function extractXboxTier1(
  s: ExtractSourceMeta,
  locale: Locale,
  signal: AbortSignal,
  onRaw?: RawUpstreamCaptureHandler,
): Promise<Candidate | null> {
  const bigId = normalizeXboxBigId(s.externalId);
  if (!bigId) return null;

  const langs: Array<[Locale, string]> = [
    ['zh-CN', 'zh-CN'],
    ['en', 'en-US'],
    ['ja', 'ja-JP'],
  ];
  if (locale === 'zh-TW') langs.push(['zh-TW', 'zh-TW']);
  else if (locale === 'ko') langs.push(['ko', 'ko-KR']);

  const usResult = await fetchDisplayCatalogMarket(bigId, 'US', langs, signal);
  let hits = usResult.hits;

  if (hits.length === 0) {
    if (usResult.fulfilledCount === 0 && usResult.firstError !== undefined) {
      throw usResult.firstError;
    }
    const jpResult = await fetchDisplayCatalogMarket(bigId, 'JP', langs, signal);
    if (jpResult.hits.length > 0) {
      hits = jpResult.hits;
    } else if (jpResult.fulfilledCount === 0 && jpResult.firstError !== undefined) {
      throw jpResult.firstError;
    }
  }

  if (hits.length === 0) return null;

  const byReqLocale = new Map<Locale, Tier1LocalizedHit>();
  for (const hit of hits) byReqLocale.set(hit.reqLocale, hit);

  const exactHit = byReqLocale.get(locale);
  const primaryHit =
    (exactHit && (locale !== 'zh-TW' || exactHit.actualLocale === 'zh-TW') ? exactHit : undefined) ??
    (locale === 'zh-TW' ? byReqLocale.get('zh-CN') : undefined) ??
    exactHit ??
    byReqLocale.get('en') ??
    hits[0];

  const orderedForMeta = [primaryHit, byReqLocale.get('en'), ...hits].filter(
    (entry): entry is Tier1LocalizedHit => Boolean(entry),
  );
  const creatorName = orderedForMeta.find(h => h.creatorName)?.creatorName;
  const releaseYear = orderedForMeta.find(h => h.releaseYear !== undefined)?.releaseYear;
  const covers = orderedForMeta.find(h => h.covers.coverUrl)?.covers ?? {};
  const altTitles = aliases(hits.map(h => [h.actualLocale, h.title]));

  if (onRaw && primaryHit.rawProduct) {
    onRaw({
      body: JSON.stringify({ Products: [primaryHit.rawProduct] }),
      contentType: 'application/json; charset=utf-8',
      finalUrl: primaryHit.finalUrl ?? xboxCanonicalUrl(bigId),
    });
  }

  return {
    namespace: 'xbox',
    externalId: bigId,
    title: primaryHit.title,
    ...(altTitles ? { altTitles } : {}),
    mediaType: 'game',
    ...(creatorName ? { creator: creatorName } : {}),
    ...(releaseYear !== undefined ? { releaseYear } : {}),
    ...covers,
    canonicalUrl: xboxCanonicalUrl(bigId),
    isNsfw: false,
  };
}
