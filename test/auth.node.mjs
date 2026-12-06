import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import { CATALOG_EDGE_AUTH_DOMAIN } from '../src/auth.ts';
import worker from '../src/index.ts';

const BASE = 'https://edge.example';
const SITE = 'https://touched.page';
const VERIFY_URL = 'https://touched.page/api/catalog/token';
const STEAM = '/v1/steam/search?q=Game';

function signSessionToken(payload, secret) {
  const payloadB64Url = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64Url = createHmac('sha256', secret).update(`${CATALOG_EDGE_AUTH_DOMAIN}${payloadB64Url}`).digest('base64url');
  return `tpc1.${payloadB64Url}.${sigB64Url}`;
}

function setup(t, upstream) {
  const calls = [], pending = [], cache = new Map(), warnings = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u, init });
    if (upstream) return upstream(u, init);
    if (u.hostname === 'store.steampowered.com') {
      return Response.json({ items: [{ id: 123, name: 'Game', tiny_image: 'https://cdn.steamstatic.com/thumb.jpg' }] });
    }
    return new Response('<html><title>Book Page</title></html>', { headers: { 'content-type': 'text/html' } });
  });
  t.mock.method(console, 'warn', (...args) => {
    warnings.push(args.map(String).join(' '));
  });
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        match: async key => cache.get(key)?.clone(),
        put: async (key, response) => { cache.set(key, response.clone()); },
      },
    },
  });
  t.after(() => {
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  const call = async (path, { origin = SITE, method = 'GET', env = {}, headers = {}, body } = {}) => {
    const res = await worker.fetch(new Request(BASE + path, {
      method,
      headers: { ...(origin !== null ? { origin } : {}), ...headers },
      ...(body !== undefined ? { body } : {}),
    }), env, { waitUntil: promise => { pending.push(promise); } });
    await Promise.all(pending.splice(0));
    return res;
  };
  return { call, calls, cache, warnings };
}

test('GET /healthz returns 200 unauthenticated and non-GET returns 405 with Allow: GET', async t => {
  const { call, calls } = setup(t);
  const ok = await call('/healthz', { origin: null, env: {} });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, authRequired: true });
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(ok.headers.get('access-control-allow-origin'), null);

  for (const method of ['POST', 'HEAD', 'OPTIONS', 'DELETE']) {
    const res = await call('/healthz', { origin: null, method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.equal(calls.length, 0);
});

test('fails closed with 503 catalog_auth_not_configured when no valid auth config is present', async t => {
  const { call, calls } = setup(t);
  const invalidEnvs = [
    {},
    { CATALOG_EDGE_HMAC_SECRET: '   ', CATALOG_EDGE_API_KEYS: ' ,  , ' },
    { TOUCHED_AUTH_VERIFY_URL: 'http://example.com/api/catalog/token' },
    { TOUCHED_AUTH_VERIFY_URL: 'ftp://touched.page/api/catalog/token' },
    { TOUCHED_AUTH_VERIFY_URL: 'https://user:pass@touched.page/api/catalog/token' },
    { TOUCHED_AUTH_VERIFY_URL: 'not-a-url' },
  ];
  for (const env of invalidEnvs) {
    const res = await call(STEAM, { env, headers: { authorization: 'Bearer anything' } });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'catalog_auth_not_configured' });
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('vary'), 'Origin, Authorization');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('access-control-allow-origin'), SITE);
    assert.equal(res.headers.get('www-authenticate'), null);
  }
  assert.equal(calls.length, 0);
});

test('enforces Origin, non-browser auth, malformed credentials, and updated CORS preflight', async t => {
  const { call, calls } = setup(t);
  const secret = 'session-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret, CATALOG_EDGE_API_KEYS: 'static-1' };
  const nowSec = Math.floor(Date.now() / 1000);
  const token = signSessionToken({ v: 1, sub: 'u_1', iat: nowSec, exp: nowSec + 300 }, secret);

  // Spoofed allowed Origin without auth -> 401
  const noAuth = await call(STEAM, { origin: SITE, env });
  assert.equal(noAuth.status, 401);
  assert.deepEqual(await noAuth.json(), { error: 'unauthorized' });
  assert.equal(noAuth.headers.get('www-authenticate'), 'Bearer realm="touched-catalog"');
  assert.equal(noAuth.headers.get('cache-control'), 'private, no-store');
  assert.equal(noAuth.headers.get('vary'), 'Origin, Authorization');
  assert.equal(noAuth.headers.get('access-control-allow-origin'), SITE);

  // Disallowed Origin even with valid auth -> 403 without ACAO
  const evil = await call(STEAM, {
    origin: 'https://evil.example',
    env,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(evil.status, 403);
  assert.deepEqual(await evil.json(), { error: 'origin_not_allowed' });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.equal(evil.headers.get('cache-control'), 'private, no-store');

  // Non-browser (no Origin) with valid auth -> 200 without ACAO; without auth -> 401 without ACAO
  const cliOk = await call(STEAM, { origin: null, env, headers: { 'x-api-key': 'static-1' } });
  assert.equal(cliOk.status, 200);
  assert.equal(cliOk.headers.get('access-control-allow-origin'), null);

  const cliUnauth = await call(STEAM, { origin: null, env });
  assert.equal(cliUnauth.status, 401);
  assert.equal(cliUnauth.headers.get('access-control-allow-origin'), null);

  // Malformed Authorization takes precedence over valid X-API-Key
  for (const badHeaders of [
    { authorization: 'Basic c3RhdGljLTE=', 'x-api-key': 'static-1' },
    { authorization: 'Bearer', 'x-api-key': 'static-1' },
    { authorization: 'Bearer two parts', 'x-api-key': 'static-1' },
    { 'x-api-key': '   ' },
    { 'x-api-key': 'static 1' },
  ]) {
    assert.equal((await call(STEAM, { env, headers: badHeaders })).status, 401);
  }

  // OPTIONS preflight checks
  assert.equal((await call(STEAM, {
    origin: null, method: 'OPTIONS', env, headers: { 'access-control-request-method': 'GET' },
  })).status, 403);
  assert.equal((await call(STEAM, {
    origin: 'https://evil.example', method: 'OPTIONS', env, headers: { 'access-control-request-method': 'GET' },
  })).status, 403);

  const searchPre = await call(STEAM, {
    method: 'OPTIONS', env,
    headers: { 'access-control-request-method': 'GET', 'access-control-request-headers': 'Accept, Content-Type, Authorization, X-API-Key' },
  });
  assert.equal(searchPre.status, 204);
  assert.equal(searchPre.headers.get('access-control-allow-origin'), SITE);
  assert.equal(searchPre.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
  assert.equal(searchPre.headers.get('access-control-allow-headers'), 'Content-Type, Authorization, X-API-Key');
  assert.equal(searchPre.headers.get('access-control-max-age'), '86400');
  assert.equal(searchPre.headers.get('vary'), 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');

  const extractPre = await call('/v1/extract', {
    method: 'OPTIONS', env,
    headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'Authorization, Content-Type, X-API-Key' },
  });
  assert.equal(extractPre.status, 204);
  assert.equal(extractPre.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(extractPre.headers.get('access-control-allow-headers'), 'Content-Type, Authorization, X-API-Key');
  assert.equal(extractPre.headers.get('access-control-max-age'), '86400');

  assert.equal((await call('/v1/extract', {
    method: 'OPTIONS', env,
    headers: { 'access-control-request-method': 'GET', 'access-control-request-headers': 'Cookie' },
  })).status, 403);
  assert.equal((await call('/v1/extract', {
    method: 'OPTIONS', env,
    headers: { 'access-control-request-method': 'PUT' },
  })).status, 403);

  assert.equal(calls.filter(c => c.url.pathname === '/api/catalog/token').length, 0);
});

test('Path A: validates tpc1.* HMAC session tokens strictly without verify roundtrip', async t => {
  const { call, calls } = setup(t);
  const secret = 'hmac-session-secret';
  const env = { CATALOG_EDGE_HMAC_SECRET: secret, TOUCHED_AUTH_VERIFY_URL: VERIFY_URL };
  const fixedMs = 1_800_000_000_000;
  const nowSec = Math.floor(fixedMs / 1000);
  t.mock.method(Date, 'now', () => fixedMs);

  const valid = signSessionToken({ v: 1, sub: 'user_42', iat: nowSec, exp: nowSec + 600 }, secret);
  assert.equal((await call(STEAM, { env, headers: { authorization: `Bearer ${valid}` } })).status, 200);
  assert.equal((await call(STEAM, { env, headers: { 'x-api-key': valid } })).status, 200);

  // Boundary allowed: iat === nowSec + 60 and exp - iat === 3600
  const boundaryToken = signSessionToken({ v: 1, sub: 'u', iat: nowSec + 60, exp: nowSec + 3660 }, secret);
  assert.equal((await call(STEAM, { env, headers: { authorization: `Bearer ${boundaryToken}` } })).status, 200);

  // Non-canonical trailing bits in 43-char base64url signature (last char encodes 2 unused LSB bits)
  const parts = valid.split('.');
  const lastChar = parts[2].slice(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const nonCanonicalChar = alphabet[alphabet.indexOf(lastChar) ^ 1];
  const nonCanonicalSigToken = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}${nonCanonicalChar}`;

  const shortSig = `${parts[0]}.${parts[1]}.${Buffer.alloc(31, 1).toString('base64url')}`;
  const longSig = `${parts[0]}.${parts[1]}.${Buffer.alloc(33, 1).toString('base64url')}`;
  const wrongSecret = signSessionToken({ v: 1, sub: 'user_42', iat: nowSec, exp: nowSec + 300 }, 'other-secret');
  const tamperedPayload = `${parts[0]}.${Buffer.from(JSON.stringify({ v: 1, sub: 'admin', iat: nowSec, exp: nowSec + 600 })).toString('base64url')}.${parts[2]}`;

  const invalidTokens = [
    signSessionToken({ v: 1, sub: 'u', iat: nowSec - 60, exp: nowSec }, secret), // expired (exp === nowSec)
    signSessionToken({ v: 1, sub: 'u', iat: nowSec - 60, exp: nowSec - 1 }, secret), // expired
    signSessionToken({ v: 1, sub: 'u', iat: nowSec + 61, exp: nowSec + 300 }, secret), // future iat > now + 60
    signSessionToken({ v: 1, sub: 'u', iat: nowSec, exp: nowSec + 3601 }, secret), // over-TTL > 3600
    signSessionToken({ v: 1, sub: 'u', iat: nowSec + 20, exp: nowSec + 20 }, secret), // exp === iat
    signSessionToken({ v: 1, sub: 'u', iat: nowSec + 30, exp: nowSec + 10 }, secret), // exp < iat
    signSessionToken({ v: 1, sub: '', iat: nowSec, exp: nowSec + 300 }, secret), // empty sub
    signSessionToken({ v: 1, sub: '   ', iat: nowSec, exp: nowSec + 300 }, secret), // whitespace sub
    signSessionToken({ v: 1, sub: 'a'.repeat(201), iat: nowSec, exp: nowSec + 300 }, secret), // sub > 200
    signSessionToken({ v: 1, iat: nowSec, exp: nowSec + 300 }, secret), // missing sub
    signSessionToken({ v: 2, sub: 'u', iat: nowSec, exp: nowSec + 300 }, secret), // wrong v
    signSessionToken({ v: 1, sub: 'u', iat: nowSec + 0.5, exp: nowSec + 300 }, secret), // non-integer iat
    wrongSecret,
    tamperedPayload,
    nonCanonicalSigToken,
    shortSig,
    longSig,
    `tpc1.${parts[1]}`, // 2 parts
    `tpc1.${parts[1]}.${parts[2]}.extra`, // 4 parts
    `tpc1.${parts[1]}+bad.${parts[2]}`, // non-base64url
  ];
  for (const bad of invalidTokens) {
    const res = await call(STEAM, { env, headers: { authorization: `Bearer ${bad}` } });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: 'unauthorized' });
  }
  // tpc1.* rejected when HMAC secret is absent even if static key / verify URL are set
  assert.equal((await call(STEAM, {
    env: { CATALOG_EDGE_API_KEYS: 'k1', TOUCHED_AUTH_VERIFY_URL: VERIFY_URL },
    headers: { authorization: `Bearer ${valid}` },
  })).status, 401);

  assert.equal(calls.filter(c => c.url.pathname === '/api/catalog/token').length, 0);
});

test('Path B: validates comma-separated static CATALOG_EDGE_API_KEYS and prioritizes them over Path C', async t => {
  const { call, calls } = setup(t);
  const env = {
    CATALOG_EDGE_API_KEYS: ' , first-key , second-key , tp_live_selfhost_static ',
    TOUCHED_AUTH_VERIFY_URL: VERIFY_URL,
  };

  assert.equal((await call(STEAM, { env, headers: { authorization: 'bearer first-key' } })).status, 200);
  assert.equal((await call(STEAM, { env, headers: { 'x-api-key': '  second-key  ' } })).status, 200);
  assert.equal((await call(STEAM, { env, headers: { authorization: 'Bearer tp_live_selfhost_static' } })).status, 200);
  assert.equal((await call(STEAM, { env, headers: { authorization: 'Bearer wrong-key' } })).status, 401);

  // Single static key without verify URL
  assert.equal((await call(STEAM, {
    env: { CATALOG_EDGE_API_KEYS: 'only-key' },
    headers: { authorization: 'Bearer only-key' },
  })).status, 200);
  assert.equal(calls.filter(c => c.url.pathname === '/api/catalog/token').length, 0);
});

test('Path C: verifies tp_live_* via TOUCHED_AUTH_VERIFY_URL, caches hashed key 60s, and fails closed on errors', async t => {
  let verifyMode = 'ok';
  const { call, calls, cache, warnings } = setup(t, (url, init) => {
    if (url.pathname === '/api/catalog/token') {
      const reqHeaders = new Headers(init?.headers);
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'manual');
      assert.equal(reqHeaders.get('accept'), 'application/json');
      assert.match(reqHeaders.get('authorization') ?? '', /^Bearer tp_live_/);
      if (verifyMode === 'ok') return Response.json({ ok: true });
      if (verifyMode === '401') return Response.json({ error: 'invalid' }, { status: 401 });
      if (verifyMode === '403') return Response.json({ error: 'forbidden' }, { status: 403 });
      if (verifyMode === '500') return new Response('err', { status: 500 });
      if (verifyMode === '503') return new Response('down', { status: 503 });
      if (verifyMode === '404') return new Response('missing', { status: 404 });
      if (verifyMode === '429') return new Response('rate', { status: 429 });
      if (verifyMode === '302') return Response.redirect('https://other.example/login', 302);
      throw new Error('network_failure');
    }
    return Response.json({ items: [{ id: 123, name: 'Game', tiny_image: 'https://cdn.steamstatic.com/thumb.jpg' }] });
  });

  const rawKey = 'tp_live_user_secret_key_01';
  const hmacSecret = 'fp-hmac-secret';
  const envWithHmac = { TOUCHED_AUTH_VERIFY_URL: VERIFY_URL, CATALOG_EDGE_HMAC_SECRET: hmacSecret };

  // First call hits verify URL and caches hashed key
  const first = await call(STEAM, { env: envWithHmac, headers: { authorization: `Bearer ${rawKey}` } });
  assert.equal(first.status, 200);
  const expectedHmacHex = createHmac('sha256', hmacSecret).update(`touched-catalog-key-fp-v1|${rawKey}`).digest('hex');
  const expectedCacheUrl = `https://catalog-auth-cache.internal/v1/key/${expectedHmacHex}`;
  const authCacheEntry = cache.get(expectedCacheUrl);
  assert.ok(authCacheEntry);
  assert.equal(authCacheEntry.headers.get('cache-control'), 'public, max-age=60');
  assert.deepEqual(await authCacheEntry.clone().json(), { ok: true });

  // Raw key never appears in cache keys or cached payloads
  for (const [k, v] of cache.entries()) {
    assert.ok(!k.includes(rawKey));
    assert.ok(!(await v.clone().text()).includes(rawKey));
  }

  // Second call hits auth cache with 0 verify calls
  const second = await call(STEAM, { env: envWithHmac, headers: { 'x-api-key': rawKey } });
  assert.equal(second.status, 200);
  assert.equal(calls.filter(c => c.url.pathname === '/api/catalog/token').length, 1);

  // Without HMAC secret, SHA-256 fingerprint is used; loopback verify URL works
  const rawKey2 = 'tp_live_user_secret_key_02';
  const loopbackEnv = { TOUCHED_AUTH_VERIFY_URL: 'http://127.0.0.1:4100/api/catalog/token' };
  assert.equal((await call(STEAM, { env: loopbackEnv, headers: { authorization: `Bearer ${rawKey2}` } })).status, 200);
  const expectedShaHex = createHash('sha256').update(`touched-catalog-key-fp-v1|${rawKey2}`).digest('hex');
  assert.ok(cache.has(`https://catalog-auth-cache.internal/v1/key/${expectedShaHex}`));

  for (const validLoopback of ['http://localhost:4100/api/catalog/token', 'http://[::1]:4100/api/catalog/token']) {
    const k = `tp_live_loop_${validLoopback.length}`;
    assert.equal((await call(STEAM, {
      env: { TOUCHED_AUTH_VERIFY_URL: validLoopback },
      headers: { authorization: `Bearer ${k}` },
    })).status, 200);
  }

  // Malformed tp_live_* -> 401 invalid_api_key without verify fetch
  const verifyCountBeforeBad = calls.filter(c => c.url.pathname === '/api/catalog/token').length;
  for (const malformed of ['tp_live_', 'tp_live_bad!key', `tp_live_${'x'.repeat(257)}`]) {
    const res = await call(STEAM, { env: envWithHmac, headers: { authorization: `Bearer ${malformed}` } });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: 'invalid_api_key' });
  }
  assert.equal(calls.filter(c => c.url.pathname === '/api/catalog/token').length, verifyCountBeforeBad);

  // 401 / 403 -> 401 invalid_api_key (not cached)
  for (const mode of ['401', '403']) {
    verifyMode = mode;
    const k = `tp_live_rejected_${mode}`;
    const r1 = await call(STEAM, { env: envWithHmac, headers: { authorization: `Bearer ${k}` } });
    assert.equal(r1.status, 401);
    assert.deepEqual(await r1.json(), { error: 'invalid_api_key' });
    const hex = createHmac('sha256', hmacSecret).update(`touched-catalog-key-fp-v1|${k}`).digest('hex');
    assert.equal(cache.has(`https://catalog-auth-cache.internal/v1/key/${hex}`), false);
  }

  // 500, 503, 404, 429, 302, network error -> 503 auth_verification_unavailable (not cached, key never logged)
  for (const mode of ['500', '503', '404', '429', '302', 'throw']) {
    verifyMode = mode;
    const k = `tp_live_outage_${mode}`;
    const r = await call(STEAM, { env: envWithHmac, headers: { authorization: `Bearer ${k}` } });
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: 'auth_verification_unavailable' });
    const hex = createHmac('sha256', hmacSecret).update(`touched-catalog-key-fp-v1|${k}`).digest('hex');
    assert.equal(cache.has(`https://catalog-auth-cache.internal/v1/key/${hex}`), false);
    assert.ok(!warnings.join('\n').includes(k));
  }
});

test('runs auth check strictly BEFORE caches.default, method checks, and query validation', async t => {
  const { call, calls, cache } = setup(t);
  const env = { CATALOG_EDGE_API_KEYS: 'warm-key' };
  const authHeaders = { authorization: 'Bearer warm-key' };

  // Warm search cache and extract cache
  const warmSearch = await call(STEAM, { env, headers: authHeaders });
  assert.equal(warmSearch.status, 200);
  const warmExtract = await call('/v1/extract?url=' + encodeURIComponent('https://book.example/item/1'), { env, headers: authHeaders });
  assert.equal(warmExtract.status, 200);
  assert.equal(cache.size, 2);
  const upstreamBeforeUnauth = calls.length;

  // Unauthenticated / invalid-auth requests for exact cached URLs, wrong methods, and invalid queries MUST return 401
  for (const path of [
    STEAM,
    '/v1/extract?url=' + encodeURIComponent('https://book.example/item/1'),
    '/v1/steam/search?q=',
  ]) {
    assert.equal((await call(path, { env })).status, 401);
    assert.equal((await call(path, { env, headers: { authorization: 'Bearer wrong' } })).status, 401);
  }
  assert.equal((await call(STEAM, { method: 'POST', env })).status, 401);
  assert.equal((await call('/v1/extract', { method: 'DELETE', env })).status, 401);
  assert.equal(calls.length, upstreamBeforeUnauth);
});

test('supports comma-separated ALLOWED_ORIGINS including https://dev.touched.page while blocking forged origins', async t => {
  const { call } = setup(t);
  const secret = 'dev-origin-hmac-secret';
  const env = {
    ALLOWED_ORIGINS: 'https://touched.page,https://dev.touched.page',
    CATALOG_EDGE_HMAC_SECRET: secret,
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const token = signSessionToken({ v: 1, sub: 'u_dev', iat: nowSec, exp: nowSec + 300 }, secret);
  const devOrigin = 'https://dev.touched.page';

  // Allowed dev origin with valid HMAC session token -> 200 + reflected ACAO
  const okDev = await call(STEAM, {
    origin: devOrigin,
    env,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(okDev.status, 200);
  assert.equal(okDev.headers.get('access-control-allow-origin'), devOrigin);

  // Allowed dev origin OPTIONS preflight -> 204 + reflected ACAO
  const preDev = await call(STEAM, {
    origin: devOrigin,
    method: 'OPTIONS',
    env,
    headers: {
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'Authorization',
    },
  });
  assert.equal(preDev.status, 204);
  assert.equal(preDev.headers.get('access-control-allow-origin'), devOrigin);

  // Allowed dev origin without credentials -> 401 unauthorized
  const unauthDev = await call(STEAM, { origin: devOrigin, env });
  assert.equal(unauthDev.status, 401);
  assert.deepEqual(await unauthDev.json(), { error: 'unauthorized' });

  // Forged origins even with valid credentials -> 403 without ACAO
  for (const badOrigin of [
    'https://evil.example',
    'https://dev.touched.page.evil.example',
    'http://dev.touched.page',
  ]) {
    const blocked = await call(STEAM, {
      origin: badOrigin,
      env,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(blocked.status, 403);
    assert.deepEqual(await blocked.json(), { error: 'origin_not_allowed' });
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);
  }
});
