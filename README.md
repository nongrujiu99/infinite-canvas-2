<div align="center">

<img src="docs/assets/logo-badge.svg" width="104" height="104" alt="Nodeter Logo">

<h1>Nodeter · 无限画布（Infinite Canvas）</h1>

<p>
  <b>本地优先的浏览器端多模态 AI 创作套件——用节点连线与专精工作台释放视觉生产力</b><br>
  无限画布编排 · 图像工作台 · 对话工作台 · 我的资产与提示词库
</p>

[![Version](https://img.shields.io/badge/version-v0.46.0-38bdf8?style=flat-square)](CHANGELOG.md)
[![Website](https://img.shields.io/badge/website-nodeter.com-111827?style=flat-square)](https://nodeter.com)
[![License](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](LICENSE)
[![Runtime](https://img.shields.io/badge/Bun-React%2019%20%2B%20TS-3c873a?style=flat-square)](#环境要求)

<p>
  <a href="#快速安装"><b>快速安装</b></a> &nbsp;·&nbsp;
  <a href="#核心能力">核心能力</a> &nbsp;·&nbsp;
  <a href="#使用指南">使用指南</a> &nbsp;·&nbsp;
  <a href="#故障排查">故障排查</a> &nbsp;·&nbsp;
  <a href="#开发者文档">开发者文档</a>
</p>

</div>

---

<p align="center">
  <img src="docs/assets/preview-canvas.png" width="31%" alt="无限画布与交互舞台">&nbsp;
  <img src="docs/assets/preview-studio.png" width="31%" alt="图像工作台（产品场景与自由生图）">&nbsp;
  <img src="docs/assets/preview-agent.png" width="31%" alt="对话工作台（多步工具编排）">
</p>

## 核心特性

- **四工作台协同创作**：整合「无限画布 `/canvas`」「图像工作台 `/image`」「对话工作台 `/agent`」与「我的资产 `/assets`」，覆盖从灵感发散、产品视觉出图到智能体工具编排的全流程。
- **多渠道直连引擎**：原生兼容 OpenAI 格式、Google Gemini 与 Vertex AI 接口，支持自定义模型调用脚本、多渠道独立配置、并发排队与 429 限流自动退避重试；跨域受限时可开启本地代理 `canvas-proxy`。
- **本地优先与隐私边界**：画布项目、我的资产、生成历史与 AI API Key 默认保存在浏览器本地（IndexedDB / `localforage`），前端直连目标模型接口，API Key 绝不同步至共享云端。
- **灵活的跨端与云端部署**：支持浏览器纯本地离线使用、自配 WebDAV 画布同步，以及部署至 Cloudflare Workers + Static Assets 后按需启用 D1 + R2 公用空间增量同步。

---

## 环境要求

| 组件 | 规格要求 |
| --- | --- |
| **运行时** | [Bun](https://bun.sh/) `1.2+`（推荐）或 Node.js `20+` |
| **浏览器** | 现代桌面浏览器（Chrome / Edge / Safari / Firefox 最新稳定版） |
| **模型接口** | 至少一个可用的 OpenAI 兼容、Google Gemini 或 Vertex AI API 渠道 |
| **可选组件** | Docker / Docker Compose（容器化运行）、Cloudflare 账号（Workers + D1/R2 云同步部署） |

---

## 快速安装

### 一键启动（macOS / Linux / Git Bash）

以下命令内置环境预检、依赖安装与端口启动进度提示，复制即可执行：

```bash
bash -c '
set -e
echo -e "\033[36m[1/4]\033[0m 检查 Git 与 Bun 运行环境..."
command -v git >/dev/null || { echo -e "\033[31m错误：未检测到 git，请先安装 Git。\033[0m"; exit 1; }
command -v bun >/dev/null || { echo -e "\033[31m错误：未检测到 bun，请先访问 https://bun.sh 安装 Bun。\033[0m"; exit 1; }

echo -e "\033[36m[2/4]\033[0m 克隆仓库 infinite-canvas-2..."
[ -d infinite-canvas-2 ] || git clone https://github.com/nongrujiu99/infinite-canvas-2.git

echo -e "\033[36m[3/4]\033[0m 安装 web/ 前端依赖..."
cd infinite-canvas-2/web && bun install

echo -e "\033[36m[4/4]\033[0m 启动本地开发服务 (http://localhost:3000)..."
bun run dev
'
```

### Windows PowerShell 一键启动

```powershell
$ErrorActionPreference = "Stop"
Write-Host "[1/4] 检查 Git 与 Bun..." -ForegroundColor Cyan
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "未检测到 git，请先安装 Git。" }
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { throw "未检测到 bun，请先安装 Bun (https://bun.sh)。" }

Write-Host "[2/4] 克隆仓库..." -ForegroundColor Cyan
if (-not (Test-Path "infinite-canvas-2")) { git clone https://github.com/nongrujiu99/infinite-canvas-2.git }

Write-Host "[3/4] 安装 web 依赖..." -ForegroundColor Cyan
Set-Location "infinite-canvas-2/web"; bun install

Write-Host "[4/4] 启动开发服务器 (http://localhost:3000)..." -ForegroundColor Cyan
bun run dev
```

### 分步安装与多样化部署

| 部署方式 | 操作步骤 | 适用场景 |
| --- | --- | --- |
| **本地源码** | `git clone https://github.com/nongrujiu99/infinite-canvas-2.git` → `cd infinite-canvas-2/web` → `bun install && bun run dev` | 本地开发调试与个人离线使用 |
| **Cloudflare Workers** | 配置 `web/cloudflare.config.ts` 中的账户与 D1/R2 绑定，运行 `npx cf build && npx cf deploy` | 线上托管、Access 鉴权与团队共享云同步 |
| **Vercel / Render** | 导入仓库即可，根目录 [vercel.json](vercel.json) 与 [render.yaml](render.yaml) 已预设构建规则 | 纯前端静态托管 |
| **Docker Compose** | 仓库根目录执行 `docker compose up -d`（*注：Docker 静态资源路径仍在持续验证中*） | 私有容器化试用 |

---

## 核心能力

| 工作台 / 模块 | 路由 | 适用场景 | 交付结果 |
| --- | --- | --- | --- |
| **无限画布** | `/canvas` | 多模态节点编排、复杂工作流拆解、批量出图与局部重绘 | 7 类可连线节点、保真超分 / AI 重绘放大、ZIP 项目打包 |
| **图像工作台** | `/image` | 电商产品场景替换、参考图 `@` 引用精修、透明底生成 | 4 套内置视觉配方、直拖构图舞台、单图反推与高分 PNG |
| **对话工作台** | `/agent` | 自然语言驱动多步生图与改图、对话式灵感迭代 | 思考强度控制、模型直切、会话隔离 3 列结果墙 |
| **我的资产** | `/assets` | 个人素材沉淀、提示词模板管理与团队模板迁移 | 图片/视频/文本资产库、7 个内置提示词源、带图 ZIP 迁移 |

---

## 使用指南

### 第一步：配置模型渠道

1. 打开页面右上角 **配置** 弹窗，点击添加渠道（支持 **OpenAI 兼容**、**Google Gemini**、**Vertex AI**）。
2. 填入 `Base URL` 与 `API Key`，拉取或手动添加文本、图片、视频、音频模型。
3. 如遇特定渠道参数差异，可绑定自定义调用脚本；如遇跨域限制，可启动 `canvas-proxy/` 并在配置中勾选本地代理。

### 第二步：高频快捷键与技巧

| 快捷键 / 手势 | 所属页面 | 功能说明 |
| --- | --- | --- |
| `Ctrl / Cmd + Z` · `Y` | 无限画布 | 撤销 / 重做画布节点、连线与属性修改 |
| `Space + 拖拽` / 滚轮 | 无限画布 | 平移画布视口与缩放视图 |
| `@` 键 | 画布配置 / 自由生图 | 快速插入并引用上游节点或参考图编号标签 |
| `Ctrl / Cmd + V` | 图像工作台 / 画布 | 直接从剪贴板粘贴图片作为参考图或画布图片节点 |
| 拖拽结果图至参考区 | 图像工作台（自由生图） | 一键将已生成的满意结果作为下一轮参考输入 |

---

## 故障排查

| 常见问题 | 排查与解决方法 |
| --- | --- |
| **请求报 CORS 跨域错误** | 目标 API 服务端未放行浏览器跨域；可运行仓库内的 `canvas-proxy/` 并在「配置」中开启本地代理。 |
| **429 限流或额度不足报错** | 系统会自动按退避策略重试 2 次；若仍失败，请检查渠道配额或更换可用 Key。 |
| **切换平台或刷新后找不到历史画布** | 数据默认保存在当前浏览器的 IndexedDB（`localforage`）；切换设备前请导出项目 ZIP，或配置 WebDAV / Cloudflare 云同步。 |
| **Vite 启动报依赖缓存删除受阻** | 若环境启用了批量删除保护，请将 `web/node_modules/.vite` 移至系统临时目录后重新运行 `bun run dev`。 |
| **本地类型检查报缺少 Cloudflare 模块** | 拉取更新后请先在 `web/` 目录执行一次 `bun install`，再运行 `bun run typecheck`。 |

---

## 开发者文档

### 常用开发命令

```bash
cd web
bun run dev         # 启动本地开发服务器 (http://localhost:3000)
bun run typecheck   # 运行 TypeScript 严格类型检查
bun run test        # 运行单元测试
bun run build       # 构建生产静态产物
```

### 深入文档与规范

- [快速开始](docs/content/docs/overview/quick-start.zh-CN.mdx)（[English](docs/content/docs/overview/quick-start.mdx)）
- [功能全景](docs/content/docs/overview/features.zh-CN.mdx)（[English](docs/content/docs/overview/features.mdx)）
- [画布节点操作手册](docs/content/docs/canvas/canvas-node-manual.zh-CN.mdx)（[English](docs/content/docs/canvas/canvas-node-manual.mdx)）
- [本地开发指南](docs/content/docs/development/local-development.zh-CN.mdx)（[English](docs/content/docs/development/local-development.mdx)）
- [文档总索引](docs/index.zh-CN.md) · [更新日志](CHANGELOG.md) · [安全策略](SECURITY.md) · [开发规范](AGENTS.md)

> **安全与数据边界**：本项目仍处于快速迭代期，不保证历史本地存储结构向后兼容。所有 AI API Key 均只保存在本机浏览器并直连模型端点，切勿公开分享导出的全量配置文件。
