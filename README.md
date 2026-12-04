<div align="center">

# touched-page / catalog-edge

**84-site cross-medium metadata extractor & keyless catalog search on Cloudflare Workers for [touched.page](https://touched.page) and [`touched-node`](https://github.com/touched-page/touched-node).**

[![CI](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml/badge.svg)](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/runtime-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![Verified Sources](https://img.shields.io/badge/sources-84%20verified-2563EB)](./src/shared/verified-sources-data.ts) [![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3B82F6)](./LICENSE) [![Docs](https://img.shields.io/badge/docs-touched--page.github.io-0F172A)](https://touched-page.github.io/guide/architecture)

English | [简体中文](./README.zh-CN.md) | [Self-Hosting Guide](https://touched-page.github.io/guide/self-hosting) | [Architecture](https://touched-page.github.io/guide/architecture) | [Open Protocol](https://touched-page.github.io/guide/protocol)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://touched-page.github.io/screenshots/en/url-extract-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://touched-page.github.io/screenshots/en/url-extract-light.png" />
  <img alt="touched.page URL-paste extraction powered by catalog-edge" src="https://touched-page.github.io/screenshots/en/url-extract-light.png" />
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://touched-page.github.io/screenshots/en/catalog-search-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://touched-page.github.io/screenshots/en/catalog-search-light.png" />
  <img alt="touched.page federated catalog search powered by catalog-edge" src="https://touched-page.github.io/screenshots/en/catalog-search-light.png" />
</picture>

---

## Overview

`catalog-edge` is a standalone Cloudflare Worker with **zero runtime npm dependencies**. It offloads non-CORS catalog searches and SSRF-hardened URL metadata extraction from [`touched-node`](https://github.com/touched-page/touched-node) and `touched.page`, keeping core application servers at **0 outbound external catalog HTTP requests**. It returns normalized bibliographic JSON and optional 10-minute HMAC `catalogSig` signatures only—never proxying or hosting raw HTML or cover image bytes.

## Architecture

```mermaid
flowchart LR
  Client["Add Work Studio (/works/search) · PWA /share · CLI"] -- "Bearer tpc1.* / API Key" --> Gate["Fail-Closed Auth & Exact Origin Gate"]
  Gate --> Cache["Edge Cache (24h Search / 3h Extract · Unsigned Metadata Only)"]
  Cache --> Search["Keyless & Keyed Catalog Providers"]
  Cache --> Extract["3-Tier SSRF-Hardened /v1/extract (84 Verified Sources)"]
  Extract -- "WAF / Login Wall" --> Blocked["status: challenge_blocked (Honest Stop)"]
  Search --> Sign["Optional 10m HMAC catalogSig (Normalized JSON Only)"]
  Extract --> Sign
```

## 1-Click Deploy to Cloudflare Workers

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge)

After deploying, set your Worker secrets in the Cloudflare dashboard (or with Wrangler below) and configure `CATALOG_EDGE_URL` + `CATALOG_EDGE_HMAC_SECRET` in your `touched-node` `.env`.

## CLI Deployment (`wrangler deploy`)

```bash
git clone https://github.com/touched-page/catalog-edge.git
cd catalog-edge
npm install

# Edit wrangler.toml -> [vars] ALLOWED_ORIGINS to include your node origin (e.g. https://library.example.com)
npx wrangler secret put CATALOG_EDGE_HMAC_SECRET
# Optional static API keys (comma-separated) or upstream provider keys:
# npx wrangler secret put CATALOG_EDGE_API_KEYS
# npx wrangler secret put TMDB_API_TOKEN

npx wrangler deploy
```

Verify the deployed Worker:

```bash
curl -s https://your-worker.workers.dev/healthz
# {"ok":true,"authRequired":true}
```

## Configuration Reference

Keep public origins in `wrangler.toml` (`[vars]`). Store all secrets using `wrangler secret put` (or untracked `.dev.vars` locally), never in source control.

| Variable / Secret | Kind | Purpose |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | `[vars]` | Comma-separated exact HTTPS origins allowed for browser CORS (e.g. `https://library.example.com,http://localhost:4411`; no wildcards or paths) |
| `TOUCHED_AUTH_VERIFY_URL` | `[vars]` | Optional upstream endpoint verifying `tp_live_...` user keys (defaults to `https://touched.page/api/catalog/token`; `https:` or loopback `http://`) |
| `CATALOG_EDGE_HMAC_SECRET` | Secret | Shared secret with `touched-node` / hub to verify short-lived `tpc1.*` Bearer tokens and sign 10-minute `catalogSig` candidate payloads |
| `CATALOG_EDGE_API_KEYS` | Secret | Optional comma-separated static API keys (constant-time SHA-256 check; evaluated before `TOUCHED_AUTH_VERIFY_URL`) |
| `TMDB_API_TOKEN` | Secret | Optional TMDB Read Access Token enabling `/v1/tmdb/search` and Tier 1 TMDB URL extraction |
| `IGDB_CLIENT_ID` / `IGDB_CLIENT_SECRET` | Secret | Optional Twitch/IGDB credentials enabling `/v1/igdb/search` |
| `GOOGLE_BOOKS_API_KEY` | Secret | Optional Google Books key for `/v1/fallback/search` and Tier 1 Google Books extraction |

## Routes & 84-Site Coverage

| Route | Upstream Scope | Optional Secrets |
| --- | --- | --- |
| `GET /healthz` | Unauthenticated health check (`{"ok":true,"authRequired":true}`, `Cache-Control: no-store`) | — |
| `GET` / `POST /v1/extract` | 3-tier SSRF-hardened metadata extractor covering **84 verified authoritative sources**: Tier 1 official APIs (Steam, Bangumi, VNDB, TMDB, RanobeDB, Syosetsu/Novel18, MangaUpdates, OpenLibrary, IMDb, Apple/iTunes, Google Books, MusicBrainz), Tier 2 CN/JP/KR books, web novels & light novel bunkos (Qidian, WeRead, JJWXC, Fanqie, Wenku8, BookWalker, Kakuyomu, Naver Series, Novelpia, NDL, etc.), Galgame & NeoDB sites (ErogameScape, 2DFan, DLsite, etc.), Tier 3 Podcast RSS XML & schema.org / Open Graph | `TMDB_API_TOKEN`, `GOOGLE_BOOKS_API_KEY` |
| `GET /v1/keyless/search` (and `/v1/<provider>/search`) | 10 global keyless providers (RanobeDB, Syosetsu, OpenLibrary, MangaUpdates, AniList, IMDb, MAL/Jikan, GOG, Apple Podcasts, MusicBrainz) + 5 CJK/KR book providers (WeRead, Qidian, Naver Series, Novelpia, BookWalker) | — |
| `GET /v1/steam/search` | Steam Store search | — |
| `GET /v1/tmdb/search` | TMDB multi search | `TMDB_API_TOKEN` |
| `GET /v1/igdb/search` | Twitch OAuth + IGDB games search | `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET` |
| `GET /v1/fallback/search` | Timeout fallback for Bangumi, VNDB, iTunes, Google Books | `GOOGLE_BOOKS_API_KEY` |

## Fail-Closed Authentication & Caching

All `/v1/*` endpoints run fail-closed authentication immediately after `OPTIONS` preflight—before edge cache lookups, query/body parsing, or any upstream fetch. If none of `CATALOG_EDGE_HMAC_SECRET`, `CATALOG_EDGE_API_KEYS`, or a valid `TOUCHED_AUTH_VERIFY_URL` is configured, `/v1/*` returns `503 catalog_auth_not_configured`.

1. **Short-lived HMAC session token (`tpc1.<payload>.<sig>`)**: Verified locally with `CATALOG_EDGE_HMAC_SECRET` (`HMAC-SHA256` over `touched-catalog-auth-v1|<payload>`, TTL `<= 3600s`, clock skew `<= 60s`), zero origin roundtrips.
2. **Static Worker API Keys (`CATALOG_EDGE_API_KEYS`)**: Constant-time SHA-256 verification for single-user nodes, scripts, or CLI callers.
3. **User API Key (`tp_live_...` via `TOUCHED_AUTH_VERIFY_URL`)**: Verified upstream with a 60s hashed fingerprint cache (`touched-catalog-key-fp-v1|<key>`); upstream outages fail closed with `503`.

Normalized unsigned metadata is stored in Cloudflare Cache API (`24h` for search, `3h` for successful extraction, `5m` for `challenge_blocked`/errors). Every caller response sets `Cache-Control: private, no-store`, `Vary: Origin, Authorization`, and freshly signed 10-minute `catalogSig` tokens.

## Compliance, Terms of Service & Opt-Out

- **Public link-preview metadata only**: `catalog-edge` resolves user-supplied URLs and catalog queries into basic bibliographic fields (title, creator, release year, canonical URL, cover URL) on demand.
- **Zero paywall, login, or WAF bypass**: The Worker never sends user session cookies, never solves CAPTCHAs, and never attempts to evade Cloudflare, WAF, or authentication walls. Blocked responses immediately return `status: "challenge_blocked"` and stop.
- **Zero image hosting or HTML archiving**: Cover URLs are returned as upstream references only; raw HTML and image bytes are never proxied or persisted.
- **Deployer responsibility & opt-out**: Anyone operating an instance of `catalog-edge` is responsible for keeping authentication enabled, setting conservative rate limits, complying with applicable laws and upstream websites' Terms of Service, and honoring site-owner opt-out or removal requests. To request exclusion of a domain from the official hosted endpoint (`https://catalog.touched.page`), contact the address listed at `https://touched.page/guidelines`.

## Local Development (Node 24)

Tests run directly on Node 24 built-ins with mocked upstream responses—no network access or runtime packages required:

```bash
npm test
npx tsc --noEmit
npx wrangler deploy --dry-run
```

## Ecosystem

| Repository | License | Role | Docs & Tools |
| --- | --- | --- | --- |
| [`touched-page/touched-node`](https://github.com/touched-page/touched-node) | `AGPL-3.0` | Single-user self-hosted Personal Media Library & blog (Reviews + Posts) with `/t/:id` topics, `/mcp`, embedded PGlite / PostgreSQL, and optional [`catalog-edge`](https://github.com/touched-page/catalog-edge) integration | [Self-Hosting](https://touched-page.github.io/guide/self-hosting) · [Architecture](https://touched-page.github.io/guide/architecture) |
| [`touched-page/catalog-edge`](https://github.com/touched-page/catalog-edge) | `AGPL-3.0` | Standalone Cloudflare Worker for 84-site SSRF-hardened URL metadata extraction (`/v1/extract`), keyless & CJK book federated search, and optional HMAC `catalogSig` signing (zero runtime deps) | [1-Click Deploy](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge) · [Architecture](https://touched-page.github.io/guide/architecture) |
| [`touched-page/extension`](https://github.com/touched-page/extension) | `AGPL-3.0` | Optional Chrome / Edge (MV3) companion for Cloudflare/login-walled sites & 1-click capture while browsing (`84` verified sources + `v1.2.0` 12-site / 14-rule starter pack with safe circular badges) | [Extension Guide](https://touched-page.github.io/guide/extension) · [Rule Validator](https://touched-page.github.io/guide/extension#interactive-rule-pack-validator) |
| [`touched-page/touched-android`](https://github.com/touched-page/touched-android) | `AGPL-3.0` | Lightweight Android thin-shell (`touched`) complementing Mobile PWA `/share` & [`catalog-edge`](https://github.com/touched-page/catalog-edge) with `ACTION_SEND`, zero-CORS on-device bridge & native Soft-Nav shell | [Android Shell](https://touched-page.github.io/guide/android) · [Preview APK](https://github.com/touched-page/touched-android/releases/download/v0.1.0-preview.1/touched-android-v0.1.0-preview.1.apk) |
| [`touched-page/touched-frontend`](https://github.com/touched-page/touched-frontend) | `Apache-2.0` | Zero-DB Vercel personal blog (`Me · Posts · Library`) & `<touched-work-card>` Web Component | [Frontend Guide](https://touched-page.github.io/guide/frontend) |
| [`touched-page/extension-store`](https://github.com/touched-page/extension-store) | `Apache-2.0` | Community declarative site-rules registry (`registry.json` + automated ReDoS/badge/schema validator) | [Submit Rule PR](https://touched-page.github.io/guide/extension#submit-a-site-rule-pr) |
| [`touched-page/mcp`](https://github.com/touched-page/mcp) | `Apache-2.0` | Official Model Context Protocol (MCP) server (Remote Streamable HTTP `/mcp` + local `stdio` CLI) with 12 safe tools | [MCP Guide](https://touched-page.github.io/guide/mcp) |
| [`touched-page/touched-page.github.io`](https://github.com/touched-page/touched-page.github.io) | `Apache-2.0` | Official site, manifesto, Open-Core architecture, `touched.json v1` playground & badge/rule validator | [Live Docs](https://touched-page.github.io/) · [Playground](https://touched-page.github.io/guide/protocol#interactive-protocol-playground) |
| [`touched-page/.github`](https://github.com/touched-page/.github) | `Apache-2.0` | Organization profile, 9-repo ecosystem index & community standards | [EN Profile](https://github.com/touched-page) · [简体中文](https://github.com/touched-page/.github/blob/main/profile/README.zh-CN.md) |

## Contributing & License

Read [CONTRIBUTING.md](./CONTRIBUTING.md) to propose new verified extractors or search providers. Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-only)](./LICENSE) with Section 7(b) attribution preservation in [NOTICE](./NOTICE).
