import { sanitizeCreatorText } from './shared/creator-sanitize.ts';
import {
  normalizeKnownHdCoverUrl,
  upgradeNaverSeriesCoverUrl,
  upgradeWeReadCoverUrl,
} from './shared/media-policy.ts';
import {
  aliases, asRecord, cover, id, providerJson, providerText, records,
  RESULTS_PER_PROVIDER, searchUrl, text, year,
  type Candidate, type KeylessProviderEntry, type ProviderInput,
} from './catalog.ts';
import { decodeEntities, stripTags } from './html-utils.ts';

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const RESULT_CAP_STR = String(RESULTS_PER_PROVIDER);

function normalizeQidianText(value: string): string {
  return value.replace(/[\p{P}\p{S}\s]+/gu, '').toLowerCase();
}

export function isRelevantQidianRecord(query: string, bName: string, bAuth: string): boolean {
  const normQuery = normalizeQidianText(query);
  const normTitle = normalizeQidianText(bName);
  const normAuthor = normalizeQidianText(bAuth);
  if (!normQuery || !normTitle) return false;
  if (normTitle.includes(normQuery) || (normTitle.length >= 2 && normQuery.includes(normTitle))) return true;
  if (normAuthor && (normAuthor === normQuery || (normQuery.length >= 2 && normAuthor.includes(normQuery)))) return true;
  if (normQuery.length >= 4) {
    const uniqueQueryChars = [...new Set(Array.from(normQuery))];
    const titleChars = new Set(Array.from(normTitle));
    let matched = 0;
    for (const ch of uniqueQueryChars) {
      if (titleChars.has(ch)) matched++;
    }
    return matched / uniqueQueryChars.length >= 0.7;
  }
  return false;
}

async function weread({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson(
    searchUrl('https://weread.qq.com/web/search/global', { keyword: query }),
    signal,
    { headers: { 'user-agent': DESKTOP_UA } },
  ));
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const entry of records(data.books)) {
    if (out.length >= RESULTS_PER_PROVIDER) break;
    const info = asRecord(entry.bookInfo);
    const readerHash = typeof info.readerLink === 'string'
      ? /\/web\/reader\/([A-Za-z0-9_-]+)/.exec(info.readerLink)?.[1]
      : undefined;
    const deepHash = typeof info.deepLink === 'string'
      ? /[?&]v=([A-Za-z0-9_-]+)/.exec(info.deepLink)?.[1]
      : undefined;
    const externalId = id(readerHash ?? deepHash, /^[A-Za-z0-9_-]+$/);
    const title = text(info.title);
    const authorName = text(info.author, 200);
    if (!externalId || !title || seen.has(externalId)) continue;
    if (!isRelevantQidianRecord(query, title, authorName)) continue;
    seen.add(externalId);
    const creatorName = sanitizeCreatorText(authorName, 200);
    const rawCover = cover(info.cover, ['.myqcloud.com', '.weread.qq.com', '.qpic.cn']);
    const hiCover = rawCover ? upgradeWeReadCoverUrl(rawCover) : undefined;
    out.push({
      namespace: 'weread',
      externalId,
      title,
      altTitles: aliases([['zh-CN', title]]),
      mediaType: 'book',
      creator: creatorName,
      releaseYear: year(info.publishTime),
      coverUrl: hiCover || rawCover,
      coverFallbackUrl: hiCover && hiCover !== rawCover ? rawCover : undefined,
      canonicalUrl: `https://weread.qq.com/web/bookDetail/${externalId}`,
      isNsfw: false,
    });
  }
  return out;
}

async function qidian({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const html = await providerText(
    `https://m.qidian.com/soushu/${encodeURIComponent(query)}.html`,
    signal,
    { headers: { 'user-agent': MOBILE_IPHONE_UA, 'accept-language': 'zh-CN,zh;q=0.9' } },
  );
  const match = /<script\b[^>]*\bid=["']vite-plugin-ssr_pageContext["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match) throw new Error('upstream_qidian_unparsed');
  const parsed = JSON.parse(match[1]) as unknown;
  const pageData = asRecord(asRecord(asRecord(asRecord(parsed).pageContext).pageProps).pageData);
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const rec of records(asRecord(pageData.bookInfo).records)) {
    if (out.length >= RESULTS_PER_PROVIDER) break;
    const externalId = id(rec.bid);
    const title = text(rec.bName);
    const authorName = text(rec.bAuth, 200);
    if (!externalId || !title || seen.has(externalId)) continue;
    if (!isRelevantQidianRecord(query, title, authorName)) continue;
    seen.add(externalId);
    const creatorName = sanitizeCreatorText(authorName, 200);
    const rawCover = cover(rec.imgUrl, ['.yuewen.com', '.qidian.com', '.qpic.cn']);
    const hiCover = rawCover ? normalizeKnownHdCoverUrl(rawCover) : undefined;
    out.push({
      namespace: 'qidian',
      externalId,
      title,
      altTitles: aliases([['zh-CN', title]]),
      mediaType: 'book',
      subtype: 'web_novel',
      creator: creatorName,
      coverUrl: hiCover || rawCover,
      coverFallbackUrl: hiCover && hiCover !== rawCover ? rawCover : undefined,
      canonicalUrl: `https://book.qidian.com/info/${externalId}/`,
      isNsfw: false,
    });
  }
  return out;
}

async function naverseries({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const html = await providerText(
    searchUrl('https://series.naver.com/search/search.series', { t: 'all', q: query }),
    signal,
    { headers: { 'user-agent': DESKTOP_UA } },
  );
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const ulMatch of html.matchAll(/<ul\b[^>]*class=["'][^"']*\blst_list\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/gi)) {
    for (const liMatch of ulMatch[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      if (out.length >= RESULTS_PER_PROVIDER) return out;
      const li = liMatch[1];
      const linkMatch = /href=["'](?:https?:\/\/series\.naver\.com)?\/(novel|comic)\/detail\.series\?[^"']*?\bproductNo=(\d+)/i.exec(li);
      const kind = linkMatch?.[1]?.toLowerCase() === 'comic' ? 'comic' : linkMatch?.[1] ? 'novel' : '';
      const externalId = id(linkMatch?.[2]);
      if (!kind || !externalId || seen.has(externalId)) continue;

      const h3Title = /<h3[^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(li)?.[1];
      const imgAlt = /<img\b[^>]*\balt=["']([^"']+)["']/i.exec(li)?.[1];
      const rawTitle = (h3Title ? stripTags(h3Title) : '') || (imgAlt ? decodeEntities(imgAlt) : '');
      const title = text(rawTitle.replace(/\s*\(총\s*\d+[화권회](?:\/[^)]*)?\)\s*$/u, ''));
      if (!title) continue;

      seen.add(externalId);
      const authorHtml = /<span\b[^>]*class=["'][^"']*\bauthor\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(li)?.[1];
      const creatorName = authorHtml ? sanitizeCreatorText(stripTags(authorHtml), 200) : undefined;
      const releaseYear = year(/\b(19\d{2}|20\d{2})\.\d{2}\.\d{2}\.?/.exec(li)?.[1]);
      const isNsfw = /<em\b[^>]*class=["'][^"']*\bn19\b|19금|19over_book/i.test(li);

      let rawCover: string | undefined;
      for (const imgMatch of li.matchAll(/<img\b([^>]*)>/gi)) {
        const src = /(?:^|\s)src=["']([^"']+)["']/i.exec(imgMatch[1])?.[1];
        if (!src) continue;
        const decoded = decodeEntities(src);
        if (/noimg_book|19over_book/i.test(decoded)) continue;
        rawCover = cover(decoded, ['.pstatic.net']);
        if (rawCover) break;
      }
      const hiCover = rawCover ? upgradeNaverSeriesCoverUrl(rawCover) : undefined;
      out.push({
        namespace: 'naverseries',
        externalId,
        title,
        altTitles: aliases([['ko', title]]),
        mediaType: 'book',
        subtype: kind === 'comic' ? 'comic' : 'web_novel',
        creator: creatorName,
        releaseYear,
        coverUrl: hiCover || rawCover,
        coverFallbackUrl: hiCover && hiCover !== rawCover ? rawCover : undefined,
        canonicalUrl: `https://series.naver.com/${kind}/detail.series?productNo=${externalId}`,
        isNsfw,
      });
    }
  }
  return out;
}

async function novelpia({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const data = asRecord(await providerJson(
    searchUrl('https://novelpia.com/proc/novel', {
      cmd: 'novel_search',
      search_type: 'all',
      search_val: query,
      page: '1',
      rows: RESULT_CAP_STR,
      sort_col: 'last_viewdate',
    }),
    signal,
    {
      headers: {
        'user-agent': DESKTOP_UA,
        'x-requested-with': 'XMLHttpRequest',
        referer: 'https://novelpia.com/',
      },
    },
  ));
  if (Number(data.status) !== 200) throw new Error('upstream_novelpia_status');
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const item of records(data.list)) {
    if (out.length >= RESULTS_PER_PROVIDER) break;
    const externalId = id(item.novel_no);
    const title = text(item.novel_name);
    if (!externalId || !title || seen.has(externalId)) continue;
    seen.add(externalId);
    const rawImg = typeof item.novel_img_all === 'string' && item.novel_img_all.trim()
      ? item.novel_img_all.trim()
      : (typeof item.novel_thumb_all === 'string' ? item.novel_thumb_all.trim() : '');
    const prefixedImg = rawImg.startsWith('/') && !rawImg.startsWith('//')
      ? `https://images.novelpia.com${rawImg}`
      : rawImg;
    const rawCover = cover(item.cover_url, ['novelpia.com', '.novelpia.com'])
      ?? cover(prefixedImg, ['novelpia.com', '.novelpia.com']);
    const hiCover = rawCover ? normalizeKnownHdCoverUrl(rawCover) : undefined;
    const isNsfw = Number(item.novel_age ?? 0) >= 19
      || Number(item.is_adult_achievement ?? 0) === 1
      || (Array.isArray(item.novel_genre_arr) && item.novel_genre_arr.some(g => /성인|19금/u.test(String(g))));
    out.push({
      namespace: 'novelpia',
      externalId,
      title,
      altTitles: aliases([['ko', title]]),
      mediaType: 'book',
      subtype: 'web_novel',
      creator: sanitizeCreatorText(item.writer_nick, 200),
      releaseYear: year(item.start_date || item.reg_date),
      coverUrl: hiCover || rawCover,
      coverFallbackUrl: hiCover && hiCover !== rawCover ? rawCover : undefined,
      canonicalUrl: `https://novelpia.com/novel/${externalId}`,
      isNsfw,
    });
  }
  return out;
}

async function bookwalker({ query, signal }: ProviderInput): Promise<Candidate[]> {
  const html = await providerText(
    searchUrl('https://bookwalker.jp/search/', { word: query, order: 'score' }),
    signal,
    { headers: { 'user-agent': DESKTOP_UA } },
    { maxBytes: 1536 * 1024, allow404Empty: true },
  );
  if (!html) return [];
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const cardMatch of html.matchAll(/<article\b[^>]*class=["'][^"']*\bt-c-tile-card\b[^"']*["'][^>]*>[\s\S]*?<\/article>/gi)) {
    if (out.length >= RESULTS_PER_PROVIDER) break;
    const card = cardMatch[0];
    const seriesId = id(/\bdata-series-id=["'](\d+)["']/i.exec(card)?.[1]);
    const deId = id(
      /\bhref=["'](?:https:\/\/bookwalker\.jp)?\/(de[a-z0-9-]+)(?:\/|["'?#])/i.exec(card)?.[1]?.toLowerCase(),
      /^de[a-z0-9-]+$/,
    );
    const externalId = seriesId ? `series/${seriesId}` : deId;
    if (!externalId || seen.has(externalId)) continue;
    const titleHtml = /<h3[^>]*class=["'][^"']*t-o-heading-book-title[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(card)?.[1];
    const title = titleHtml ? text(stripTags(titleHtml)) : '';
    if (!title) continue;
    seen.add(externalId);

    const authorHtml = /<p\b[^>]*class=["'][^"']*t-c-tile-card__info\s+--author[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(card)?.[1];
    const rawAuthor = authorHtml ? stripTags(authorHtml) : '';
    const creatorName = sanitizeCreatorText(rawAuthor.replace(/^(?:著|作|原作|著者)[：:]\s*/, '').replace(/\s+他$/, ''), 200);

    let subtype: string | undefined;
    for (const genreMatch of card.matchAll(/<li\b[^>]*class=["'][^"']*\bt-o-genre-label\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)) {
      const label = stripTags(genreMatch[1]);
      if (/マンガ|漫画|コミック/.test(label)) { subtype = 'comic'; break; }
      if (/ラノベ|ライトノベル|新文芸/.test(label)) { subtype = 'light_novel'; break; }
    }

    const lazySrc = /(?:^|\s)data-lazy-src=["']([^"']+)["']/i.exec(card)?.[1];
    let coverUrl = lazySrc && !/img_loading_dummy|\/bws\/assets\/|\.svg(?:[?#]|$)/i.test(lazySrc)
      ? cover(decodeEntities(lazySrc), ['.bookwalker.jp'])
      : undefined;
    if (!coverUrl) {
      for (const srcMatch of card.matchAll(/(?:^|\s)src=["']([^"']+)["']/gi)) {
        if (/img_loading_dummy|\/bws\/assets\/|\.svg(?:[?#]|$)/i.test(srcMatch[1])) continue;
        coverUrl = cover(decodeEntities(srcMatch[1]), ['rimg.bookwalker.jp', 'c.bookwalker.jp']);
        if (coverUrl) break;
      }
    }

    out.push({
      namespace: 'bookwalker',
      externalId,
      title,
      altTitles: aliases([['ja', title]]),
      mediaType: 'book',
      ...(subtype ? { subtype } : {}),
      ...(creatorName ? { creator: creatorName } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      canonicalUrl: seriesId ? `https://bookwalker.jp/series/${seriesId}` : `https://bookwalker.jp/${deId}`,
      isNsfw: /r18\.bookwalker\.jp|成人向け|アダルト/i.test(card),
    });
  }
  return out;
}

export const CJK_BOOK_PROVIDERS: Record<
  'weread' | 'qidian' | 'naverseries' | 'novelpia' | 'bookwalker',
  KeylessProviderEntry
> = {
  weread: { media: 'book', search: weread },
  qidian: { media: 'book', search: qidian },
  naverseries: { media: 'book', search: naverseries },
  novelpia: { media: 'book', search: novelpia },
  bookwalker: { media: 'book', search: bookwalker },
};
