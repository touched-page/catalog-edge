import { sanitizeCreatorText } from './shared/creator-sanitize.ts';
import { aliases, asRecord, creator, inferLocale, stripOuterBookQuotes, text, year, type Candidate } from './catalog.ts';
import { validateExternalUrl } from './ssrf.ts';

const CHARSET_ALIASES: Record<string, string> = {
  gb2312: 'gb18030', gbk: 'gb18030', cp936: 'gb18030', 'x-gbk': 'gb18030', csgb2312: 'gb18030',
  shift_jis: 'shift_jis', 'shift-jis': 'shift_jis', sjis: 'shift_jis', 'x-sjis': 'shift_jis',
  'windows-31j': 'shift_jis', ms_kanji: 'shift_jis', 'euc-jp': 'euc-jp', euc_jp: 'euc-jp', 'x-euc-jp': 'euc-jp',
  big5: 'big5', 'big5-hkscs': 'big5', csbig5: 'big5', utf8: 'utf-8', 'utf-8': 'utf-8',
  'iso-8859-1': 'windows-1252', latin1: 'windows-1252',
};

function normalizeCharset(raw?: string): string {
  const clean = (raw ?? '').trim().toLowerCase().replace(/^["']|["']$/g, '');
  return CHARSET_ALIASES[clean] ?? (clean || 'utf-8');
}

export function decodeHtmlBytes(bytes: Uint8Array, contentType: string, fallbackCharset?: string): string {
  const headerCharset = /charset\s*=\s*["']?([a-z0-9._-]+)/i.exec(contentType)?.[1];
  let metaCharset: string | undefined;
  if (!headerCharset) {
    const head = new TextDecoder('latin1', { fatal: false }).decode(bytes.subarray(0, 2048));
    metaCharset =
      /<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9._-]+)/i.exec(head)?.[1] ||
      /<meta\b[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9._-]+)/i.exec(head)?.[1];
  }
  const charset = normalizeCharset(headerCharset || metaCharset || fallbackCharset || 'utf-8');
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch (error) {
    console.warn('[catalog-edge] Unsupported HTML charset fallback to utf-8:', charset, error instanceof Error ? error.message : String(error));
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', copy: '©', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', tilde: '~',
  times: '×', divide: '÷', plusmn: '±', deg: '°', bull: '•',
  yen: '¥', euro: '€', reg: '®', trade: '™', laquo: '«', raquo: '»',
  aacute: 'á', agrave: 'à', acirc: 'â', auml: 'ä', atilde: 'ã', aring: 'å', aelig: 'æ',
  ccedil: 'ç', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë',
  iacute: 'í', igrave: 'ì', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  oacute: 'ó', ograve: 'ò', ocirc: 'ô', ouml: 'ö', otilde: 'õ', oslash: 'ø', oelig: 'œ',
  uacute: 'ú', ugrave: 'ù', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ', szlig: 'ß',
};

const UPPER_NAMED_ENTITIES: Record<string, string> = {
  Aacute: 'Á', Agrave: 'À', Acirc: 'Â', Auml: 'Ä', Atilde: 'Ã', Aring: 'Å', AElig: 'Æ',
  Ccedil: 'Ç', Eacute: 'É', Egrave: 'È', Ecirc: 'Ê', Euml: 'Ë',
  Iacute: 'Í', Igrave: 'Ì', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ',
  Oacute: 'Ó', Ograve: 'Ò', Ocirc: 'Ô', Ouml: 'Ö', Otilde: 'Õ', Oslash: 'Ø', OElig: 'Œ',
  Uacute: 'Ú', Ugrave: 'Ù', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý',
};

export function decodeEntities(str: string): string {
  if (!str || !str.includes('&')) return str;
  return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (UPPER_NAMED_ENTITIES[code]) return UPPER_NAMED_ENTITIES[code];
    const lower = code.toLowerCase();
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : match;
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : match;
    }
    return NAMED_ENTITIES[lower] ?? match;
  });
}

export function cleanCreatorName(raw?: string | null, max = 200): string | undefined {
  return sanitizeCreatorText(raw, max);
}

export function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<(?:script|style|noscript)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript)>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTagAttrs(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrText)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}

export function extractMetaTags(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const metaRe = /<meta\b([^>]*?)>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseTagAttrs(m[1]);
    const content = decodeEntities(attrs.content ?? '').replace(/\s+/g, ' ').trim();
    if (!content) continue;
    for (const attrName of ['property', 'name', 'itemprop']) {
      const key = attrs[attrName]?.trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, content);
    }
  }
  return map;
}

export function extractMetaTagValues(html: string, targetKey: string): string[] {
  const target = targetKey.trim().toLowerCase();
  const values: string[] = [];
  const seen = new Set<string>();
  const metaRe = /<meta\b([^>]*?)>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseTagAttrs(m[1]);
    const content = decodeEntities(attrs.content ?? '').replace(/\s+/g, ' ').trim();
    if (!content) continue;
    const matches = ['property', 'name', 'itemprop'].some(
      attrName => attrs[attrName]?.trim().toLowerCase() === target,
    );
    if (matches && !seen.has(content.toLowerCase())) {
      seen.add(content.toLowerCase());
      values.push(content);
    }
  }
  return values;
}

export function extractCanonicalHref(html: string, baseUrl: string): string | undefined {
  const linkRe = /<link\b([^>]*?)>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const attrs = parseTagAttrs(m[1]);
    const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/);
    if (!rel.includes('canonical') || !attrs.href) continue;
    const href = decodeEntities(attrs.href).trim();
    if (!URL.canParse(href, baseUrl)) continue;
    const resolved = new URL(href, baseUrl);
    if (validateExternalUrl(resolved.href)) return resolved.href;
  }
  return undefined;
}

export function extractTitleTag(html: string): string {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? stripTags(m[1]) : '';
}

function flattenJsonLd(node: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(node)) {
    for (const item of node) flattenJsonLd(item, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  out.push(obj);
  if (Array.isArray(obj['@graph'])) flattenJsonLd(obj['@graph'], out);
}

export function extractJsonLdObjects(html: string): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseTagAttrs(m[1]);
    if (!attrs.type || !attrs.type.toLowerCase().includes('ld+json')) continue;
    const raw = m[2].trim().replace(/^<!--/, '').replace(/-->$/, '').trim();
    if (!raw) continue;
    try {
      flattenJsonLd(JSON.parse(raw) as unknown, objects);
    } catch (error) {
      console.warn('[catalog-edge] Skipped malformed JSON-LD block:', error instanceof Error ? error.message : String(error));
    }
  }
  return objects;
}

export function normalizeCoverUrl(raw: string | undefined, baseUrl?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  let cleaned = decodeEntities(raw).trim();
  if (!cleaned || cleaned.length > 2048 || /^(?:data|javascript|vbscript):/i.test(cleaned)) return undefined;
  if (cleaned.startsWith('//')) cleaned = `https:${cleaned}`;
  let resolvedHref: string;
  if (baseUrl) {
    if (!URL.canParse(cleaned, baseUrl)) return undefined;
    resolvedHref = new URL(cleaned, baseUrl).href;
  } else {
    if (!URL.canParse(cleaned)) return undefined;
    resolvedHref = new URL(cleaned).href;
  }
  const httpsHref = resolvedHref.replace(/^\s*http:\/\//i, 'https://');
  const valid = validateExternalUrl(httpsHref);
  return valid ? valid.href : undefined;
}

function xmlTagText(xml: string, tagPattern: string): string {
  const re = new RegExp(`<(?:${tagPattern})\\b[^>]*>([\\s\\S]*?)<\\/(?:${tagPattern})>`, 'i');
  const m = re.exec(xml);
  if (!m) return '';
  return decodeEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function parsePodcastRss(xml: string, feedUrl: string): Candidate | null {
  if (!/<(?:rss|feed)\b/i.test(xml)) return null;
  const itemIdx = xml.search(/<(?:item|entry)\b/i);
  const head = itemIdx > 0 ? xml.slice(0, itemIdx) : xml.slice(0, 65_536);
  const title = text(xmlTagText(head, 'title'));
  if (!title) return null;

  const creatorName = cleanCreatorName(
    xmlTagText(head, 'itunes:author') ||
      xmlTagText(head, 'googleplay:author') ||
      xmlTagText(head, 'author'),
    200,
  );

  const itunesImg = /<itunes:image\b([^>]*)>/i.exec(head);
  const itunesImgHref = itunesImg ? parseTagAttrs(itunesImg[1]).href : undefined;
  const imageTag = /<image\b[^>]*>([\s\S]*?)<\/image>/i.exec(head)?.[1] ?? '';
  const coverUrl = normalizeCoverUrl(itunesImgHref || xmlTagText(imageTag, 'url'), feedUrl);

  const explicit = xmlTagText(head, 'itunes:explicit').toLowerCase();
  const isNsfw = explicit === 'yes' || explicit === 'true' || explicit === 'explicit';
  const releaseYear = year(xmlTagText(head, 'pubDate') || xmlTagText(head, 'lastBuildDate') || xmlTagText(head, 'updated'));
  const externalId = feedUrl.replace(/^https?:\/\//i, '').slice(0, 200) || 'podcast-feed';

  return {
    namespace: 'podcast_rss',
    externalId,
    title,
    altTitles: aliases([[inferLocale(title), title]]),
    mediaType: 'audio',
    subtype: 'podcast',
    creator: creatorName,
    releaseYear,
    coverUrl,
    canonicalUrl: feedUrl,
    isNsfw,
  };
}

export function firstHtmlText(html: string, patterns: readonly RegExp[]): string {
  for (const re of patterns) {
    const m = re.exec(html);
    if (m?.[1]) {
      const cleaned = text(stripTags(m[1]));
      if (cleaned) return cleaned;
    }
  }
  return '';
}

export function firstHtmlAttr(html: string, patterns: readonly RegExp[]): string {
  for (const re of patterns) {
    const m = re.exec(html);
    if (m?.[1]) {
      const cleaned = decodeEntities(m[1]).trim();
      if (cleaned) return cleaned;
    }
  }
  return '';
}

export function pickJsonLd(objects: Record<string, unknown>[], types?: readonly string[]): Record<string, unknown> | undefined {
  if (types?.length) {
    const want = new Set(types.map(t => t.toLowerCase()));
    const typed = objects.find(obj => {
      const raw = obj['@type'];
      const list = Array.isArray(raw) ? raw : [raw];
      return list.some(t => typeof t === 'string' && want.has(t.toLowerCase()));
    });
    if (typed) return typed;
  }
  return objects.find(obj => typeof obj.name === 'string' || typeof obj.headline === 'string');
}

export function jsonLdNames(val: unknown): string | undefined {
  const list = Array.isArray(val) ? val : [val];
  const names = list.map(entry => typeof entry === 'string' ? text(entry, 200) : text(asRecord(entry).name, 200)).filter(Boolean);
  return creator(names);
}

export function jsonLdImage(val: unknown, baseUrl?: string): string | undefined {
  const list = Array.isArray(val) ? val : [val];
  for (const entry of list) {
    const raw = typeof entry === 'string' ? entry : text(asRecord(entry).url || asRecord(entry).contentUrl, 2048);
    const norm = normalizeCoverUrl(raw, baseUrl);
    if (norm) return norm;
  }
  return undefined;
}

export function cleanTitle(raw: string, suffixes: readonly RegExp[]): string {
  let title = raw.replace(/\s+/g, ' ').trim();
  for (const re of suffixes) title = title.replace(re, '').trim();
  return stripOuterBookQuotes(text(title));
}
