import { normalizeKnownHdCoverUrl } from './shared/media-policy.ts';
import {
  aliases, asRecord, creator, inferLocale, providerJson, text, year,
  type Candidate, type ExtractSourceMeta,
} from './catalog.ts';
import {
  cleanCreatorName, cleanTitle, extractJsonLdObjects, extractMetaTags, extractTitleTag,
  firstHtmlAttr, firstHtmlText, jsonLdImage, jsonLdNames, normalizeCoverUrl,
  pickJsonLd, stripTags,
} from './html-utils.ts';

export const BOOK_TIER2_NAMESPACES = new Set([
  'qidian', 'fanqie', 'weread', 'jjwxc', 'ciweimao', 'sfacg', 'wenku8', 'gongzicp',
  'books_tw', 'readmoo', 'ypshuo', 'douban', 'kakuyomu', 'bookwalker',
  'kadokawa', 'dengekibunko', 'mfbunkoj', 'gabunko', 'fantasiabunko',
  'sneakerbunko', 'gagagabunko', 'overlap', 'dashx', 'ndl', 'hameln', 'alphapolis',
  'novelpia', 'munpia', 'kakaopage', 'naverseries', 'ridibooks', 'novelupdates',
  'ao3', 'goodreads', 'storygraph', 'worldcat', 'bnf', 'bibliotek_dk', 'bookwyrm',
  'royalroad', 'amazon', 'googlebooks', 'openlibrary', 'ranobedb', 'syosetsu', 'mangaupdates',
]);

const SUFFIX_CLEANUPS: Record<string, RegExp[]> = {
  qidian: [/_起点中文网.*$/, /-起点中文网.*$/, /_小说.*$/],
  fanqie: [/完整版在线免费阅读.*$/, /_番茄小说.*$/, /-番茄小说.*$/, /_最新章节.*$/],
  weread: [/[-_]\s*微信读书.*$/],
  jjwxc: [/_晋江文学城.*$/, /_【.*?】.*$/],
  ciweimao: [/最新章节(?:\([^)]*\))?.*$/, /无弹窗.*$/, /[-_]\s*(?:刺猬猫|欢乐书客).*$/],
  sfacg: [/\s*-\s*小说全文阅读.*$/, /[-_]\s*SF轻小说.*$/i],
  wenku8: [/\s*-\s*轻小说文库.*$/, /\s*-\s*轻小说.*$/],
  gongzicp: [/[-_]\s*长佩.*$/],
  books_tw: [/\s*[-|｜]\s*博客來.*$/],
  readmoo: [/\s*[-|｜]\s*Readmoo.*$/i],
  ypshuo: [/_小说评分与书评.*$/, /[-_|｜]\s*(?:阅评说|閱評說).*$/],
  douban: [/\s*\(豆瓣\)\s*$/],
  kakuyomu: [/\s*-\s*カクヨム.*$/],
  bookwalker: [/線上看.*$/, /\s*[-｜|]\s*BOOK☆WALKER.*$/i, /\s*｜電子書籍.*$/, /\s*\|.*$/],
  hameln: [/\s*-\s*ハーメルン.*$/],
  alphapolis: [/\s*\|\s*アルファポリス.*$/],
  novelpia: [/^노벨피아\s*-\s*웹소설로 꿈꾸는 세상!\s*-\s*/, /\s*-\s*노벨피아.*$/],
  munpia: [/\s*-\s*문피아.*$/],
  kakaopage: [/\s*[-|]\s*카카오페이지.*$/],
  naverseries: [/\s*:\s*네이버\s*시리즈.*$/],
  ridibooks: [/\s*-\s*리디.*$/],
  novelupdates: [/\s*-\s*Novel Updates.*$/i],
  goodreads: [/\s*\|\s*Goodreads.*$/i, /\s*by\s+[^|]+$/i],
  royalroad: [/\s*\|\s*Royal Road.*$/i],
};

const JP_BUNKO_NS = new Set([
  'kadokawa', 'dengekibunko', 'mfbunkoj', 'gabunko', 'fantasiabunko',
  'sneakerbunko', 'gagagabunko', 'overlap', 'dashx',
]);

function extractKakuyomu(html: string, s: ExtractSourceMeta, meta: Map<string, string>, baseUrl: string): Partial<Candidate> | null {
  const m = /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (m?.[1]) {
    try {
      const next = JSON.parse(m[1]) as unknown;
      const apollo = asRecord(asRecord(asRecord(asRecord(next).props).pageProps).__APOLLO_STATE__);
      const workKey = `Work:${s.externalId}` in apollo
        ? `Work:${s.externalId}`
        : Object.keys(apollo).find(k => k.startsWith('Work:'));
      if (workKey) {
        const w = asRecord(apollo[workKey]);
        const title = text(w.title);
        if (title) {
          const authorRef = text(asRecord(w.author).__ref, 120);
          const authorName = authorRef ? cleanCreatorName(text(asRecord(apollo[authorRef]).name, 200), 200) : undefined;
          return {
            title,
            creator: authorName,
            releaseYear: year(w.publishedAt || w.lastEpisodePublishedAt),
            coverUrl: normalizeCoverUrl(meta.get('og:image'), baseUrl),
          };
        }
      }
    } catch (error) {
      console.warn('[catalog-edge] Kakuyomu __NEXT_DATA__ parse failed:', error instanceof Error ? error.message : String(error));
    }
  }
  return null;
}

async function extractNdl(html: string, meta: Map<string, string>, baseUrl: string): Promise<Partial<Candidate> | null> {
  let title = cleanTitle(
    meta.get('citation_title') || meta.get('dc.title') || meta.get('og:title') ||
      firstHtmlText(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i]) || extractTitleTag(html),
    [/\s*\|\s*NDL.*$/i, /\s*-\s*国立国会図書館.*$/],
  );
  let creatorName = cleanCreatorName(meta.get('citation_author') || meta.get('dc.creator'), 200);
  let releaseYear = year(meta.get('dc.date') || meta.get('citation_publication_date'));
  let coverUrl = normalizeCoverUrl(meta.get('og:image'), baseUrl);

  const isbnMatch = /(?:97[89][-\s]?\d{1,5}[-\s]?\d{1,7}[-\s]?\d{1,7}[-\s]?\d)/i.exec(html);
  const isbn = isbnMatch ? isbnMatch[0].replace(/[-\s]/g, '') : '';
  if (/^97[89]\d{10}$/.test(isbn)) {
    try {
      const openbd = await providerJson(`https://api.openbd.jp/v1/get?isbn=${isbn}`, AbortSignal.timeout(2500));
      const summary = Array.isArray(openbd) ? asRecord(asRecord(openbd[0]).summary) : {};
      if (text(summary.title)) title = text(summary.title);
      const openbdCreator = cleanCreatorName(typeof summary.author === 'string' ? summary.author : undefined, 200);
      if (openbdCreator) creatorName = openbdCreator;
      if (year(summary.pubdate)) releaseYear = year(summary.pubdate);
      coverUrl = normalizeCoverUrl(typeof summary.cover === 'string' ? summary.cover : undefined, baseUrl) ?? coverUrl;
    } catch (error) {
      console.warn('[catalog-edge] openBD enrichment skipped:', error instanceof Error ? error.message : String(error));
    }
  }
  return title ? { title, creator: creatorName, releaseYear, coverUrl } : null;
}

function detectNovelpiaNsfw(html: string): boolean {
  const cut = html.search(/<(?:footer|div[^>]+class=["'][^"']*novel_menu)\b/i);
  const headerSlice = cut > 0 ? html.slice(0, cut) : html.slice(0, 40_000);
  return /class=["'][^"']*(?:b_19|icon_19|adult_badge|badge-19|age-19)[^"']*["']/i.test(headerSlice)
    || /icon_19\.(?:png|svg|webp|gif)/i.test(headerSlice)
    || /<span\b[^>]*class=["'][^"']*badge[^"']*["'][^>]*>\s*19\s*<\/span>/i.test(headerSlice);
}

function extractAo3(html: string, meta: Map<string, string>, baseUrl: string): Partial<Candidate> | null {
  const title = firstHtmlText(html, [
    /<h2\b[^>]*class=["'][^"']*title\s+heading[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i,
    /<h2\b[^>]*class=["'][^"']*heading[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i,
  ]) || cleanTitle(meta.get('og:title') || extractTitleTag(html), [/\s*-\s*Archive of Our Own.*$/i]);
  if (!title) return null;
  const creatorName = cleanCreatorName(
    firstHtmlText(html, [/<a\b[^>]*rel=["']author["'][^>]*>([\s\S]*?)<\/a>/i]),
    200,
  );
  const pubText = firstHtmlText(html, [/<dd\b[^>]*class=["'][^"']*published[^"']*["'][^>]*>([\s\S]*?)<\/dd>/i]);
  const ratingBlock = /<dd\b[^>]*class=["'][^"']*rating\b[^"']*["'][^>]*>([\s\S]*?)<\/dd>/i.exec(html)?.[1] ?? '';
  const isNsfw = /\bExplicit\b/i.test(stripTags(ratingBlock));
  return {
    title,
    creator: creatorName,
    releaseYear: year(pubText),
    coverUrl: normalizeCoverUrl(meta.get('og:image'), baseUrl),
    isNsfw,
  };
}

const KADOKAWA_ROLE_PREFIX_RE = /^(?:著者|著|作|原作|文|漫画|画|絵|イラスト|キャラクター原案|原案|構成|脚本|監修|翻訳|訳|編|編集|写真|声|出演|ノベライズ|コミック)[:：\s\u00a0]+/u;
const KADOKAWA_CORP_RE = /^(?:KADOKAWA(?:\s+CORPORATION)?|株式会社\s*KADOKAWA|角川書店)$/i;
const AMAZON_SHELL_TITLE_RE = /^(?:amazon(?:\.[a-z.]+)?|关注作者|follow(?:\s+the)?\s+author|著者フォロー|sorry!\s*something went wrong!?|robot check)$/i;
const BNF_SHELL_TITLE_RE = /^(?:bnf catalogue g(?:é|&eacute;)n(?:é|&eacute;)ral|catalogue g(?:é|&eacute;)n(?:é|&eacute;)ral|notice bibliographique|data\.bnf\.fr|erreur\s*\d+.*)$/i;

function extractAmazon(html: string, meta: Map<string, string>, baseUrl: string): Partial<Candidate> | null {
  let title = firstHtmlText(html, [
    /<span\b[^>]*id=["'](?:ebooks)?productTitle["'][^>]*>([\s\S]*?)<\/span>/i,
    /<h1\b[^>]*id=["']title["'][^>]*>([\s\S]*?)<\/h1>/i,
  ]);
  if (!title) {
    const pageTitle = extractTitleTag(html);
    const m = /^Amazon\.[a-z.]+\s*[:：]\s*(.+)$/i.exec(pageTitle);
    if (m?.[1]) {
      title = cleanTitle(m[1], [
        /\s*[:：]\s*97[89]\d{10}\b.*$/,
        /\s*[:：]\s*[^:：]+\s*[:：]\s*(?:Books|图书|日本图书|本|洋書|Kindle\s*(?:Store|ストア)).*$/i,
        /\s*[:：]\s*(?:Books|图书|日本图书|本|洋書|Kindle\s*(?:Store|ストア)).*$/i,
      ]);
    }
  }
  if (!title || AMAZON_SHELL_TITLE_RE.test(title)) return null;

  const bylineBlock = /id=["']bylineInfo["'][^>]*>([\s\S]{0,3000}?)<\/div>/i.exec(html)?.[1] ?? '';
  const authorNames = [...bylineBlock.matchAll(/<a\b[^>]*class=["'][^"']*a-link-normal[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map(m => cleanCreatorName(stripTags(m[1])))
    .filter((name): name is string => typeof name === 'string' && name.length > 0 && !/^(?:visit the|see all|follow|关注|著者フォロー|format)/i.test(name));
  const creatorName = creator(authorNames);
  const coverUrl = normalizeCoverUrl(
    firstHtmlAttr(html, [
      /\bdata-old-hires=["'](https:\/\/[^"']+)["']/i,
      /<img\b[^>]*id=["'](?:landingImage|imgBlkFront|ebooksImgBlkFront)["'][^>]*src=["'](https:\/\/[^"']+)["']/i,
    ]) || meta.get('og:image'),
    baseUrl,
  );
  return { title, creator: creatorName, coverUrl };
}

function extractBnf(html: string, meta: Map<string, string>, baseUrl: string): Partial<Candidate> | null {
  if (/\/error\d+\.do(?:$|[?#])/i.test(baseUrl)) return null;
  if (/<h1\b[^>]*>\s*ERREUR\s*\d+/i.test(html)) return null;

  let rawTitle = meta.get('dc.title') || '';
  if (rawTitle && rawTitle.includes(' / ')) {
    rawTitle = rawTitle.split(' / ')[0].trim() || rawTitle;
  }
  if (!rawTitle) {
    const pageTitle = extractTitleTag(html);
    if (pageTitle && !BNF_SHELL_TITLE_RE.test(pageTitle)) {
      rawTitle = cleanTitle(pageTitle, [
        /^Notice bibliographique\s+/i,
        /\s*\|\s*Accueil\s*\|.*$/i,
        /\s*\|\s*BnF.*$/i,
      ]);
      if (rawTitle.includes(' / ')) rawTitle = rawTitle.split(' / ')[0].trim() || rawTitle;
    }
  }
  const title = text(rawTitle);
  if (!title || BNF_SHELL_TITLE_RE.test(title)) return null;

  const rawCreator = meta.get('dc.creator') || '';
  const cleanedCreator = rawCreator
    ? cleanCreatorName(rawCreator.replace(/\.\s*(?:Auteur du texte|Interprète|Compositeur|Illustrateur|Traducteur|Éditeur scientifique|Directeur de publication|Réalisateur|Scénariste|Dessinateur).*$/i, ''))
    : undefined;
  const ogImg = meta.get('og:image');
  const coverUrl = ogImg && !/bnf-catalogue-vignette-facebook/i.test(ogImg)
    ? normalizeCoverUrl(ogImg, baseUrl)
    : undefined;
  return {
    title,
    creator: cleanedCreator,
    releaseYear: year(meta.get('dc.date')),
    coverUrl,
  };
}

function cleanKadokawaContributor(raw: string): string {
  const stripped = stripTags(raw).replace(KADOKAWA_ROLE_PREFIX_RE, '').replace(/\s+/g, ' ').trim();
  return stripped && !KADOKAWA_CORP_RE.test(stripped) ? stripped : '';
}

function extractKadokawa(html: string, meta: Map<string, string>, baseUrl: string): Partial<Candidate> | null {
  const pageTitle = extractTitleTag(html);
  const bracketTitle = /^「([^」]+)」/.exec(pageTitle)?.[1];
  const title = firstHtmlText(html, [
    /<h1\b[^>]*class=["'][^"']*book-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i,
    /<h1\b[^>]*itemprop=["']name["'][^>]*>([\s\S]*?)<\/h1>/i,
  ]) || cleanTitle(meta.get('og:title') || bracketTitle || pageTitle, [
    /\s*[-|｜]\s*(?:KADOKAWA|電撃文庫|MF文庫J|GA文庫|ファンタジア文庫|スニーカー文庫).*$/i,
  ]);
  if (!title) return null;

  const names: string[] = [];
  const seen = new Set<string>();
  const pushName = (val: string) => {
    const cleaned = cleanCreatorName(cleanKadokawaContributor(val));
    if (!cleaned || seen.has(cleaned.toLowerCase())) return;
    seen.add(cleaned.toLowerCase());
    names.push(cleaned);
  };
  const ulMatch = /<ul\b[^>]*class=["'][^"']*book-auth[eo]r(?:-pc)?[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i.exec(html);
  if (ulMatch?.[1]) {
    for (const li of ulMatch[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) pushName(li[1]);
  }
  if (!names.length) {
    const delegate = firstHtmlAttr(html, [
      /<input\b[^>]*id=["']hideDelegateAuthor["'][^>]*value=["']([^"']+)["']/i,
      /<input\b[^>]*value=["']([^"']+)["'][^>]*id=["']hideDelegateAuthor["']/i,
    ]);
    if (delegate) pushName(delegate);
  }
  if (!names.length) {
    const hiddenAuthors = firstHtmlText(html, [
      /<span\b[^>]*class=["']authors(?:-pc)?["'][^>]*>([\s\S]*?)<\/span>/i,
    ]);
    if (hiddenAuthors) pushName(hiddenAuthors);
  }
  if (!names.length) {
    const titleAuthor = /^「[^」]+」\s*([^[\]「」\-｜|]+?)\s*(?:\[|[-｜|]|$)/.exec(pageTitle)?.[1];
    if (titleAuthor) pushName(titleAuthor);
  }

  const releaseYear = year(
    firstHtmlAttr(html, [
      /<[^>]+itemprop=["']datePublished["'][^>]*content=["']([^"']+)["']/i,
      /<[^>]+content=["']([^"']+)["'][^>]*itemprop=["']datePublished["']/i,
    ]) || firstHtmlText(html, [/(?:発売日|出版日)[:：]?\s*([^<\n\r]{4,40})/i]),
  );
  const rawCover = firstHtmlAttr(html, [
    /<a\b[^>]*id=["']large_img["'][^>]*href=["']([^"']+)["']/i,
    /<a\b[^>]*href=["']([^"']+)["'][^>]*id=["']large_img["']/i,
    /\bdata-original=["'](https:\/\/cdn\.kdkw\.jp\/[^"']+)["']/i,
  ]) || meta.get('og:image');
  const coverUrl = rawCover && !/noimage\.png/i.test(rawCover) ? normalizeCoverUrl(rawCover, baseUrl) : undefined;
  return { title, creator: creator(names), releaseYear, coverUrl };
}

export async function extractTier2Books(
  s: ExtractSourceMeta, html: string, baseUrl: string,
): Promise<Candidate | null> {
  const meta = extractMetaTags(html);
  const jsonLd = extractJsonLdObjects(html);
  const ld = pickJsonLd(jsonLd, ['Book', 'NewsArticle', 'Article', 'Product', 'CreativeWork', 'Movie', 'TVSeries', 'MusicAlbum']);
  const suffixes = SUFFIX_CLEANUPS[s.namespace] ?? (JP_BUNKO_NS.has(s.namespace)
    ? [/\s*[-|｜]\s*(?:KADOKAWA|電撃文庫|MF文庫J|GA文庫|ファンタジア文庫|スニーカー文庫|ガガガ文庫|オーバーラップ|ダッシュエックス).*$/i]
    : []);

  let title = '';
  let creatorName: string | undefined;
  let releaseYear: number | undefined;
  let coverUrl: string | undefined;
  let isNsfw = Boolean(s.isAdultNamespace);
  let mediaType: Candidate['mediaType'] = s.mediaTypeHint ?? 'book';
  const subtype = s.subtypeHint;

  if (s.namespace === 'amazon') {
    const amz = extractAmazon(html, meta, baseUrl);
    if (!amz?.title) return null;
    ({ title, creator: creatorName, coverUrl } = { title: amz.title, ...amz });
  } else if (s.namespace === 'bnf') {
    const bnf = extractBnf(html, meta, baseUrl);
    if (!bnf?.title) return null;
    ({ title, creator: creatorName, releaseYear, coverUrl } = { title: bnf.title, ...bnf });
  } else if (s.namespace === 'kadokawa' || (JP_BUNKO_NS.has(s.namespace) && /book-auth[eo]r|KADOKAWA CORPORATION/i.test(html))) {
    const kad = extractKadokawa(html, meta, baseUrl);
    if (kad?.title) ({ title, creator: creatorName, releaseYear, coverUrl } = { title: kad.title, ...kad });
  } else if (s.namespace === 'kakuyomu') {
    const k = extractKakuyomu(html, s, meta, baseUrl);
    if (k?.title) ({ title, creator: creatorName, releaseYear, coverUrl } = { title: k.title, ...k });
  } else if (s.namespace === 'ndl') {
    const n = await extractNdl(html, meta, baseUrl);
    if (n?.title) ({ title, creator: creatorName, releaseYear, coverUrl } = { title: n.title, ...n });
  } else if (s.namespace === 'ao3') {
    const a = extractAo3(html, meta, baseUrl);
    if (a?.title) {
      title = a.title;
      creatorName = a.creator;
      releaseYear = a.releaseYear;
      coverUrl = a.coverUrl;
      isNsfw = Boolean(a.isNsfw);
    }
  }

  if (!title && s.namespace === 'jjwxc') {
    const raw = firstHtmlText(html, [
      /<span\b[^>]*itemprop=["']name["'][^>]*>([\s\S]*?)<\/span>/i,
      /<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
    ]) || extractTitleTag(html);
    const bracketTitle = /《([^》]+)》/.exec(raw)?.[1];
    title = cleanTitle(bracketTitle || raw, suffixes);
    creatorName = firstHtmlText(html, [
      /<span\b[^>]*itemprop=["']author["'][^>]*>([\s\S]*?)<\/span>/i,
      /作者[:：]\s*([^<\n\r&]+)/i,
    ]) || undefined;
    coverUrl = normalizeCoverUrl(firstHtmlAttr(html, [
      /<img\b[^>]*class=["'][^"']*noveldefaultimage[^"']*["'][^>]*src=["']([^"']+)["']/i,
      /<img\b[^>]*src=["']([^"']+)["'][^>]*class=["'][^"']*noveldefaultimage[^"']*["']/i,
    ]) || meta.get('og:image'), baseUrl);
  }

  if (!title && s.namespace === 'wenku8') {
    const raw = extractTitleTag(html).split(/\s+-\s+/)[0] || firstHtmlText(html, [/<b\b[^>]*>([\s\S]*?)<\/b>/i, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i]);
    title = cleanTitle(raw, suffixes);
    creatorName = firstHtmlText(html, [/小说作者[:：]\s*([^<\n\r]+)/i]) || undefined;
    coverUrl = normalizeCoverUrl(firstHtmlAttr(html, [
      /<img\b[^>]*src=["']([^"']*img\.wenku8\.com[^"']+)["']/i,
    ]) || meta.get('og:image'), baseUrl);
  }

  if (!title && s.namespace === 'fanqie') {
    const raw = text(ld?.headline || ld?.name) || meta.get('og:title') || firstHtmlText(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i]) || extractTitleTag(html);
    title = cleanTitle(raw, suffixes);
  }

  if (!title && s.namespace === 'novelpia') {
    const raw = firstHtmlText(html, [/<div\b[^>]*class=["'][^"']*epnew-novel-title[^"']*["'][^>]*>([\s\S]*?)<\/div>/i, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i])
      || meta.get('og:title') || extractTitleTag(html);
    title = cleanTitle(raw, suffixes);
    creatorName = firstHtmlText(html, [/<a\b[^>]*class=["'][^"']*writer-name[^"']*["'][^>]*>([\s\S]*?)<\/a>/i]) || undefined;
    isNsfw = isNsfw || detectNovelpiaNsfw(html);
  }

  if (!title) {
    const raw = meta.get('og:novel:book_name')
      || firstHtmlText(html, [
        /<span\b[^>]*property=["']v:itemreviewed["'][^>]*>([\s\S]*?)<\/span>/i,
        /<h1\b[^>]*data-testid=["']bookTitle["'][^>]*>([\s\S]*?)<\/h1>/i,
        /<h1\b[^>]*id=["']bookName["'][^>]*>([\s\S]*?)<\/h1>/i,
        /<div\b[^>]*class=["'][^"']*bookInfo_right_header_title_text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
      ])
      || text(ld?.name || ld?.headline)
      || meta.get('og:title')
      || firstHtmlText(html, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i])
      || extractTitleTag(html);
    title = cleanTitle(raw, suffixes);
  }
  if (!title) return null;

  if (s.namespace === 'ciweimao') {
    const authSuffix = /\s+([^\s]{1,30})\s+著$/.exec(title);
    if (authSuffix) {
      title = title.slice(0, authSuffix.index).trim();
      if (!creatorName) creatorName = cleanCreatorName(authSuffix[1]);
    }
  }

  if (!creatorName && s.namespace === 'naverseries') {
    const desc = meta.get('og:description') || meta.get('description') || '';
    const m = /(?:작가|글|그림)[:：]\s*([^,/\n\r|·"]+)/.exec(desc);
    if (m?.[1]) creatorName = cleanCreatorName(m[1], 120);
  }
  if (!creatorName && s.namespace === 'sfacg') {
    const titleParts = extractTitleTag(html).split(/\s+-\s+/).map(p => p.trim()).filter(Boolean);
    if (titleParts.length >= 4 && /sf轻小说/i.test(titleParts[titleParts.length - 1])) {
      creatorName = cleanCreatorName(titleParts[titleParts.length - 2]);
    }
  }
  if (!creatorName && s.namespace !== 'bnf') {
    const bodyHtml = html.replace(/<(?:meta|script|style)\b[\s\S]*?(?:<\/(?:script|style)>|\/>|>)/gi, ' ');
    const metaCreator =
      cleanCreatorName(meta.get('og:novel:author'))
      || cleanCreatorName(meta.get('book:author'))
      || cleanCreatorName(meta.get('music:musician_description'))
      || cleanCreatorName(meta.get('music:musician'))
      || cleanCreatorName(meta.get('author'));
    const filteredMetaCreator = metaCreator && !(
      (s.namespace === 'kadokawa' || JP_BUNKO_NS.has(s.namespace)) && KADOKAWA_CORP_RE.test(metaCreator)
    ) && !(s.namespace === 'readmoo' && /^Readmoo(?:讀墨電子書)?$/i.test(metaCreator))
      ? metaCreator
      : undefined;
    creatorName = cleanCreatorName(jsonLdNames(ld?.author ?? ld?.director ?? ld?.byArtist ?? ld?.creator))
      || filteredMetaCreator
      || cleanCreatorName(firstHtmlText(bodyHtml, [
        /<[^>]+itemprop=["']author["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
        /<a\b[^>]*class=["'][^"']*(?:writer|author-name|bookInfo_author_link|ContributorLink__name)[^"']*["'][^>]*>([\s\S]*?)<\/a>/i,
        /(?:作者|著|著者|原作|작가)[:：]\s*(?:<[^>]*>)*([^"'<>\n\r]{1,80})/i,
      ]));
  }
  if (s.namespace === 'readmoo') {
    if (creatorName && /^Readmoo(?:讀墨電子書)?$/i.test(creatorName)) creatorName = undefined;
    const rmSplit = /^(.+?)\s+-\s+([^-]{1,40})$/.exec(title);
    if (rmSplit?.[1] && rmSplit[2]) {
      const suffixPart = rmSplit[2].trim();
      if (!creatorName) {
        title = rmSplit[1].trim();
        creatorName = cleanCreatorName(suffixPart);
      } else if (suffixPart.replace(/\s+/g, '').toLowerCase() === creatorName.replace(/\s+/g, '').toLowerCase()) {
        title = rmSplit[1].trim();
      }
    }
  }
  if (!releaseYear && s.namespace !== 'bnf') {
    releaseYear = year(ld?.datePublished || ld?.releaseDate || meta.get('book:release_date') || meta.get('og:novel:update_time')
      || firstHtmlText(html, [
        /<span\b[^>]*class=["'][^"']*year[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
        /(?:出版年|出版日期|上映日期|发行时间|発売日|发售日期|발행일)[:：]?\s*(?:<\/span>\s*)?([^<\n\r]{4,40})/i,
      ]));
  }
  if (!coverUrl && s.namespace !== 'bnf') {
    coverUrl = jsonLdImage(ld?.image, baseUrl)
      || normalizeCoverUrl(meta.get('og:novel:image') || meta.get('og:image') || meta.get('twitter:image') || firstHtmlAttr(html, [
        /<div\b[^>]*id=["']mainpic["'][^>]*>[\s\S]*?<img\b[^>]*src=["']([^"']+)["']/i,
        /<img\b[^>]*class=["'][^"']*(?:wr_bookCover_img|ResponsiveImage)[^"']*["'][^>]*src=["']([^"']+)["']/i,
      ]), baseUrl);
  }
  if (coverUrl) {
    coverUrl = normalizeKnownHdCoverUrl(coverUrl);
  }
  if (s.namespace === 'douban' && !s.mediaTypeHint) {
    const ogType = (meta.get('og:type') ?? '').toLowerCase();
    mediaType = ogType.includes('video') || ogType.includes('movie') ? 'film' : ogType.includes('music') ? 'audio' : 'book';
  }
  if (s.namespace === 'novelpia') isNsfw = isNsfw || detectNovelpiaNsfw(html);

  const finalCreator = cleanCreatorName(creatorName, 200);
  return {
    namespace: s.namespace, externalId: s.externalId, title,
    altTitles: aliases([[inferLocale(title), title]]),
    mediaType, ...(subtype ? { subtype } : {}),
    ...(finalCreator ? { creator: finalCreator } : {}),
    ...(releaseYear ? { releaseYear } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    canonicalUrl: s.canonicalUrl, isNsfw,
  };
}
