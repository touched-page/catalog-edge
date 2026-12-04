<div align="center">

# touched-page / catalog-edge

**面向 [touched.page](https://touched.page) 与 [`touched-node`](https://github.com/touched-page/touched-node) 的独立 Cloudflare Worker：84 个认证来源跨媒介元数据解析与免密钥联邦目录搜索。**

[![CI](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml/badge.svg)](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/runtime-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![Verified Sources](https://img.shields.io/badge/sources-84%20verified-2563EB)](./src/shared/verified-sources-data.ts) [![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3B82F6)](./LICENSE) [![Docs](https://img.shields.io/badge/docs-touched--page.github.io-0F172A)](https://touched-page.github.io/guide/architecture)

[English](./README.md) | 简体中文 | [自建部署文档](https://touched-page.github.io/zh/guide/self-hosting) | [系统架构](https://touched-page.github.io/zh/guide/architecture) | [开放协议](https://touched-page.github.io/zh/guide/protocol)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://touched-page.github.io/screenshots/zh/url-extract-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://touched-page.github.io/screenshots/zh/url-extract-light.png" />
  <img alt="touched.page 通过 catalog-edge 实现站内粘贴 URL 解析入库" src="https://touched-page.github.io/screenshots/zh/url-extract-light.png" />
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://touched-page.github.io/screenshots/zh/catalog-search-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://touched-page.github.io/screenshots/zh/catalog-search-light.png" />
  <img alt="touched.page 通过 catalog-edge 实现免密钥联邦目录搜索" src="https://touched-page.github.io/screenshots/zh/catalog-search-light.png" />
</picture>

---

## 定位与特点

`catalog-edge` 是一个**零运行时 npm 依赖**的独立 Cloudflare Worker，专门承接非 CORS 目录检索与防 SSRF 的三层 URL 元数据解析，让 [`touched-node`](https://github.com/touched-page/touched-node) 与云端核心服务保持 **0 次外部目录 HTTP 出站请求**。它仅返回结构化作品候选 JSON 与可选 10 分钟 HMAC `catalogSig` 签名，绝不代理、托管或缓存原始 HTML 与封面图片字节。

## 架构流程

```mermaid
flowchart LR
  Client["新建工作室 (/works/search) · PWA /share · CLI"] -- "Bearer tpc1.* / API Key" --> Gate["默认拒绝鉴权与精确 Origin 校验"]
  Gate --> Cache["边缘缓存（搜索 24h / 解析 3h · 仅存无签名元数据）"]
  Cache --> Search["免密钥与可选密钥目录搜索"]
  Cache --> Extract["三层防 SSRF 链接解析 /v1/extract（84 个认证来源）"]
  Extract -- "遇到 WAF / 登录墙" --> Blocked["status: challenge_blocked（立即停止）"]
  Search --> Sign["可选 10 分钟 HMAC catalogSig（仅返回结构化 JSON）"]
  Extract --> Sign
```

## 一键部署到 Cloudflare Workers

[![一键部署到 Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge)

部署完成后，在 Cloudflare 控制台（或下方 Wrangler CLI）写入 Worker 密钥，并在你的 `touched-node` `.env` 中配置 `CATALOG_EDGE_URL` 与共享 `CATALOG_EDGE_HMAC_SECRET` 即可启用。

## 命令行部署（`wrangler deploy`）

```bash
git clone https://github.com/touched-page/catalog-edge.git
cd catalog-edge
npm install

# 在 wrangler.toml 的 [vars] ALLOWED_ORIGINS 中填入你的节点域名（如 https://library.example.com）
npx wrangler secret put CATALOG_EDGE_HMAC_SECRET
# 可选静态密钥（逗号分隔）或上游搜索密钥：
# npx wrangler secret put CATALOG_EDGE_API_KEYS
# npx wrangler secret put TMDB_API_TOKEN

npx wrangler deploy
```

验证健康检查：

```bash
curl -s https://your-worker.workers.dev/healthz
# {"ok":true,"authRequired":true}
```

## 环境变量与密钥参考

公开来源白名单写在 `wrangler.toml` 的 `[vars]`；所有密钥必须通过 `wrangler secret put`（或本地不提交的 `.dev.vars`）配置，切勿提交到仓库。

| 变量 / 密钥 | 类型 | 说明 |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | `[vars]` | 逗号分隔的浏览器精确 Origin 白名单（如 `https://library.example.com,http://localhost:4411`，禁止通配符或路径） |
| `TOUCHED_AUTH_VERIFY_URL` | `[vars]` | 可选 `tp_live_...` 用户密钥回源校验地址（默认 `https://touched.page/api/catalog/token`，仅允许 `https:` 或回环 `http://`） |
| `CATALOG_EDGE_HMAC_SECRET` | Secret | 与 `touched-node` 或主站共享的专用 HMAC 密钥，用于本地校验 `tpc1.*` 令牌并签发 10 分钟 `catalogSig` |
| `CATALOG_EDGE_API_KEYS` | Secret | 可选逗号分隔静态 API Key（SHA-256 恒定时间比对，优先级高于 `TOUCHED_AUTH_VERIFY_URL`） |
| `TMDB_API_TOKEN` | Secret | 可选 TMDB 只读令牌，启用 `/v1/tmdb/search` 与 Tier 1 TMDB 链接解析 |
| `IGDB_CLIENT_ID` / `IGDB_CLIENT_SECRET` | Secret | 可选 Twitch/IGDB 凭据，启用 `/v1/igdb/search` |
| `GOOGLE_BOOKS_API_KEY` | Secret | 可选 Google Books 密钥，用于 `/v1/fallback/search` 与 Tier 1 Google Books 解析 |

## 接口与 84 站点覆盖范围

| 接口 | 覆盖范围 | 可选密钥 |
| --- | --- | --- |
| `GET /healthz` | 免鉴权健康检查（`{"ok":true,"authRequired":true}`，`Cache-Control: no-store`） | — |
| `GET` / `POST /v1/extract` | 三层防 SSRF 权威元数据解析，覆盖 **84 个认证来源**：Tier 1 官方 API（Steam、Bangumi、VNDB、TMDB、RanobeDB、小説家になろう/Novel18、MangaUpdates、OpenLibrary、IMDb、Apple/iTunes、Google Books、MusicBrainz），Tier 2 中日韩图书、网文与轻小说文库（起点、微信读书、晋江、番茄、轻小说文库、BookWalker、Kakuyomu、Naver Series、Novelpia、日本国立国会图书馆等）及 Galgame/NeoDB 同级站点（ErogameScape、2DFan、DLsite 等），Tier 3 播客 RSS XML 与 schema.org / Open Graph | `TMDB_API_TOKEN`、`GOOGLE_BOOKS_API_KEY` |
| `GET /v1/keyless/search`（及 `/v1/<provider>/search`） | 10 个全球免密钥目录源（RanobeDB、小説家になろう、OpenLibrary、MangaUpdates、AniList、IMDb、MAL/Jikan、GOG、Apple Podcasts、MusicBrainz）+ 5 个中日韩书库源（微信读书、起点、Naver Series、Novelpia、BookWalker） | — |
| `GET /v1/steam/search` | Steam 商店搜索 | — |
| `GET /v1/tmdb/search` | TMDB 综合搜索 | `TMDB_API_TOKEN` |
| `GET /v1/igdb/search` | Twitch OAuth 与 IGDB 游戏搜索 | `IGDB_CLIENT_ID`、`IGDB_CLIENT_SECRET` |
| `GET /v1/fallback/search` | Bangumi、VNDB、iTunes、Google Books 超时回退搜索 | `GOOGLE_BOOKS_API_KEY` |

## 默认拒绝（Fail-Closed）鉴权与缓存

所有 `/v1/*` 接口在 `OPTIONS` 预检之后立刻执行默认拒绝鉴权——严格早于边缘缓存读取、参数解析和上游请求。当 `CATALOG_EDGE_HMAC_SECRET`、`CATALOG_EDGE_API_KEYS` 与有效 `TOUCHED_AUTH_VERIFY_URL` 均未配置时，直接返回 `503 catalog_auth_not_configured`。

1. **短时效 HMAC 会话令牌（`tpc1.<payload>.<sig>`）**：使用 `CATALOG_EDGE_HMAC_SECRET` 在边缘本地校验（`HMAC-SHA256` 签名 `touched-catalog-auth-v1|<payload>`，有效期 `<= 3600s`，时钟偏差 `<= 60s`），零回源开销。
2. **静态 Worker API Keys（`CATALOG_EDGE_API_KEYS`）**：SHA-256 恒定时间校验，适合单人自建节点或自动化脚本。
3. **用户 API Key（`tp_live_...`，经由 `TOUCHED_AUTH_VERIFY_URL`）**：回源校验后以哈希指纹缓存 60 秒（`touched-catalog-key-fp-v1|<key>`），上游故障时 fail-closed 返回 `503`。

边缘缓存仅保存无凭据、无签名的结构化元数据（搜索 24 小时、解析成功 3 小时、`challenge_blocked`/异常 5 分钟）；每次响应给调用方均为 `Cache-Control: private, no-store`、`Vary: Origin, Authorization`，并实时签发 10 分钟有效的 `catalogSig`。

## 合规说明、使用条款与站点退出（Opt-Out）

- **仅限公开链接预览元数据**：`catalog-edge` 仅在用户主动输入链接或搜索词时，提取公开可访问的书目元数据（标题、创作者、年份、规范链接与封面地址）。
- **零付费墙、登录墙或 WAF 绕过**：Worker 不携带用户登录 Cookie、不破解验证码、不绕过 Cloudflare/WAF/登录限制；遇到拦截时立即如实返回 `status: "challenge_blocked"` 并停止请求。
- **零图片托管与 HTML 归档**：封面地址仅保留上游链接引用，不代理、不转存封面图片字节，也不缓存原始网页 HTML。
- **部署者责任与退出联系**：任何自行部署本 Worker 的运营者须自行确保开启鉴权与合理限流、遵守当地法律法规及目标站点使用条款，并响应站方的退出或移除请求。如需将域名从官方托管实例（`https://catalog.touched.page`）排除，请通过 `https://touched.page/guidelines` 所列联系方式通知我们。

## 本地开发与验证（Node 24）

测试仅依赖 Node 24 内置模块与模拟上游响应，无需安装运行时依赖或联网：

```bash
npm test
npx tsc --noEmit
npx wrangler deploy --dry-run
```

## 开源生态矩阵

| 仓库 | 协议 | 定位 | 文档与在线工具 |
| --- | --- | --- | --- |
| [`touched-page/touched-node`](https://github.com/touched-page/touched-node) | `AGPL-3.0` | 单人自建个人媒体库与博客（评价 + 随笔），内置嵌入式 PGlite / PostgreSQL、`/t/:id` 主题页与 `/mcp`，可选对接独立 [`catalog-edge`](https://github.com/touched-page/catalog-edge) | [自建部署](https://touched-page.github.io/zh/guide/self-hosting) · [系统架构](https://touched-page.github.io/zh/guide/architecture) |
| [`touched-page/catalog-edge`](https://github.com/touched-page/catalog-edge) | `AGPL-3.0` | 独立 Cloudflare Worker 目录边缘服务：覆盖 84 个认证来源的防 SSRF 链接解析（`/v1/extract`）、免密钥与中日韩书库联邦搜索及可选 HMAC `catalogSig` 签名（零运行时依赖） | [一键部署](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge) · [系统架构](https://touched-page.github.io/zh/guide/architecture) |
| [`touched-page/extension`](https://github.com/touched-page/extension) | `AGPL-3.0` | 可选 Chrome / Edge（MV3）采集伴侣，用于 Cloudflare/WAF/需登录站点与浏览时一键收录（`84` 个认证来源 + `v1.2.0` 12 站点 14 条声明式规则） | [扩展指南](https://touched-page.github.io/zh/guide/extension) · [规则校验器](https://touched-page.github.io/zh/guide/extension#%E5%9C%A8%E7%BA%BF%E8%A7%84%E5%88%99%E5%8C%85%E6%A0%A1%E9%AA%8C%E4%B8%8E-url-%E6%B5%8B%E8%AF%95%E5%99%A8) |
| [`touched-page/touched-android`](https://github.com/touched-page/touched-android) | `AGPL-3.0` | 轻量级 Android 薄壳客户端（桌面短名 `touched`），配合 Mobile PWA `/share` 与 [`catalog-edge`](https://github.com/touched-page/catalog-edge)，支持系统分享直收、端侧零跨域桥接与原生软切页 | [Android 客户端](https://touched-page.github.io/zh/guide/android) · [下载 APK](https://github.com/touched-page/touched-android/releases/download/v0.1.0-preview.1/touched-android-v0.1.0-preview.1.apk) |
| [`touched-page/touched-frontend`](https://github.com/touched-page/touched-frontend) | `Apache-2.0` | 零数据库 Vercel 独立前端模板（`我 · 随笔 · 库`）与 `<touched-work-card>` 独立嵌入卡片 | [前端与卡片](https://touched-page.github.io/zh/guide/frontend) |
| [`touched-page/extension-store`](https://github.com/touched-page/extension-store) | `Apache-2.0` | 社区声明式站点规则商店注册表（`registry.json` + 自动 ReDoS/徽标/Schema 校验） | [提交规则 PR](https://touched-page.github.io/zh/guide/extension#%E6%8F%90%E4%BA%A4%E4%BD%A0%E7%9A%84%E7%AB%99%E7%82%B9%E8%A7%84%E5%88%99) |
| [`touched-page/mcp`](https://github.com/touched-page/mcp) | `Apache-2.0` | 官方 Model Context Protocol (MCP) 服务端（远程 Streamable HTTP `/mcp` + 本地 `stdio` CLI，12 个安全工具） | [MCP 指南](https://touched-page.github.io/zh/guide/mcp) |
| [`touched-page/touched-page.github.io`](https://github.com/touched-page/touched-page.github.io) | `Apache-2.0` | 官方网站、产品理念、系统架构、`touched.json v1` 演练场与规则/徽标校验器 | [中文文档](https://touched-page.github.io/zh/) · [协议演练场](https://touched-page.github.io/zh/guide/protocol#%E5%9C%A8%E7%BA%BF%E5%8D%8F%E8%AE%AE%E6%A0%A1%E9%AA%8C%E4%B8%8E%E9%A2%84%E8%A7%88%E6%BC%94%E7%BB%83%E5%9C%BA) |
| [`touched-page/.github`](https://github.com/touched-page/.github) | `Apache-2.0` | 开源组织主页、全生态 9 仓导航与社区协作约定 | [English](https://github.com/touched-page) · [简体中文](https://github.com/touched-page/.github/blob/main/profile/README.zh-CN.md) |

## 参与共建与协议

欢迎阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 提交新的站点解析器或搜索源。本项目采用 [GNU Affero General Public License v3.0（AGPL-3.0-only）](./LICENSE) 开源，并附带 [NOTICE](./NOTICE) 中的第 7(b) 条合理署名保留条款。
