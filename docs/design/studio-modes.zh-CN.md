# 图像工作台：产品图 / 自由生图双入口 —— 方案与落地记录

> 本文写于实施前，记录了当时的方案推导；**实施时有两条关键决策改了**，正文已按最终形态修订，原设想留在「落地修订」里备查。
>
> **落地修订（2026-12-06）**
> 1. 文生图与图生图**没有拆成两个入口**，合并为一个「自由生图」入口。两者提示词、输出参数、生成条、结果墙 100% 共用，差异只有「有没有参考图」一个布尔量；拆成两个入口会让用户先想「这次算文生还是图生」。页面只存 `entry: "product" | "free"`，实际路径由 `studioModeOf(entry, imageCount)` 派生，`text` / `edit` 只作为结果来源（卡片标签、文件名、素材标签仍按三种 mode 取）。
> 2. 因此 `ecom-studio-settings` 最终升到 **v5**（v3 去平台/场景、v4 结果泛化、v5 入口合并），不是文中的 v4。
> 3. 页面最终命名为「**图像工作台**」（英文 `Image Studio`），导航与页头标题一并改。

## 结论

可行，且不需要引入画布代码。现有 `requestEcomImage` 已经是「一段提示词 + 若干参考图 → 逐张回填」的通用通道，端点探测（edits / generations / chat / gemini）、串行出图、429 退避、中止保留都已具备；缺的只是页面入口、按模式区分的提示词与左栏表单。

主要工作量不在请求层，而在 **结果模型的泛化**：结果卡目前有 5 处硬编码电商字段（`alt`、标题、标签「电商生图」、下载文件名 `ecom-*`、存模板 metadata），三种模式共用一块结果墙时必须先拆掉这些耦合。

## 一、现状盘点

| 环节 | 现有实现 | 是否可复用 |
| --- | --- | --- |
| 请求通道 | `services/api/ecom-image.ts`：`candidateEndpoints` 按模型/是否带图挑端点，`requestPerCount` 串行逐张，`onImage` 增量回调，失败不丢已得图 | 完全可复用，命名需泛化 |
| 单次请求 | 内部直接调用 `requestGeneration` / `requestEdit`（画布同款） | 已在复用，无需改画布 |
| 提示词 | `lib/ecom/prompt-builder.ts`，强电商结构（产品锁、配色锁、构图块） | 自由生图直接用用户原文；带参考图时由 `requestEdit` 加「图片N」说明，最终未新建组装模块 |
| 状态 | `useEcomStudioStore`（persist v3，`ecom-studio-settings`） | 需加入口与通用结果字段，最终升到 v5 |
| 生成设置 | `StudioSettings`：机位/构图/展示台为电商专属；比例/张数/分辨率/模型为通用 | 需拆出通用的「输出参数」块 |
| 结果墙 | `result-grid.tsx` 465 行，字段绑定 `styleName` / `styleId` / `anglePolicy` | 需泛化 |
| 布局 | 左栏固定两列（产品图+配方 / 参考图+设置） | 自由生图会空一列，需按入口切换布局 |

## 二、三种方案

**A. 同页模式切换（推荐，最终采用）**
页面最左侧一条竖栏：标题在顶，产品图 / 自由生图两个入口竖排，共用右侧结果墙，中间控制区按入口替换。原方案这里排的是「产品图 / 文生图 / 图生图」三项，落地时后两项合并为「自由生图」（见文首落地修订），竖栏因此只剩两项。
- 优点：一个入口、一条结果时间线、三套参数不必重复；用户心智是「同一个工作台换一种出图方式」。竖排还空出了模式以外的位置，后续加「批量」「模板」不必重排顶部。
- 缺点：`useEcomStudioStore` 变宽，`ready` 判定、摘要、结果卡都要分支；竖栏吃掉约 136px 横向空间，结果墙随之变窄。

**B. 独立路由 + 独立 store（`/image/text`、`/image/edit`）**
- 优点：与电商链路彻底隔离，互不影响。
- 缺点：结果墙、生成条、设置三块 UI 需要复制或强行抽公共组件；用户在三处之间切换时看不到刚出的图。

**C. 新建「图像工作台」壳，三个子页**
- 优点：IA 最清晰，后续可继续加（如批量、局部重绘）。
- 缺点：等于重做一次页面骨架，改动面最大，且与「生图工作台」现有导航语义冲突。

结论：选 A。B 的隔离收益不足以抵消重复，C 超出本次目标。

## 三、方案 A 的设计

### 3.1 入口与布局

左侧竖栏承载「这是什么页面」与「用哪种方式出图」，中间是控制区，右侧结果墙；生成条仍常驻控制区底部。

**宽度分配**（内容区 `max-w-7xl` 1280 − 左右 padding 48 = 1232px）

| 区块 | 宽度 | 内容 |
| --- | --- | --- |
| 模式竖栏 | 136px | 标题 15px；产品图 / 自由生图 两项竖排，各 32px 高，选中项左侧 2px 蓝竖线 + 浅蓝底；底部放渠道状态圆点，替代原页头右上角的状态胶囊 |
| 控制区 | 512px | 由现在的 36rem 收到 32rem。产品图入口仍是双列四区块 01–04，只是每列窄 32px；自由生图单列，可再收到 28rem |
| 结果墙 | 余下约 560px | 现在约 644px，窄 13%；两列结果卡仍成立 |
| 生成条 | 控制区底部 | 位置与 `recap` 行不变，仅摘要按入口 / 是否带参考图分支；开启透明底时追加「透明底」 |

**断点**

- `≥ xl`：三栏，竖栏常驻。
- `< xl`：竖栏隐藏，`PageHeader` 回到页面顶部（标题 + 渠道状态），两个入口改为标题下一条横向分段。这一档不追求省空间，只保证入口不丢。
- 竖栏只在 `≥ xl` 出现，避免 1024px 下把结果墙压到 300px 出头。

**其他约定**

- 本页不再渲染 `PageHeader`。标题移进竖栏后与画布、提示词库的顶栏标题规格不一致，是有意取舍：本页本来就是「左控制 + 右结果」的双栏骨架，没有第二条通栏内容。
- 渠道状态圆点从页头右上角移到竖栏底部，保持「模型能不能用」一眼可见，同时填补竖栏下半截的空白。
- 产品图入口内容、区块序号、生成条位置全部不动，避免回归。
- 自由生图使用单列布局：控制区只放输入（参考图槽位 + 提示词），输出参数（比例/张数/分辨率/透明/模型）跟在输入下方；此时控制区可进一步收窄到 28rem，把宽度让给结果墙。机位、构图、展示台、视觉配方、参考图拆解只在产品图入口渲染。
- 透明开关只在自由生图出现（产品图入口的背景由配方决定，不提供该项），且**按模型能力开放**：Images API 的 `background` 参数只对 GPT Image 系列生效，其它模型置灰并在悬停说明原因，切到不支持的模型时自动关闭。判定集中在 `lib/image-model-capabilities.ts`，画布节点设置与图片设置面板共用同一规则；请求了透明底时还会用落库 PNG 的 IHDR 颜色类型核对是否真有 alpha，缺 alpha 就补一句提示。

### 3.2 三条出图路径的请求链

入口只有两个，路径有三个：产品图是一条，自由生图按「有没有参考图」分出文生图 / 图生图。

| 入口 → 路径 | 提示词 | 参考图 | 就绪条件 |
| --- | --- | --- | --- |
| 产品图 → `mode: product` | `buildEcomPrompt(...)`（不变） | 产品图 + 可选参考图 | 产品图 && 配方 && 渠道 |
| 自由生图（0 张）→ `mode: text` | 用户输入原文，不做隐式增强 | 无 | 提示词非空 && 渠道 |
| 自由生图（1–4 张）→ `mode: edit` | 用户输入原文，前面加「图片1 / 图片2」角色说明（复用 `buildImageReferencePromptText`） | 用户上传 1–4 张 | 至少 1 张图 && 渠道 |

三者共用 `requestEcomImage(config, prompt, references, { signal, onImage })`，只是入参不同；带参考图时 `services/api/image.ts` 的 `requestEdit` 负责把「图片N」说明拼进提示词，因此**没有新增提示词组装模块**。就绪判定、模型过滤与摘要按派生出的 `StudioMode` 分支：带图时只列支持改图的模型，当前模型不兼容会自动切到第一个兼容模型并提示。

### 3.3 状态与数据

`useEcomStudioStore` 增加（**最终字段名**）：

```ts
entry: "product" | "free";        // 持久化；页面只认这个
prompt: string;                   // 自由生图提示词，持久化，上限 2000
editInputs: ReferenceImage[];     // 自由生图的参考图，上限 4，不持久化（刷新即清空）
visionModel: string;              // 识别模型，空串表示回退到默认文本模型
```

`mode` **不进 store**，由 `studioModeOf(entry, imageCount)` 派生：

```ts
export type StudioMode = "product" | "text" | "edit";
export function studioModeOf(entry: StudioEntry, imageCount: number): StudioMode {
    if (entry === "product") return "product";
    return imageCount > 0 ? "edit" : "text";
}
```

`StudioResult` 泛化：

```ts
mode: StudioMode;     // 这张图走的是哪条路径，卡片标签、文件名、素材标签都按它取
label: string;        // 卡片标题：配方名 / 提示词首句 / 「图生图 · N 张输入」
styleId?: string;     // 仅产品图有
```

persist 升 v5：v4 先给老结果补 `mode: "product"` 与 `label`（取原配方名），v5 再把偏好里的 `mode` 摘掉映射为 `entry`（`text` / `edit` 都落到 `free`，`product` 不变）。历史上限仍是整体 60 张、不分路径计数。

### 3.4 需要改的文件

| 文件 | 改动 |
| --- | --- |
| `pages/studio/index.tsx` | 去掉 `PageHeader`，改为「竖栏 + 控制区 + 结果墙」三栏；`ready` / 摘要 / `handleGenerate` 按 `studioModeOf()` 分支 |
| `pages/studio/components/mode-rail.tsx` | 新增：标题 + 两个入口竖排 + 底部渠道状态；`≥ xl` 渲染 |
| `constant/studio/modes.ts` | 新增：`STUDIO_ENTRIES`、`STUDIO_ENTRY_LABEL_KEY`、`studioModeOf()` 的常量侧定义 |
| `pages/studio/components/studio-settings.tsx` | 拆出 `OutputSettings`（比例/张数/分辨率/透明/模型），电商专属块留在 `StudioSettings` |
| `pages/studio/components/output-settings.tsx` | 新增：`OutputSettings` 整体，以及供产品图入口按原位插入的 `OutputSizeFields` / `OutputModelField` |
| `pages/studio/components/prompt-field.tsx` | 新增：自由生图的提示词输入（9 行高、字数上限、按有无参考图切占位与说明） |
| `pages/studio/components/edit-inputs.tsx` | 新增：1–4 张参考图槽位（顺序编号、单张移除、整批拖入） |
| `pages/studio/components/result-grid.tsx` | 用 `label` / `mode` 替换 `styleName`；标签、文件名、模板 tags 按路径取 |
| `stores/studio/use-ecom-studio-store.ts` | `entry` / `prompt` / `editInputs` / `visionModel`、v4+v5 迁移、`studioModeOf()` |
| `services/api/ecom-image.ts` | 缓存键区分有无参考图、逐张回填与中止保留（对外仍是 `requestEcomImage`，未加别名导出） |
| `lib/image-model-capabilities.ts` | 新增：`supportsTransparentBackground()`，透明开关的能力判定 |
| `services/api/rate-limit.ts` | 新增：429 文案区分「限流」与「额度用尽」，生图 / 视频 / 音频三条链路共用 |
| `i18n/locales/{zh-CN,en-US}.ts` | `studio.mode.*`、`studio.result.*`（含 `labelEdit` / `tagProduct` / `emptyHintText` / `emptyHintEdit`）、`studio.settings.*`、`apiErrors.quotaExhausted` |
| `CHANGELOG.md` / `pending-test` | 版本级归纳 + 人工验收项 |

### 3.5 任务拆解（建议顺序）

1. **T1 结果模型泛化**：`StudioResult` 加 `mode` / `label`，结果卡去电商耦合，v4 迁移。验收：产品图入口行为与现状逐字一致。✅ 已完成（2026-12-04）。
2. **T2 抽取输出参数**：`OutputSettings` 独立，产品图入口仍渲染原组合。验收：三列布局与下拉行为不变。✅ 已完成（2026-12-04）。
3. **T3 页面壳**：三栏骨架（入口竖栏 / 控制区 / 结果墙）、`< xl` 回落为页头 + 横向分段、按入口布局、生成条摘要分支。验收：`≥ xl` 时标题在竖栏顶部、渠道圆点在竖栏底部；缩到 1024px 竖栏消失、标题回到顶部；切入口不串数据、刷新回到上次入口。✅ 已完成（2026-12-04）。
4. **T4 自由生图（原文生图 + 图生图合并）**：提示词输入 + 0–4 张参考图 + 生成 + 结果落库。验收：无图也能出图；带图时命中 edits 端点、图片顺序与提示词里的「图片N」一致；标签/下载名按实际路径正确。✅ 已完成（2026-12-06）：入口合并为 `free`，`studioModeOf()` 派生出图路径，模型按图数过滤并在不兼容时自动切换。
5. ~~**T5 图生图**~~：并入 T4，不再单独作为入口。
6. **T6 文案与文档**：改名为「图像工作台」（导航、标题、副标题、英文文案），补齐 `studio.mode.*` 等中英键，更新 CHANGELOG 与 pending-test。✅ 已完成（2026-12-06）：中文 7 处替换，英文侧原本就是 `Image Studio`；`studio.mode.*` 随 T4/T5 合并调整，CHANGELOG 与中英 pending-test 均已补条目。
7. **T7 回归**：产品图入口全路径、刷新持久化、停止与部分失败。🔶 进行中：逐张回填 / 中止保留 / 部分失败提示 / 结果墙刷新不闪破图已实现并进待测清单；2 张与 3 张多图、画布节点面板透明置灰的人工点验还没做。

> **进度（2026-12-04）**：T1–T3 已完成。结果模型升到 v4（旧结果补 `mode: "product"`、`label` 取原配方名）；输出参数拆为 `OutputSettings` 与两个可单独插入的子块，产品图入口仍按原顺序渲染；页面改为三栏，`≥ xl` 显示竖栏、`< xl` 回落为页头 + 横向分段，入口持久化。当时「自由生图」还只有「占位 + 输出参数」，生成按钮禁用，等 T4 接表单。

> **进度（2026-12-06）**：T1–T6 全部完成，T7 回归进行中。T4 与 T5 合并成一个「自由生图」入口（见文首落地修订）；`ecom-studio-settings` 升到 v5。随后补了三处横向修正：透明开关按模型能力过滤并核对返回 PNG 的 alpha、出图端点缓存键区分有无参考图（`ecom:image-endpoint:v3`）、429 报错区分限流与额度用尽；页面改名为「图像工作台」，T6 收尾。
>
> **后续迭代（2026-12-06）**：自由生图的提示词补了两处，方案文本不再单独展开。①`@` 引用：`prompt-mention-textarea.tsx` 按画布同款交互重写，候选就是参考图槽位、标签取 `imageReferenceLabel`，插入/整块退格/高亮都与画布一致；触发边界放宽到「紧跟汉字」，画布仍只认行首或空格。删图时 `renumberImageReferenceLabels` 重排正文编号。②优化提示词：`services/api/studio-prompt.ts` 独立实现，保留语言与原意、保留编号、不加电商版式；没有复用画布的 `optimizeCanvasPrompt`（固定英文输出 + 配方补参数）。③提示词库：直接复用画布的 `PromptLibraryModal`（同一份本地数据、同一套文案），按钮放在提示词下方左端；点一张追加到当前内容后面（空则填入），超 2000 字上限时截断并提示，同时收起失效的「撤销优化」还原点。

### 3.6 风险与边界

1. **结果卡耦合**是最大返工点，先做 T1 再动页面。
2. **共用 60 张上限**：三种结果混排后更容易打满；已确认沿用单一上限，不再按路径分别计数，超出时按现有规则截断最早的记录。
3. **图生图模型能力**：沿用 `requestEdit` 的既有判断——不在前端硬拦模型，把上游原文透出，避免「能用的模型被判不可用」。落地补充：带参考图时只列声明支持改图的模型，当前模型不兼容会自动切到第一个兼容模型并提示，仍不做「一刀切禁用」。
4. **布局空洞**：自由生图单列后控制区会显空，需要随入口收窄（28rem）或补空态说明，避免看起来像缺组件。
5. **结果墙变窄**：竖栏 136px 是硬成本，结果墙从约 644px 降到约 560px。若实测两列卡片偏挤，优先把控制区继续收到 30rem，而不是缩竖栏——竖栏再窄就放不下「图像工作台」五个字加图标。
6. **标题规格不一致**：本页标题 15px 在竖栏里，其他页仍是 22px 顶栏标题。接受这一处不一致，换取 52px 纵向空间；如果之后觉得突兀，回退方案是“标题留顶栏、仅两入口竖排”，横向成本不变。
7. **不做**（本轮）：局部重绘/蒙版、参考图角色（图1 风格 / 图2 产品）、按模式独立历史。

## 四、已确认的五项

> 下面五条是实施前确认的口径，第 1、2、5 条按落地修订改写（三模式 → 两入口）。

1. **入口**：页面内切换，不做导航拆分、不新增路由；形式为左侧竖栏，标题在顶、产品图 / 自由生图两个入口竖排，`< xl` 回落为页头 + 横向分段。
2. **结果墙**：三条出图路径（产品图 / 文生图 / 图生图）共用一条时间线，卡片带路径标签；沿用现有 60 张截断，全部共享。
3. **图生图**：1–4 张输入图 + 提示词，图片按「图片N」进入提示词，支持移除与排序；不做蒙版局部重绘。
4. **命名**：导航与页面标题改为「图像工作台」（英文 `Image Studio`）。✅ 已完成（2026-12-06）。
5. **布局取舍**：本页去掉 `PageHeader`，标题 15px 进竖栏，渠道状态圆点移到竖栏底部；竖栏仅 `≥ xl` 出现，控制区由 36rem 收到 32rem（自由生图 28rem）。

### 命名改动的影响面

全仓「生图工作台」曾出现 58 处、11 个文件，但**用户可见的只有 2 处**：`navigation.image`（顶部导航 + 页头/竖栏标题）与提示词库空态里那句「或生图工作台的结果卡片上点…」；`imageWorkbench.*`（title/busy/source/unsupportedAsset）和同步域名 `imageWorkbench` 这 5 处当前没有任何组件引用，是早先独立页面留下的死键——顺手一起改了名，但它们不会显示。其余是代码注释、CHANGELOG 历史条目与 docs 的既有验收记录，按历史叙述保留旧称。英文侧一直是 `Image Studio`，无需改动。

处理口径：

- 改**用户可见文案**：`navigation.image`、`studio.subtitle`、相关提示语与英文对应值；文档标题同步。
- 不改**历史 CHANGELOG 条目**与**代码注释**中的旧称：它们描述的是当时的功能，改名会让历史记录失真，也属于无收益的批量改动。
- 文档里作为功能名的引用（features / pending-test 正文）在下一次功能说明更新时一并改，不在本次批量替换。

## 五、反推指令的三层（2026-12-07 补充）

反推原先只有一层：指令写死在 i18n（`canvas.projectPage.reversePreset`），建节点时复制进 `metadata.prompt`。由此有两个限制——用户改不了措辞；语言只能跟着界面走。现在拆成三层，画布的「图片 → 文本」与图像工作台的「参考图 → 提示词框」共用同一份。

| 层 | 存在哪 | 谁写 | 作用范围 |
| --- | --- | --- | --- |
| L0 全局 | `config.reversePrompt` + `config.reverseLanguage`，落在 `infinite-canvas:ai_config_store` | 配置 → 偏好设置 → 反推指令 | 之后新发起的反推；两条链路共用 |
| L1 单次 | 无独立存储：画布用节点的「改指令」弹窗，图像工作台用当次请求 | — | 覆盖只对这一次 / 这个节点 |
| L2 节点 | `node.metadata.prompt` | 建节点时快照 L0；用户改指令时覆盖 | 只对该节点，重跑沿用它 |

四条口径：

1. **空值回落，不存自然语言常量**。`resolveReversePrompt(config, fallback)` 里 `fallback` 由调用方从 i18n 取，所以英文界面拿到的是英文默认指令；常量里只有语言子句，没有业务文案。
2. **语言约束进 system，且合并成一条**。`buildReverseSystemPrompt(systemPrompt, language)` 把全局系统提示词与语言子句拼成一条；调用方同时把 `config.systemPrompt` 清空再交给请求层。原因见 `lib/reverse-instruction.ts`：部分 OpenAI 兼容端点只取第一条 system，并排两条时语言约束会静默失效。
3. **快照语义**。改 L0 不影响已有节点（`metadata.prompt` 是创建当时的值），只有节点弹窗里的「恢复默认」取新值。偏好设置的说明文字把这一条写明，避免被当成「设置没生效」。
4. **不升 store 版本**。`AiConfig` 的新字段是可选的，`persist` 的 `merge` 用 `{ ...defaultConfig, ...persistedConfig }` 兜底，旧存档读到 `undefined` 时由 `normalizeReverseLanguage` 归一为 `auto`。

图像工作台侧另有一处取舍：正文的还原点（`promptUndo`）是**单槽**，`kind` 区分「优化」与「反推」。分成两个槽会出现「撤销反推」把文本退回到更早的「优化前」，语义错位；单槽的规则是「后改写的覆盖先改写的」，`setPrompt` 一律清槽，写入方自己重挂。


## 六、参考图的三个交互（2026-12-07 补充）

槽位只有 1/4 宽，原先是「只能看、只能删」。补的三件事都围绕一个前提：**顺序就是提交顺序**。

| 交互 | 实现 | 关键取舍 |
| --- | --- | --- |
| 点开看大图 | 受控 `antd` Image：`preview={{ open: true, src, onOpenChange }}` | antd 6 已弃用 `visible` / `onVisibleChange`，沿用会退化成「打开后又自己关掉」。不把 Image 直接当缩略图，是因为它自带的 hover 蒙层会盖住右上角的「反推」「移除」 |
| 粘贴加图 | `document` 上的 `paste` 监听，复用 `acceptFiles` | 不绑在槽位上：截完图最顺手的动作是直接粘，不该先找到空格子。只在剪贴板真含图片时 `preventDefault`，纯文本粘贴不受影响。`EditInputs` 只在自由生图渲染，监听范围天然正确 |
| 拖动排序 | 原生 HTML5 DnD（无新依赖），`dragOrder` 记起点与落点 | 与文件拖入的 `dragging` 分开：外来文件不接管 `dragover`。触屏不支持 HTML5 DnD，未做 pointer 方案 |

**编号要跟着图走，不是跟着格子。** 删图是「编号塌陷」（`renumberImageReferenceLabels`，后面整体前移、指向被删那张的直接移除）；排序是「编号换位」（`remapImageReferenceLabels(order)`，`order[oldIndex] = newIndex`）。两者不能复用同一个函数：塌陷会丢编号，换位不能丢。映射按 `id` 反查新下标，不按数字平移，避免以后插入/删除时算错。正文里出现超出张数的编号（如只有 2 张却写了「图片4」）不参与重排，原样保留。

## 七、结果图回填参考图（2026-12-07 补充）

出完一张图想「拿它继续改」，原路径是下载再上传。补的是同一件事的两个入口：**拖过去**，或点卡片上的「用作参考图」。

| 环节 | 实现 | 关键取舍 |
| --- | --- | --- |
| 拖起点 | 结果卡图片容器 `draggable`（产品模式不给） | 用自定义 MIME `application/x-studio-result` 带结果 id。参考图排序走的是 `text/plain` 下标，同一个通道会让两种拖动互相误判。`dragover` 阶段只能读 `types`，`getData` 要到 `drop` 才可读，所以「能不能接」与「接哪张」分两步判断 |
| 落点 | 参考图的添加格与每个已有缩略图都接 | 只接添加格的话，满 4 张时就没有落点；只接缩略图的话，空态又太窄。落点用主题色描边提示，和排序落点同一套视觉 |
| 入口按钮 | 操作行第一个位置，产品模式不渲染 | 拖动没有发现性，触屏也不支持 HTML5 DnD；按钮是兜底，也是唯一能在触屏上用的路径 |
| 加入动作 | `useEcomStudioStore.addResultAsEditInput`，返回 `added / duplicate / full / expired / missing` | 提示交给组件：store 里没有 i18n。直接复用结果自己的 `storageKey`，不另存一份；按 `storageKey` 判重（同一张拖两次不该变两张） |

**顺带修掉的保留集缺口**：参考图过去只靠 `editInputs` 里的 `storageKey` 活着，但 `useAssetStore.cleanupImages` 的保留集只有结果、对话结果与提示词库，没有 `editInputs`。丢一张素材或删一个项目就可能把参考图引用的 blob 当孤儿清掉。现在 `editInputs` 与 `results` 一起进保留集——复用同一份存储之后，这一点变成必须。
