export class SsrfError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SsrfError';
    this.code = code;
  }
}

export interface SafeFetchResult {
  url: string;
  status: number;
  headers: Headers;
  bytes: Uint8Array;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 7500;
const DEFAULT_MAX_BYTES = 1_536_000;
const DEFAULT_MAX_REDIRECTS = 4;

const BLOCKED_HOSTS = new Set(['localhost', 'metadata', 'metadata.google.internal']);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.arpa'];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.every(part => /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(part))) {
    if (parts.length !== 4) return true;
    const nums = parts.map(part => (/^(?:0|[1-9]\d{0,2})$/.test(part) ? Number(part) : -1));
    if (nums.some(n => n < 0 || n > 255)) return true;
    const [a, b, c] = nums;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
  }
  return false;
}

export function validateExternalUrl(raw: string): URL | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/u.test(trimmed)) return null;
  if (!URL.canParse(trimmed)) return null;
  const url = new URL(trimmed);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.port && !((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443'))) {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || host.includes(':') || host.startsWith('[') || host.endsWith(']')) return null;
  if (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) return null;
  if (BLOCKED_HOSTS.has(host) || BLOCKED_SUFFIXES.some(suffix => host.endsWith(suffix))) return null;
  if (isPrivateOrReservedIpv4(host)) return null;
  return url;
}

export async function safeFetchBytes(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  let current = validateExternalUrl(rawUrl);
  if (!current) throw new SsrfError('blocked_url', 'URL is blocked by SSRF policy');

  for (let hops = 0; ; hops++) {
    const headers = new Headers({
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7',
    });
    if (opts.headers) {
      for (const [k, v] of Object.entries(opts.headers)) headers.set(k, v);
    }

    const response = await fetch(current.href, { method: 'GET', headers, redirect: 'manual', signal });
    if (response.type === 'opaqueredirect') {
      await response.body?.cancel();
      throw new SsrfError('blocked_redirect', 'Opaque redirect blocked');
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel();
      if (hops >= maxRedirects) throw new SsrfError('too_many_redirects', 'Redirect limit exceeded');
      const location = response.headers.get('location');
      if (!location || !URL.canParse(location, current.href)) {
        throw new SsrfError('blocked_redirect', 'Invalid redirect location');
      }
      const next = validateExternalUrl(new URL(location, current.href).href);
      if (!next) throw new SsrfError('blocked_redirect', 'Redirect target blocked by SSRF policy');
      current = next;
      continue;
    }

    const ct = response.headers.get('content-type') ?? '';
    const isFeedStream = /(?:xml|rss|atom)/i.test(ct) || /\.(?:xml|rss)(?:$|\?)/i.test(current.pathname);
    const streamCap = isFeedStream ? Math.min(maxBytes, 262_144) : maxBytes;
    const declaredLength = Number(response.headers.get('content-length'));
    if (!isFeedStream && Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel();
      throw new SsrfError('body_too_large', 'Response exceeds 1.5 MB limit');
    }
    if (!response.body) {
      return { url: current.href, status: response.status, headers: response.headers, bytes: new Uint8Array(0) };
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (total + value.byteLength > streamCap) {
          if (isFeedStream) {
            const take = streamCap - total;
            if (take > 0) {
              chunks.push(value.subarray(0, take));
              total += take;
            }
            await reader.cancel();
            break;
          }
          await reader.cancel();
          throw new SsrfError('body_too_large', 'Response exceeds 1.5 MB limit');
        }
        total += value.byteLength;
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { url: current.href, status: response.status, headers: response.headers, bytes };
  }
}

const BLOCKED_TITLE_RE = /^(?:just a moment\.{0,3}|attention required(?:\s*!.*)?|checking your browser.*|access denied|403 forbidden|404 not found(?:\s*[-|].*)?|page not found|cloudflare|verify you are human|are you a human\??|robot or human\??|robot check|sorry!\s*something went wrong!?|503\s*-\s*service unavailable.*|amazon(?:\.[a-z.]+)?|bnf catalogue g(?:é|&eacute;)n(?:é|&eacute;)ral|catalogue g(?:é|&eacute;)n(?:é|&eacute;)ral|notice bibliographique|data\.bnf\.fr|erreur\s*\d+|ddos-guard|security check|javascript is disabled|verifying your browser.*|redirecting\.{0,3}|client challenge|please wait\.{0,3}|enable javascript.*|콘텐츠홈\s*\|\s*카카오페이지|카카오페이지|novel\s*-\s*munpia|网易云音乐|刺猬猫|出错了|错误提示|页面不存在|作品不存在|书籍不存在|请完成安全验证|安全验证|人机验证|禁止访问|访问受限|请求被拦截|log\s*in|sign\s*in|登录)$/i;
const BLOCKED_SUBSTR_RE = /just a moment\.{3}|attention required!\s*\|\s*cloudflare|checking your browser before accessing|please enable js and disable any ad blocker|javascript is disabled|verifying your browser|请完成安全验证|人机验证|verify you are human|sorry!\s*something went wrong|robot check/i;
const CHALLENGE_BODY_RE = /challenges\.cloudflare\.com\/turnstile|_cf_chl_opt|cf-challenge|cf-browser-verification|attention required!\s*\|\s*cloudflare|sec\.douban\.com|请完成安全验证|人机验证|please enable js and disable any ad blocker|verify you are human|robot or human|are you a human|validateCaptcha|opfcaptcha|api-services-support@amazon\.com|enter the characters you see below|type the characters you see in this image|click the button below to continue shopping/i;
const HTTP_CHALLENGE_BODY_RE = /access denied|403 forbidden|禁止访问|安全验证|[欢歡]迎[光臨光临]博客[来來]|cloudflare|datadome|perimeterx|akamai|just a moment|checking your browser/i;

export function isBlockedTitle(title?: string, status = 200): boolean {
  const clean = (title ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (status === 403 && /[欢歡]迎[光臨光临]博客[来來]/.test(clean)) return true;
  if (BLOCKED_TITLE_RE.test(clean) || BLOCKED_SUBSTR_RE.test(clean)) return true;
  return /^(?:log\s*in|sign\s*in|登录)\s*(?:[-|·:]|$)/i.test(clean);
}

export function detectChallengeBlock(status: number, headers: Headers, html: string, extractedTitle?: string): string | null {
  if (headers.get('cf-mitigated')?.toLowerCase() === 'challenge') return 'cf_mitigated';
  if (extractedTitle && isBlockedTitle(extractedTitle, status)) return 'blocked_title';
  const titleMatch = /<title\b[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(html.slice(0, 32_768));
  if (titleMatch && isBlockedTitle(titleMatch[1].replace(/<[^>]+>/g, ''), status)) return 'blocked_title';
  const sample = html.slice(0, 65_536);
  if (CHALLENGE_BODY_RE.test(sample)) return 'challenge_marker';
  if ((status === 403 || status === 429 || status === 503) && HTTP_CHALLENGE_BODY_RE.test(sample)) {
    return `http_${status}_challenge`;
  }
  return null;
}
