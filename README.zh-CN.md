<div align="center">

# touched-page / catalog-edge

面向 [touched.page](https://touched.page) 与 [`touched-node`](https://github.com/touched-page/touched-node) 的独立 Cloudflare Worker，用于站内目录搜索与粘贴链接自动读取作品信息。

[![CI](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml/badge.svg)](https://github.com/touched-page/catalog-edge/actions/workflows/ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/runtime-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3B82F6)](./LICENSE) [![Docs](https://img.shields.io/badge/docs-touched--page.github.io-0F172A)](https://touched-page.github.io/guide/self-hosting)

[English](./README.md) | 简体中文 | [自建部署文档](https://touched-page.github.io/zh/guide/self-hosting) | [系统架构](https://touched-page.github.io/zh/guide/architecture)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://touched-page.github.io/screenshots/zh/url-extract-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://touched-page.github.io/screenshots/zh/url-extract-light.png" />
  <img alt="粘贴作品链接自动提取标题、作者与封面" src="https://touched-page.github.io/screenshots/zh/url-extract-light.png" />
</picture>

---

## 核心功能

- **粘贴链接自动填表**：支持数十个常见游戏、影视、书籍、动画、音乐与播客站点（如 Xbox、NeoDB、Steam、Bangumi、TMDB、IMDb、Goodreads、起点、微信读书、BookWalker 与播客 RSS），自动提取标题、作者、年份与封面链接。
- **多源目录搜索**：在 `/works/search` 内一站搜索多个公开书影音游目录，无需先装浏览器扩展。
- **仅返回公开元数据**：只提取结构化书目字段，不缓存原始网页、不代理封面图片，遇到需要登录或人机验证的页面直接停止。
- **轻量易部署**：零运行时依赖，支持一键部署到自己的 Cloudflare Workers 账号。

## 三步快速部署（Cloudflare Workers）

[![一键部署到 Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge)

或使用 Wrangler 命令行部署：

1. 克隆仓库并安装开发依赖：

```bash
git clone https://github.com/touched-page/catalog-edge.git
cd catalog-edge
npm install
```

2. 在 `wrangler.toml` 的 `ALLOWED_ORIGINS` 中加入你的节点域名，并配置访问密钥：

```bash
npx wrangler secret put CATALOG_EDGE_API_KEYS
# 如需与 touched-node 共享密钥或补充 TMDB / IGDB / Google Books 搜索密钥，见下方自建部署文档。
```

3. 部署并验证状态：

```bash
npx wrangler deploy
curl -s https://your-worker.workers.dev/healthz
```

完成后，在你的 `touched-node` `.env` 中将 `CATALOG_EDGE_URL` 指向部署好的 Worker 域名即可。

## 合规与站点退出

- 仅在用户主动输入链接或关键词时提取公开书目元数据，不绕过付费墙、登录墙或验证码，也不转存图片或原始页面。
- 自行部署的运营者须负责开启鉴权、控制请求频率并遵守目标站点条款。如需将域名从官方托管服务（`https://catalog.touched.page`）中排除，请通过 [https://touched.page/guidelines](https://touched.page/guidelines) 联系我们。

## 本地验证与文档

- 官方网站：[https://touched.page](https://touched.page)
- 自建配置说明：[在线部署文档](https://touched-page.github.io/zh/guide/self-hosting)

```bash
npm test && npx tsc --noEmit && npx wrangler deploy --dry-run
```

## 生态仓库

| 仓库 | 协议 | 用途 | 文档 |
| --- | --- | --- | --- |
| [`touched-page/touched-app`](https://github.com/touched-page/touched-app) | `AGPL-3.0` | 跨平台客户端（`touched`，支持 Windows、macOS、Linux、Android 与 iOS），支持离线阅读、本机游戏扫描、系统分享入库、本地海报导出与节点切换 | [客户端指南](https://touched-page.github.io/zh/guide/app) · [下载版本](https://github.com/touched-page/touched-app/releases) |
| [`touched-page/touched-node`](https://github.com/touched-page/touched-node) | `AGPL-3.0` | 单人自建个人媒体库与博客节点，支持 Docker 一键启动、RSS、`touched.json` 与内置 MCP | [自建文档](https://touched-page.github.io/zh/guide/self-hosting) |
| [`touched-page/catalog-edge`](https://github.com/touched-page/catalog-edge) | `AGPL-3.0` | 独立 Cloudflare Worker，用于站内目录搜索与粘贴链接自动读取作品信息 | [一键部署](https://deploy.workers.cloudflare.com/?url=https://github.com/touched-page/catalog-edge) |
| [`touched-page/extension`](https://github.com/touched-page/extension) | `AGPL-3.0` | 可选 Chrome / Edge 浏览器扩展，浏览作品页时一键打分、归类与入库 | [扩展指南](https://touched-page.github.io/zh/guide/extension) |
| [`touched-page/touched-frontend`](https://github.com/touched-page/touched-frontend) | `Apache-2.0` | 可自由定制的 Vercel 个人博客模板与可嵌入任意网页的 `<touched-work-card>` 卡片 | [前端模板](https://touched-page.github.io/zh/guide/frontend) |
| [`touched-page/extension-store`](https://github.com/touched-page/extension-store) | `Apache-2.0` | 浏览器扩展的社区纯 JSON 站点规则目录 | [提交规则](https://touched-page.github.io/zh/guide/extension#%E6%8F%90%E4%BA%A4%E4%BD%A0%E7%9A%84%E7%AB%99%E7%82%B9%E8%A7%84%E5%88%99) |
| [`touched-page/mcp`](https://github.com/touched-page/mcp) | `Apache-2.0` | 官方 MCP 服务，让 Claude、Cursor、OpenCode 直接读取你的个人库与品味画像 | [MCP 指南](https://touched-page.github.io/zh/guide/mcp) |
| [`touched-page/feedback`](https://github.com/touched-page/feedback) | — | `touched.page` 公开问题反馈与功能建议 | [提交反馈](https://github.com/touched-page/feedback/issues) |
| [`touched-page/touched-page.github.io`](https://github.com/touched-page/touched-page.github.io) | `Apache-2.0` | 官方网站、使用指南、开放协议文档与在线工具 | [中文文档](https://touched-page.github.io/zh/) · [协议演练场](https://touched-page.github.io/zh/guide/protocol#%E5%9C%A8%E7%BA%BF%E5%8D%8F%E8%AE%AE%E6%A0%A1%E9%AA%8C%E4%B8%8E%E9%A2%84%E8%A7%88%E6%BC%94%E7%BB%83%E5%9C%BA) |
| [`touched-page/.github`](https://github.com/touched-page/.github) | `Apache-2.0` | 组织主页与公开仓库导航 | [中文简介](https://github.com/touched-page/.github/blob/main/profile/README.zh-CN.md) |

## 开源协议

本项目采用 [AGPL-3.0-only](./LICENSE) 开源，署名说明见 [NOTICE](./NOTICE)。参与贡献请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。
