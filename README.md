# Nodeter · 无限画布（Infinite Canvas）

> 本地优先的浏览器端多模态 AI 创作工作台——用节点连线编排创意，一站覆盖无限画布、产品图像创作、多步对话编排与本地资产管理。

[![Website](https://img.shields.io/badge/Website-nodeter.com-111827?style=flat-square)](https://nodeter.com)
[![License](https://img.shields.io/badge/License-MIT-2563eb?style=flat-square)](LICENSE)
[![Stack](https://img.shields.io/badge/Stack-React%2019%20%7C%20TypeScript%20%7C%20Cloudflare%20Workers-0f172a?style=flat-square)](web/package.json)

---

## 产品概述

**Nodeter（无限画布）** 是一款专为 AI 视觉设计与多模态工作流打造的浏览器端创作套件。所有创作数据默认保存在浏览器本地，AI 请求由前端直连用户配置的模型接口，兼顾隐私安全与零服务端门槛的极速体验；同时支持部署至 Cloudflare Workers，按需开启基于 D1 + R2 的共享云同步。

### 四大核心工作台

| 工作台 | 路由 | 核心定位 |
| --- | --- | --- |
| **无限画布** | `/canvas` | 节点式多模态工作流编排，支持文本、图片、视频、音频、生成配置与分组节点自由连线、批量生成及图像增强处理 |
| **图像工作台** | `/image` | 双入口隔离设计：**产品场景**（内置视觉配方、构图舞台与机位透视）与 **自由生图**（`@` 参考图引用、单图反推、透明底输出） |
| **对话工作台** | `/agent` | 面向创作任务的 AI 对话工作台，支持多步工具编排、思考强度控制、模型实时切换与会话级结果墙 |
| **我的资产** | `/assets` | 统一管理本地素材（图片/视频/文本）与提示词库，支持多来源聚合、自定义 JSON 源及带封面图 ZIP 导入导出 |

## 核心特性

- **多模态节点画布**：支持无限画布平移缩放、点阵/网格背景、框选分组、撤销重做、ZIP 项目打包导入导出，以及保真超分、AI 重绘放大、裁剪、切分、遮罩、多角度与视频截帧等图像处理能力。
- **多渠道直连引擎**：原生适配 OpenAI 兼容格式、Google Gemini 与 Vertex AI 接口，支持自定义模型调用脚本、多渠道独立配置、并发队列保护与限流自动重试；跨域受限时可启用可选本地代理（`canvas-proxy`）。
- **本地优先与可选同步**：画布项目、我的资产、生成记录与 AI API Key 默认存储在浏览器本地（IndexedDB / `localforage`），API Key 绝不同步至远端；支持配置 WebDAV 同步画布项目，或在 Cloudflare Workers 部署环境中按需启用 D1 + R2 公用空间同步。

---

## 快速开始

### 1. 本地开发启动

前置要求：已安装 [Bun](https://bun.sh/) 与 Git。

```bash
git clone https://github.com/nongrujiu99/infinite-canvas-2.git
cd infinite-canvas-2/web
bun install
bun run dev
```

启动后浏览器访问 `http://localhost:3000`，在右上角 **配置** 中填入模型渠道的 `Base URL`、`API Key` 与模型列表即可开始创作。

### 2. 部署与容器运行

- **Cloudflare Workers + Static Assets**：仓库内置 [web/cloudflare.config.ts](web/cloudflare.config.ts) 与 GitHub Actions 自动发布流水线，支持绑定 D1 数据库、R2 存储桶与 Cloudflare Access 可选登录。
- **Vercel / Render**：支持通过根目录 [vercel.json](vercel.json) 或 [render.yaml](render.yaml) 快速部署静态前端。
- **Docker Compose**：可在仓库根目录运行发布镜像（注：Docker 生产静态资源路径仍在持续验证中）：

```bash
cd infinite-canvas-2
docker compose up -d
```

---

## 官方文档

- [快速开始](docs/content/docs/overview/quick-start.zh-CN.mdx)（[English](docs/content/docs/overview/quick-start.mdx)）
- [功能全景](docs/content/docs/overview/features.zh-CN.mdx)（[English](docs/content/docs/overview/features.mdx)）
- [画布节点操作手册](docs/content/docs/canvas/canvas-node-manual.zh-CN.mdx)（[English](docs/content/docs/canvas/canvas-node-manual.mdx)）
- [本地开发指南](docs/content/docs/development/local-development.zh-CN.mdx)（[English](docs/content/docs/development/local-development.mdx)）
- [更新日志](CHANGELOG.md) · [文档索引](docs/index.zh-CN.md) · [安全策略](SECURITY.md)

## 安全与边界说明

- **本地数据边界**：项目尚处于快速迭代阶段，不保证历史本地存储结构向后兼容；画布项目与「我的资产」主要保存在浏览器本地，仅在用户主动配置 WebDAV 或部署 Cloudflare 共享同步后才会触发跨端同步。
- **密钥安全**：AI API Key 与渠道凭据仅保存在当前浏览器本地，由前端直接向目标模型端点发起请求，请仅在个人或可信环境中使用并妥善保管导出的配置文件。
