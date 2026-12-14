# AI 工程记忆与避坑手册（Infinite Canvas）

> 本文档面向所有开发环境与 AI 助手（遵守 `AGENTS.md`「工程记忆与避坑记录」规则）：**开工前必读，有实质改动 / 踩坑 / 审查结论后必更**。
> 与 `CHANGELOG.md` 的分工：`CHANGELOG.md` 面向用户归纳版本变更；本文档记录**能做与不能做、为什么这么改、踩过的坑与防回归红线、已核实但尚未修复的 Bug 清单**。

---

## 一、能力边界（能做什么 / 不能做什么）

### 1. 模型与协议硬约束
- **Gemini / Vertex 原生生图协议**：
  - **不支持独立的 `quality` 参数**，只认 `generationConfig.imageConfig` 里的 `aspectRatio` 与 `imageSize`（大写 `"1K"` / `"2K"` / `"4K"`），以及新模型支持的 `background: "TRANSPARENT"`。
  - **严禁携带文本采样参数**（`seed` / `temperature` / `topP` / `topK`），会导致生图请求报错或行为异常。
  - **Gemini 3 / 3.1 / `nano-banana-2` / `nano-banana-pro` / `gemini-nano-banana-3`** 支持 `1K / 2K / 4K`；旧版 `gemini-2.5-flash-image` / `nano-banana` 仅支持 `1K`。
  - **扩展比例（`4:5 / 5:4 / 1:4 / 4:1 / 1:8 / 8:1`）** 仅按模型能力开放，不支持的模型（如 `gpt-image-*`）会隐藏并自动收敛比例。
  - **Gemini 3.6+ 并发限制**：同一渠道不支持并发多个 model run（否则报 `Gemini pending with a model run is not supported`），多张生图、工具调用与 Vertex 模型探测必须串行（同渠道并发 1、间隔 2.5s）。
  - **Gemini 3 工具调用必须回传 `thoughtSignature`**，且 `contents` 轮次必须以 `user` 结尾、`functionResponse` 排在 turn 末尾；`part.thought === true` 属于内部思考，严禁混入正式正文。
  - **Vertex AI Express Mode（API Key 鉴权）**：绝不能把 API Key 放进 `Authorization: Bearer` 或带区域 `projects/locations` 路径，必须走 global 端点 + `?key=` 查询参数；且严禁调用 `/models` 列表接口。
- **OpenAI GPT Image 系列（`gpt-image-1` / `1.5` / `2` 等）**：
  - 原生支持 `quality`（`low` / `medium` / `high` / `auto`）和 `background: "transparent"`。
  - **注意中转站实际能力**：模型名支持透明底不代表中转渠道真的返回带 Alpha 通道的 PNG（实测 Comfly 的 `gpt-image-2` 在 1K/2K 下返回 `colorType=2` 无透明通道），需要解析 PNG 头核验并在缺失 Alpha 时提示用户。
- **其它 OpenAI 兼容模型（Flux / Seedream 等）**：
  - 多数忽略 `quality` 与 `background: "transparent"`，不要在界面上对所有模型开放无效开关。
- **画布「AI 放大超分」的真实能力边界**：
  - **内置生图/改图模型不是像素级真超分（Real-ESRGAN / Topaz）**，本质是「高分辨率图生图重绘」（发参考图 + 分档重绘提示词），可能轻微改动小字、Logo 或人脸细节；
  - 只有通过**自定义模型脚本**对接专用超分服务时才走真超分链路（传空 `prompt` + `scriptParams.{mode, strength, strengthLevel, scale}`）。
- **画布文本节点「推理强度」现状**：
  - 对话工作台（`requestToolResponse`）已完整接通 OpenAI `reasoning_effort` 与 Gemini `thinkingLevel` / `thinkingBudget`；
  - 画布文本节点调用的 `requestImageQuestion` 未接通推理强度，画布端已按决策摘除该控件，交由模型/渠道默认动态推理。

### 2. 存储、同步与安全边界
- **纯本地优先 + 可选 Cloudflare 云同步**：未登录 Cloudflare Access 时所有数据纯本地（IndexedDB / `localforage`），`localStorage` 仅存极小配置；登录后增量同步至 D1 + R2 公用空间。
- **API Key 与自定义模型脚本不上云**：渠道 API Key 仅存本机浏览器；共享空间同步在客户端与 Worker 两侧均剥离 `models[].script`，防止跨设备下发可执行脚本。
- **单文件上限**：R2 媒体超过 50 MB 留存本地不上传；画布 JSON 超过 512 KB 自动溢写 R2。

---

## 二、已定型设计与产品决策（不要轻易改回去）

1. **画布提示词优化统一复用自由生图逻辑，并覆盖四模式**（`web/src/services/api/studio-prompt.ts`、`canvas-prompt.ts`、`canvas-config-node-panel.tsx`）：
   - 废弃早期的「强制输出英文 + 电商海报版式」「轻/中强度下拉」「独立优化结果文本框」。
   - 统一直接写回原输入框 + 「撤销优化」一键还原；按模式区分策略：`image` 静态画面补全、`video` 动作/运镜/节奏补全、`text` 表达清晰化润色（「优化表达」）、`audio` 不扩写不改原意的轻度口播润色（「润色口播」）。
   - 画布 `@[node:id]` 图片芯片发前转 `图片N / Image N`，非图片节点转 `[[REF_N]]`，返回后精确还原回原芯片；仅还原原文中原本引用过的编号，避免误把普通手写「图片1」转成引用 token 导致未 `@` 参考图丢失。
2. **画布生成配置节点参数栏精简**（`canvas-config-node-panel.tsx`）：
   - **生图模式（5 列）**：`宽高比 / 分辨率 / 像素 / 生成数量 / 透明背景`。已移除「质量」下拉，`quality` 自动跟随所选分辨率档位（`"auto"` 时传 `"auto"`）；「透明背景」按模型能力置灰，切到不支持模型自动关闭并提示且不发 `background: "transparent"`。
   - **文本模式**：移除「推理强度」和独立灰底参数条，「候选数量」直接并入底栏与模型选择器、优化表达、开始生成同行 `h-9` 对齐。
3. **画布图片放大超分（v0.45.0）**（`canvas-node-resize-dialog.tsx`）：
   - 移除本地插值「快速放大」，改为「保真超分 / AI 重绘放大」双入口 + 三档强度（轻度保真 25% / 标准增强 50% / 强力重绘 80%）。
   - 放开超分模型白名单至所有支持改图且至少支持 `2K` 的生图模型（含官方 Gemini / Vertex 3.x 与自定义脚本模型），分辨率档位复用 `mediaScaleOptionsForModel`。
4. **图像工作台（`/image`）双入口彻底隔离**：
   - 「产品图」与「自由生图」各自独立保存比例 / 分辨率 / 张数 / 模型、生成态、报错与取消句柄，支持同时生成并共用右侧结果墙。
5. **顶部导航「我的资产」（`/assets`）**：
   - 合并「素材（默认）」与「提示词」两分页，旧 `/prompts` 自动跳转至 `/assets?tab=prompts`。

---

## 三、踩过的坑与已修 Bug（含防回归红线）

### 1. 画布与渲染
- **【红线】`ResizeObserver` 挂在空依赖 `useEffect(..., [])` 导致大屏缩放节点消失**（`web/src/pages/canvas/project.tsx`）
  - **症状**：1920×1080 等大屏上缩放/平移画布，右侧（`x > 1200px`）与底部（`y > 720px`）节点凭空消失，只剩左侧伸出来的悬空连线。
  - **根因**：首帧 `projectLoaded === false` 时 `<InfiniteCanvas>` 未挂载，`containerRef.current === null`，空依赖 `useEffect` 首帧早退后再也不运行，`size` 永远卡死在初始值 `1200×720`；且 `viewBounds` 的 `padding = 280` 未按 `viewport.k` 换算。
  - **修复与红线**：`ResizeObserver` 必须依赖 `[projectLoaded]`，且不得在 `updateSize` 里覆盖项目已恢复的 `viewport`；`viewBounds` 缓冲区保持 `Math.max(280, 280 / viewport.k)`。
- **【红线】`contentEditable` 编辑器外部回填与中文输入法（IME）冲突**（`web/src/components/canvas/canvas-config-composer.tsx`）
  - **根因**：① 仅用 `document.activeElement === editor` 跳过同步，会导致异步优化/撤销/插入模板在焦点停留时界面不刷新；② 不跳过 `composingRef.current` 会在画布重渲染时清空正在打的中文拼音。
  - **红线**：同步 DOM 必须同时满足 `if (!editor || composingRef.current) return;` 与 `if (document.activeElement === editor && serializeEditor(editor) === value) return;`。
- **【红线】画布内 Portal 浮层与屏幕坐标 UI 手势隔离**（`AGENTS.md` 已沉淀）
  - Ant Design `Select` / `Dropdown` / `Popover` / `Modal` 等浮层必须从画布拖拽、框选、平移、缩放手势中排除；顶部「选择参考节点」退出条与拉线创建菜单（`ConnectionCreateMenu`）必须渲染在 `</InfiniteCanvas>` 外的屏幕坐标层，避免随画布缩放变形或被 `pointerdown` 劫持；只读超长文本节点与展开文本卡通过 `data-canvas-allow-wheel` 豁免原生 `preventWheelScroll`。
- **【红线】画布项目切换隔离与 Undo 历史保护**（`web/src/pages/canvas/project.tsx`）
  - `CanvasPage` 必须以 `<InfiniteCanvasPage key={id} />` 随项目 ID 重新挂载，防止切换项目首帧用旧项目状态覆写新项目，并在卸载时 flush 未落盘的视口防抖。
  - 历史记录 `useEffect` 严禁将 `status: "loading"` / `pendingRemoteResult: true` 中间态压入 Undo 栈；异步生成完成落盘后不压入“无图快照”，而是将成品节点与连线同步并入当前基线及已有 `past`/`future` 快照，避免生成好图片后按 `Ctrl+Z` 导致图片消失或退回永久转圈空框；`undoCanvas`/`redoCanvas` 前必须 `flushPendingHistory`，`applyHistory` 必须同步更新 `lastHistoryRef.current`。
- **【红线】节点手势左键校验与展开批次裁剪**（`project.tsx`、`canvas-node.tsx`）
  - 节点拖拽、缩放角、连线手柄开头必须校验 `event.button !== 0`，防止中键平移同时拖节点/拉线或右键卡死 `historyPausedRef`。
  - `visibleNodes` 对 `expandedBatchNodeIds` 中的批次节点必须按展开网格（`columns = Math.min(count, 4)`、`rows = Math.ceil(count / columns)`、间距 `18`）扩展 `top` / `right` 包围盒，防止根节点移出边界后展开卡片整组消失。
- **【红线】文本重试、批次主图同步与超分输出保护**（`project.tsx`、`image.ts`、`image-reference-prompt.ts`）
  - 重试单条文本节点（含反推）必须同步更新 `metadata.texts` 主项，否则 `TextContent` 永远显示旧文本；多图批次删主图或重试主图必须同步更新顶层 `content` / `storageKey` / 尺寸，单图重试写 `pendingRemoteResult` 必须清空旧 `storageKey`。
  - 超分对按档位出图模型（`usesAspectRatioImageParams`）与自定义脚本跳过二次插值补齐，其余精确像素模型仅等比缩放补齐并在无 CORS 时降级直走 `uploadImage`；超分不得覆盖图片节点原有 `metadata.prompt`。
  - `buildImageReferencePromptText` 对空文本必须直接返回 `""`；自定义脚本分支跳过 OpenAI `validateImageSize` 3840px / 3:1 硬限，且空 `prompt` 不拼接全局 `systemPrompt`。

### 2. 生图接口与提示词优化
- **【红线】Gemini 原生生图 `resolveGeminiImageSize` 优先级倒置**（`web/src/services/api/image.ts`）
  - **症状**：画布选 `2K`（`2048×2048`）却出 `4096×4096`（4K，19 MB）。
  - **根因**：原逻辑先读 `quality`（默认 `high` → `4K`），覆盖了用户明确选择的 `dimensions`（`2048×2048` → `2K`）。
  - **红线**：必须先按明确的 `dimensions` 推导 `imageSize`，仅 `dimensions === null`（分辨率为自动）时才回退 `quality`；且画布生图选「自动」时 `quality` 必须传 `"auto"`，禁止回落 `defaultConfig.quality`（`"high"`）。
- **【红线】`optimizeStudioPrompt` / `reverseStudioPrompt` 必须清空全局 `systemPrompt: ""`**（`web/src/services/api/studio-prompt.ts`）
  - **根因**：请求层 `withSystemMessage` / `toGeminiBody` 会把全局 `config.systemPrompt` 再次前置插入，导致两条 `system` 消息或污染优化/反推指令。
  - **红线**：凡是自带专用 `role: "system"` 的工具型调用（提示词优化、反推等），传给 `requestImageQuestion` 时必须显式 `{ ...config, systemPrompt: "" }`。
- **【红线】画布优化竞态与手改覆盖**（`web/src/components/canvas/canvas-config-node-panel.tsx`）
  - 用户手改输入、插入提示词库、切换模式或开始生成时必须 `abort` 在途优化请求；`finally` 仅在 `optimizeAbortRef.current === controller` 时才重置 `optimizing`。
- **【红线】会话级 `blob:` URL 刷新失效与回收误删**（`web/src/services/image-storage.ts`）
  - 传给模型的参考图只要有 `storageKey`，一律直接从 IndexedDB 读原图 Blob 转 DataURL，严禁经过会话级 `blob:` 地址；删除画布/素材触发图片回收时，必须统计画布、工作台历史、对话会话全部 `storageKey`。
- **【红线】文生图与图生图端点缓存隔离 & 429 限流本地化**
  - 中转站端点缓存键必须区分 `|text` 与 `|ref`，防止文生图把 `/images/generations` 缓存污染给图生图；429 处理必须优先于上游英文 `body.message` 透传。

### 3. 本地开发环境与构建坑
- **本地启动 Vite 报 `Cannot find package '@cloudflare/vite-plugin'`**（`web/vite.config.ts`）
  - **根因**：`vite.config.ts` 在 `!("bun" in process.versions)` 时会动态导入 `@cloudflare/vite-plugin`；普通 `bun run dev` 默认用 Node 跑 Vite。
  - **办法**：在 `web/` 下使用 **`bun --bun run dev`**（或设置环境变量 `VITE_STATIC_ONLY=1`）启动本地开发预览。
- **WorkBuddy 环境 `bun.lock` 变动后 Vite 删缓存被拦**（`AGENTS.md` 已记录）
  - 报 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 时把 `web/node_modules/.vite` 移到系统 Temp 目录后重启即可，不要关闭安全保护。
- **Windows PowerShell 5.1 命令语法**：不支持 `&&` / `||` 链式执行，统一用 `;` 分隔，不使用 POSIX `grep`/`head`/`rm -rf`。

---

## 四、已知未修 Bug / 审查待处理清单

> 以下问题均已在源码中核实复现路径，**尚未修复**（此前 10 项高危 Bug 及超分覆写 `prompt` 已修复并迁入第三节）。修复任意一项后，请将其迁至上方「三、踩过的坑与已修 Bug」。

### 中 / 低危（7 项）
1. **并发生成/操作状态串扰**（`project.tsx`）：`maskEditImageNode`、`superResolveImageNode`、`generateAngleNode`、`handleGenerateNode` 在 `finally` 无条件 `setRunningNodeId(null)` 抹掉并行节点停止态；`activeOperationNodeId` 在异步结束后才清空；同节点重触发时旧请求取消回调可能把新请求 `loading` 覆写成 `success`。
2. **`focusNode` 450ms 动画不被用户平移/缩放/小地图打断**（`project.tsx:1156-1203, 3885`）：`Minimap` 直接传 `setViewport` 且各视口操作未取消 `focusAnimRef`。
3. **全局快捷键未屏蔽打开中的 Modal/Drawer，且 `Space` 阻断视频/音频/按钮默认交互**（`project.tsx`、`infinite-canvas.tsx:50-66`）。
4. **平移中滚轮跳变、松手残留 RAF 覆盖缩放、Firefox 滚轮未归一化 `deltaMode`**（`infinite-canvas.tsx:68-106, 141-172`）。
5. **节点 Resize 未暂停保存/历史、失焦卸载可能卡死 `isNodeResizing`，且 Audio/Operation 默认高小于 160px 一拖即跳高**（`canvas-node.tsx:230-301`）。
6. **拖拽分组静默改绑/踢出子节点、≤3px 微移与 `blur` 取消不落盘，以及框选/连线/小地图失焦卡死**（`project.tsx`、`canvas-mini-map.tsx:103-114`）。
7. **拖线连接时底层 Group（`z-[5]`）可能劫持上方子节点命中**（`project.tsx`）。

---

## 五、近期重要变更与操作记录

- **画布 10 项高危 Bug 批量修复（未发布）**：
  - 改动：`web/src/pages/canvas/project.tsx`、`web/src/components/canvas/infinite-canvas.tsx`、`web/src/components/canvas/canvas-node.tsx`、`web/src/components/canvas/canvas-create-menus.tsx`、`web/src/services/api/image.ts`、`web/src/lib/image-reference-prompt.ts`。
  - 内容：隔离项目切换实例与卸载视口 flush；修复生成中/生成完按 `Ctrl+Z` 丢图及 Undo 防抖跳步/连按丢态；修复超分不等比拉伸、无 CORS 失败、覆写原 `prompt` 及自定义脚本空提示词污染/超宽比报错；修复文本重试不刷新与批次主图删/重不同步；修复展开批次裁剪、参考选择退出条与拉线菜单脱离缩放层、文本滚轮滚动及拖拽/缩放/连线左键校验。
  - 验证：待人工/预览验收。
- **画布大屏缩放节点裁剪修复（未发布）**：
  - 改动：`web/src/pages/canvas/project.tsx`（`ResizeObserver` 改为依赖 `[projectLoaded]`，移除未生效的 `didInitialCenterRef` 视口覆写，`viewBounds` 缓冲改为 `Math.max(280, 280 / viewport.k)`）。
  - 验证：已在 `http://localhost:3000/` 浏览器 `1920×1080` 视口下实测 50% 与 32% 缩放，右侧与底部节点（3/3）及连线均完整渲染。
- **画布全面代码审查（未修复，已归档至第四节）**：
  - 范围：`infinite-canvas.tsx`、`canvas-node.tsx`、`canvas-mini-map.tsx`、`canvas-node-resize-dialog.tsx`、`project.tsx`、`image.ts`、`image-edit-preferences.ts`。
  - 产出：核实 18 项真实 Bug + 用户反馈的「生成好的图片按 `Ctrl+Z` 消失」问题，全部写入第四节待处理清单。
- **v0.45.0**：画布图片放大超分升级为「保真超分 / AI 重绘放大」双入口 + 三档强度（25%/50%/80%），取消按原图面积误禁用，按档位模型以 `1K/2K/4K` 展示。
- **前期画布优化与参数精简（已合并进历史版本）**：
  - 画布四模式统一接入自由生图优化逻辑；
  - 修复 Gemini 原生 `resolveGeminiImageSize` 被 `quality: "high"` 顶成 4K 的 Bug；
  - 画布配置节点移除生图「质量」与文本「推理强度」，保留按模型能力控制的「透明背景」，文本「候选数量」并入底栏。
