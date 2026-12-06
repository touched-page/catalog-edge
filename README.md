<div align="center">

# touched-page / catalog-edge

Cloudflare Worker that searches public catalogs and fetches work details from pasted links for [touched.page](https://touched.page) and [`touched-node`](https://github.com/touched-page/touched-node).

[![CI](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml/badge.svg)](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/runtime-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3B82F6)](./LICENSE) [![Docs](https://img.shields.io/badge/docs-touched--page.github.io-0F172A)](https://touched-page.github.io/guide/self-hosting)

English | [简体中文](./README.zh-CN.md) | [Self-Hosting Guide](https://touched-page.github.io/guide/self-hosting) | [Architecture](https://touched-page.github.io/guide/architecture)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://touched-page.github.io/screenshots/en/url-extract-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://touched-page.github.io/screenshots/en/url-extract-light.png" />
  <img alt="Pasting a work link to prefill title, creator, and cover" src="https://touched-page.github.io/screenshots/en/url-extract-light.png" />
</picture>

---

## What It Does

- **Prefill works from links**: Paste a URL from dozens of game, film, book, anime, music, and podcast sites (such as Xbox, NeoDB, Steam, Bangumi, TMDB, IMDb, Goodreads, Open Library, Qidian, BookWalker, and Podcast RSS) to extract title, creator, year, and cover URL.
- **Search across catalogs**: Query public catalogs from one search box inside `/works/search` without needing extra browser extensions.
- **Metadata only**: Returns structured JSON metadata only—never archives raw pages, never proxies cover images, and stops cleanly when a site asks for login or verification.
- **Lightweight deployment**: Runs on Cloudflare Workers with zero runtime npm dependencies and supports one-click deployment.

## Quick Start (Cloudflare Workers)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge)

Or deploy with Wrangler CLI:

1. Clone the repository and install dev tools:

```bash
git clone https://github.com/touched-page/catalog-edge.git
cd catalog-edge
npm install
```

2. Add your `touched-node` domain to `ALLOWED_ORIGINS` in `wrangler.toml` and set your Worker secret:

```bash
npx wrangler secret put CATALOG_EDGE_API_KEYS
# To pair with touched-node or add optional TMDB / IGDB / Google Books keys, see the Self-Hosting Guide.
```

3. Deploy and verify:

```bash
npx wrangler deploy
curl -s https://your-worker.workers.dev/healthz
```

Then set `CATALOG_EDGE_URL` in your `touched-node` `.env` to point at your deployed Worker.

## Compliance & Opt-Out

- Fetches publicly accessible link-preview metadata on demand only, never bypasses paywalls, logins, or CAPTCHAs, and never hosts or proxies cover images.
- Operators running their own instance are responsible for authentication, rate limits, and respecting upstream Terms of Service. To request domain exclusion from the hosted endpoint (`https://catalog.touched.page`), use the contact details at [https://touched.page/guidelines](https://touched.page/guidelines).

## Local Checks & Docs

- Main site: [https://touched.page](https://touched.page)
- Self-hosting & configuration details: [Online Guide](https://touched-page.github.io/guide/self-hosting)

```bash
npm test && npx tsc --noEmit && npx wrangler deploy --dry-run
```

## Ecosystem

| Repository | License | What it does | Docs |
| --- | --- | --- | --- |
| [`touched-page/touched-app`](https://github.com/touched-page/touched-app) | `AGPL-3.0` | Cross-platform `touched` app for Windows, macOS, Linux, Android, and iOS with offline reading, local game scanning, share-to-add, local poster export, and node switching | [App Guide](https://touched-page.github.io/guide/app) · [Releases](https://github.com/touched-page/touched-app/releases) |
| [`touched-page/touched-node`](https://github.com/touched-page/touched-node) | `AGPL-3.0` | Self-hosted personal media library and blog with Docker, RSS, `touched.json`, and built-in MCP | [Self-Hosting](https://touched-page.github.io/guide/self-hosting) |
| [`touched-page/catalog-edge`](https://github.com/touched-page/catalog-edge) | `AGPL-3.0` | Cloudflare Worker for searching public catalogs and reading work details from pasted links | [1-Click Deploy](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge) |
| [`touched-page/extension`](https://github.com/touched-page/extension) | `AGPL-3.0` | Optional Chrome and Edge extension for one-click saving and rating while browsing | [Extension Guide](https://touched-page.github.io/guide/extension) |
| [`touched-page/touched-frontend`](https://github.com/touched-page/touched-frontend) | `Apache-2.0` | Customizable Vercel personal blog template and embeddable `<touched-work-card>` widget | [Frontend Guide](https://touched-page.github.io/guide/frontend) |
| [`touched-page/extension-store`](https://github.com/touched-page/extension-store) | `Apache-2.0` | Community directory of plain-JSON site capture rules for the browser extension | [Submit a Rule](https://touched-page.github.io/guide/extension#submit-a-site-rule-pr) |
| [`touched-page/mcp`](https://github.com/touched-page/mcp) | `Apache-2.0` | Official MCP server connecting your library and taste profile to Claude, Cursor, and OpenCode | [MCP Guide](https://touched-page.github.io/guide/mcp) |
| [`touched-page/feedback`](https://github.com/touched-page/feedback) | — | Public bug reports, product feedback, and feature requests for `touched.page` | [Open Issue](https://github.com/touched-page/feedback/issues) |
| [`touched-page/touched-page.github.io`](https://github.com/touched-page/touched-page.github.io) | `Apache-2.0` | Official website, guides, open protocol docs, and browser tools | [Docs](https://touched-page.github.io/) · [Playground](https://touched-page.github.io/guide/protocol#interactive-protocol-playground) |
| [`touched-page/.github`](https://github.com/touched-page/.github) | `Apache-2.0` | Organization profile and repository directory | [Profile](https://github.com/touched-page) |

## License

Released under [AGPL-3.0-only](./LICENSE) with attribution terms in [NOTICE](./NOTICE). See [CONTRIBUTING.md](./CONTRIBUTING.md) to contribute.
