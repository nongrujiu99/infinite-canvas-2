import { nanoid } from "nanoid";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { findEcomAngle, type EcomAngleId, type EcomCategoryId } from "@/constant/ecom/categories";
import { ECOM_DEFAULT_STYLE_ID } from "@/constant/ecom/styles";
import { EDIT_INPUT_MAX } from "@/constant/studio/edit";
import { STUDIO_PROMPT_MAX } from "@/constant/studio/prompt";
import { boxFromScale } from "@/lib/ecom/framing";
import { ECOM_EXTRA_PROMPT_MAX } from "@/lib/ecom/prompt-builder";
import { moveItemTo, remapImageReferenceLabels, renumberImageReferenceLabels } from "@/lib/image-reference-prompt";
import { localForageStorage } from "@/lib/localforage-storage";
import { collectImageStorageKeys, resolveImageUrl } from "@/services/image-storage";
import type { EcomAnglePolicy, EcomProductAnalysis, EcomReferenceDigest, EcomReferenceMode, EcomSubjectAnchor, EcomSubjectBox, EcomSubjectScale } from "@/types/ecom";
import type { ReferenceImage } from "@/types/image";

/** 参考图与其拆解进度。拆解失败只影响这一张，不阻塞出图。 */
export type StudioReference = {
    image: ReferenceImage;
    mode: EcomReferenceMode;
    digest?: EcomReferenceDigest;
    status: "idle" | "analyzing" | "done" | "failed";
    error?: string;
};

/** 生成路径。三种路径共用一块结果墙，卡片靠它区分来源。 */
export type StudioMode = "product" | "text" | "edit";

/**
 * 页面入口。只有两个：产品图与自由生图。
 *
 * 文生图 / 图生图不再是两个入口——它们是同一条自由生图路径上的两种形态，
 * 由「有没有参考图」派生。分成两个入口时，用户要先想清楚「这次算文生还是图生」，
 * 而这两者的提示词、输出参数、结果墙其实完全共用。
 */
export type StudioEntry = "product" | "free";

/**
 * 提示词正文的上一次快照，用来撤销。
 *
 * 优化与反推共用同一个槽位：改正文的动作只有这两种，后发生的覆盖先发生的——
 * 分成两个槽会出现「撤销反推」把文本退回到更早的「优化前」这种错位。
 * `kind` 决定按钮文案，`imageId` 让反推的撤销条能说清取自哪张图。
 */
export type StudioPromptUndo = {
    kind: "optimize" | "reverse";
    prompt: string;
    imageId?: string;
};

/** 一次生成产出的单张图，prompt 快照保证后续改风格不影响历史。 */
export type StudioResult = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
    prompt: string;
    /** 生成时手写补充的原文快照，留空表示这次没写。 */
    extraPrompt?: string;
    /**
     * 这张图是哪种方式出的。
     * 卡片标题、文件名、素材标签都按它取，不再假设一定是电商产品图。
     */
    mode: StudioMode;
    /**
     * 卡片标题，生成时就定死：
     * 产品图用配方名，文生图用提示词首句，图生图用「图生图 · N 张输入」。
     * 用 label 而不是继续读 styleName，是因为后两种模式根本没有配方。
     */
    label: string;
    /** 仅产品图有；文生图/图生图没有配方与机位。 */
    styleId?: string;
    ratio: string;
    requestSize: string;
    anglePolicy?: EcomAnglePolicy;
    createdAt: string;
};

/** 每个入口各自独立的输出参数（比例 / 分辨率 / 张数 / 模型），互不影响。 */
export type StudioOutputParams = {
    ratio: string;
    scale: string;
    count: number;
    model: string;
};

/** 每个入口各自独立的生成任务状态，支持产品图与自由生图同时生成并共用结果墙。 */
export type StudioRunState = {
    generating: boolean;
    /** 本次生成开始时的张数与比例快照，生成中改设置不改变骨架卡。 */
    pendingCount: number;
    pendingRatio: string;
    /** 本批已落库的结果 ID；用 ID 追踪，双入口并发出图或中途删图都不会错位。 */
    deliveredIds: string[];
    startedAt: number;
    error?: string;
    /** 非阻断性的结果提示（例如部分失败、透明底未生效），归属到对应入口。 */
    notice?: string;
    lastEndpoint?: string;
};

type AnalysisStatus = "idle" | "analyzing" | "done" | "failed";

type EcomStudioStore = {
    productImage?: ReferenceImage;
    analysis?: EcomProductAnalysis;
    analysisStatus: AnalysisStatus;
    analysisError?: string;
    /** 用户手动指定过品类后，重新识别不再覆盖它。 */
    categoryLocked: boolean;
    /**
     * 本地采样的产品主色（纯像素统计，不走网络）。
     * 识别成功时以模型给的值优先，识别失败或模型没给色时用它兜底——
     * 没有色号时 [Color] 只剩一句「保持原样」，浅色产品几乎一定会被改色。
     */
    productColor?: string;

    /**
     * 视觉配方 id。
     * 平台与场景移除后这是画面唯一的来源；空表示用默认配方，
     * 实际取值由 useEcomStyle 解析，保证界面与提示词拿到的是同一份。
     */
    styleId?: string;
    paletteIndex: number;

    /**
     * 当前入口。属偏好，持久化：刷新后回到上次用的入口。
     *
     * 生成路径（StudioMode）不单独存：它由入口与参考图数量派生，
     * 存两份会在「加图 / 删图」时对不上——图删光了却还标着图生图，结果卡与下载名就会串。
     */
    entry: StudioEntry;

    anglePolicy: EcomAnglePolicy;
    targetAngle?: EcomAngleId;

    references: StudioReference[];

    /**
     * 自由生图的参考图（0–4 张）。第一张当主体，后面的当风格 / 场景参考；
     * 一张都没有就是纯文生图，所以这是空数组也合法。
     *
     * 与 `references` 分开：那是产品图模式用来拆解场景的参考，
     * 这里的图会原样随请求提交，位置和顺序都是用户自己排的。
     * 和产品图、参考图一样只在本次会话有效：里面存的是 blob 地址，刷新即失效。
     */
    editInputs: ReferenceImage[];

    /**
     * 操作者手写的补充描述（如「桌面放一台手机和平板做点缀」）。
     * 只作为场景/道具层的附加要求拼进 prompt，永远不覆盖产品锁与配色锁。
     */
    extraPrompt: string;

    /** 两个入口各自的输出参数（比例 / 分辨率 / 张数 / 模型），互不影响。 */
    outputByEntry: Record<StudioEntry, StudioOutputParams>;
    /** 产品在成片里的占比档位；auto 表示跟随风格，不写构图块。 */
    subjectScale: EcomSubjectScale;
    /** 产品在成片里的落点；center 为默认，不干预。 */
    subjectAnchor: EcomSubjectAnchor;
    /** 画布上拖出来的自由构图框；null 表示跟随风格，不写 [Framing]。 */
    subjectBox: EcomSubjectBox | null;
    /** 参考图是否随请求一起提交（需模型支持多图）。 */
    withReferenceImage: boolean;
    /** 是否保留风格自带的展示台（亚克力垫块/石膏台）。默认关，产品直接落在场景表面上。 */
    showRiser: boolean;
    /**
     * 出图是否带透明背景。
     *
     * 只有文生图/图生图会真的发出去：产品图模式的背景由视觉配方决定，
     * 再叠一个「透明」会把配方里的场景描述和请求参数互相打架。
     * 默认关，未开时请求里不带 background 字段，与加这个开关之前逐字一致。
     */
    transparentBackground: boolean;
    /**
     * 文生图/图生图的提示词草稿。
     *
     * 与产品图模式的 `extraPrompt` 不是一回事：那段只补场景层，这里的文字就是完整提示词。
     * 跟着偏好一起存盘，刷新或切回产品图再切回来都还在；产品图模式不读也不发它。
     */
    prompt: string;
    /**
     * 正文的上一次快照（优化或反推之前）。
     *
     * 任何一次改写正文（手输、优化、反推、取提示词库）都会把它清掉：留着的话，
     * 「撤销」会把用户后来手改的内容一起回退到很久以前的那一版。
     * 所以改写方的顺序是「先写正文、再挂还原点」，见 `setPrompt`。
     */
    promptUndo?: StudioPromptUndo;
    /** 识别（看图拆解）用的多模态模型（仅产品图使用），空表示按 text 能力自动取。 */
    visionModel: string;

    results: StudioResult[];
    /** 刷新后结果图地址是否已经尝试还原完毕。用来区分「还在还原」和「本地副本真的没了」。 */
    resultsReady: boolean;
    /** 两个入口各自的生成任务状态，支持同时生成。 */
    runs: Record<StudioEntry, StudioRunState>;

    setProduct: (image?: ReferenceImage) => void;
    setAnalysis: (analysis: EcomProductAnalysis | undefined) => void;
    setAnalysisStatus: (status: AnalysisStatus, error?: string) => void;
    setCategory: (category: EcomCategoryId, subject?: string) => void;
    /** 写入本地采样的主色；已有 analysis 时顺手补进去，保持单一数据源。 */
    setProductColor: (hex?: string) => void;

    selectStyle: (id: string) => void;
    setPaletteIndex: (index: number) => void;
    setEntry: (entry: StudioEntry) => void;
    setAnglePolicy: (policy: EcomAnglePolicy) => void;
    setTargetAngle: (angle?: EcomAngleId) => void;

    addReference: (image: ReferenceImage, mode: EcomReferenceMode) => void;
    setReferenceMode: (id: string, mode: EcomReferenceMode) => void;
    setReferenceDigest: (id: string, patch: Partial<Pick<StudioReference, "digest" | "status" | "error">>) => void;
    removeReference: (id: string) => void;

    /** 图生图：追加一张输入图（超出 4 张的部分直接忽略）。 */
    addEditInput: (image: ReferenceImage) => void;
    /**
     * 把某张生成结果收作参考图（拖动或点按钮）。
     *
     * 复用结果自己的 `storageKey`，不另存一份：同一张图在「结果」与「参考图」里指向
     * 同一个 blob，省一次写盘，也不会出现两个 key 各自失效。返回状态而不是自己弹提示，
     * 因为 store 里没有 i18n。
     */
    addResultAsEditInput: (resultId: string) => "added" | "duplicate" | "full" | "expired" | "missing";
    /** 拖动排序：把 from 位置搬到 to 位置，正文里的「图片N」跟着一起换位。 */
    moveEditInput: (from: number, to: number) => void;
    removeEditInput: (id: string) => void;

    setRatio: (ratio: string, entry?: StudioEntry) => void;
    setScale: (scale: string, entry?: StudioEntry) => void;
    setCount: (count: number, entry?: StudioEntry) => void;
    setSubjectScale: (scale: EcomSubjectScale) => void;
    setSubjectAnchor: (anchor: EcomSubjectAnchor) => void;
    setSubjectBox: (box: EcomSubjectBox | null) => void;
    setExtraPrompt: (text: string) => void;
    setWithReferenceImage: (value: boolean) => void;
    setShowRiser: (value: boolean) => void;
    setTransparentBackground: (value: boolean) => void;
    setPrompt: (text: string) => void;
    setPromptUndo: (value?: StudioPromptUndo) => void;
    setModel: (model: string, entry?: StudioEntry) => void;
    setVisionModel: (model: string) => void;

    addResults: (results: StudioResult[]) => void;
    /** 某入口落库一张新图：同步写入共用结果墙与该入口的本批已交付记录。 */
    deliverResult: (entry: StudioEntry, result: StudioResult) => void;
    removeResult: (id: string) => void;
    clearResults: () => void;
    beginRun: (entry: StudioEntry, snapshot: { count: number; ratio: string }) => void;
    endRun: (entry: StudioEntry) => void;
    setRunError: (entry: StudioEntry, error?: string) => void;
    setRunNotice: (entry: StudioEntry, notice?: string) => void;
    setRunEndpoint: (entry: StudioEntry, endpoint?: string) => void;
    /** 更新单条结果的 dataUrl（如图片失效自愈后回写）。 */
    updateResultUrl: (id: string, dataUrl: string) => void;
    reset: () => void;
};

const ECOM_STUDIO_STORE_KEY = "ecom-studio-settings";

/** rehydrate 完成前一律不写盘：否则页面初始化时的 set 会把上次会话的数据覆盖成默认值。 */
let hydrated = false;

/** 按入口隔离的模块级取消句柄：支持双入口同时生成，页面切换卸载后仍能精准取消指定入口。 */
const activeGenerateControllers: Partial<Record<StudioEntry, AbortController>> = {};

export function beginStudioGenerate(entry: StudioEntry) {
    activeGenerateControllers[entry]?.abort();
    const controller = new AbortController();
    activeGenerateControllers[entry] = controller;
    return controller;
}

export function finishStudioGenerate(entry: StudioEntry, controller: AbortController) {
    if (activeGenerateControllers[entry] === controller) delete activeGenerateControllers[entry];
}

export function cancelStudioGenerate(entry: StudioEntry) {
    activeGenerateControllers[entry]?.abort();
}

const DEFAULT_OUTPUT_PARAMS: StudioOutputParams = {
    ratio: "1:1",
    scale: "2k",
    count: 1,
    model: "",
};

function createEmptyRun(): StudioRunState {
    return { generating: false, pendingCount: 0, pendingRatio: "", deliveredIds: [], startedAt: 0 };
}

function createInitialRuns(): Record<StudioEntry, StudioRunState> {
    return { product: createEmptyRun(), free: createEmptyRun() };
}

function createInitialOutputs(): Record<StudioEntry, StudioOutputParams> {
    return { product: { ...DEFAULT_OUTPUT_PARAMS }, free: { ...DEFAULT_OUTPUT_PARAMS } };
}

const PREFERENCE_DEFAULTS = {
    /** -1 表示按产品机身明暗自动挑反差最大的一套。 */
    paletteIndex: -1,
    styleId: ECOM_DEFAULT_STYLE_ID,
    entry: "product" as StudioEntry,
    anglePolicy: "keep" as EcomAnglePolicy,
    outputByEntry: createInitialOutputs(),
    // 构图默认不干预：提示词与旧版逐字一致，用户想调时再动
    subjectScale: "auto" as EcomSubjectScale,
    subjectAnchor: "center" as EcomSubjectAnchor,
    subjectBox: null as EcomSubjectBox | null,
    withReferenceImage: false,
    showRiser: false,
    transparentBackground: false,
    prompt: "",
    visionModel: "",
};

export const useEcomStudioStore = create<EcomStudioStore>()(
    persist(
        (set, get) => ({
            analysisStatus: "idle",
            categoryLocked: false,
            references: [],
            editInputs: [],
            results: [],
            resultsReady: false,
            runs: createInitialRuns(),
            // 手写补充属于本次内容，不算偏好，故意不进 partialize：换产品/刷新后不会悄悄带上一段旧要求
            extraPrompt: "",
            ...PREFERENCE_DEFAULTS,

            setProduct: (image) =>
                set((state) => {
                    if (state.productImage?.storageKey === image?.storageKey && state.productImage?.dataUrl === image?.dataUrl) return state;
                    return {
                        productImage: image,
                        /*
                         * 换图后只剩品类还成立（用户可能手动选过），其余字段都是上一件产品的
                         * 结构、材质、机位与主色——留着它们，在新识别返回前提示词会照着上一件写。
                         * 所以这里只留品类，状态回到 idle，等新图的识别结果覆盖。
                         */
                        analysis: image ? (state.analysis ? { category: state.analysis.category, subject: "" } : undefined) : undefined,
                        analysisStatus: "idle",
                        analysisError: undefined,
                        categoryLocked: false,
                        // 采样色属于这张产品图，换图必须清掉，否则会拿上一件的色号锁新图
                        productColor: undefined,
                        references: [],
                        // 已生成的结果自带风格与提示词快照，跟当前产品图无关；删产品图不该把历史记录一起清掉
                        results: state.results,
                        targetAngle: undefined,
                        anglePolicy: "keep",
                    };
                }),
            // 模型没给主色时用本地采样补上：色号是 [Color] 唯一可量化的锚点
            setAnalysis: (analysis) =>
                set((state) => ({
                    analysis: analysis && !analysis.mainColor && state.productColor ? { ...analysis, mainColor: state.productColor } : analysis,
                    analysisStatus: analysis ? "done" : "idle",
                })),
            setAnalysisStatus: (status, error) => set({ analysisStatus: status, analysisError: error }),
            setProductColor: (productColor) =>
                set((state) => {
                    if (!productColor) return { productColor };
                    /*
                     * 识别可能整个失败（没配渠道、模型不返回 JSON），此时 analysis 是空的，
                     * 主色就没有落脚点——而它恰恰是失败时唯一还靠得住的锁色依据。
                     * 所以给一份最小占位：品类仍是 other，subject 留空（不虚构主体，
                     * 提示词里那段本来就会因为空串自动略过）。
                     */
                    if (!state.analysis) return { productColor, analysis: { category: "other" as const, subject: "", mainColor: productColor } };
                    // 已经有模型给的主色就不覆盖它：模型能排除屏幕反光这类干扰
                    if (state.analysis.mainColor) return { productColor };
                    return { productColor, analysis: { ...state.analysis, mainColor: productColor } };
                }),
            setCategory: (category, subject) =>
                set((state) => ({
                    categoryLocked: true,
                    analysis: {
                        // 逐字段重建会漏掉后续新增的识别字段（如多件图的件数），这里整份铺开再覆盖用户改的那两项
                        ...state.analysis,
                        category,
                        subject: subject || state.analysis?.subject || "",
                        // 识别整体失败时 analysis 是空的，用户手动选品类会创建这一份，主色得一起带上
                        mainColor: state.analysis?.mainColor ?? state.productColor,
                    },
                })),

            selectStyle: (id) => set({ styleId: id, paletteIndex: -1 }),
            setPaletteIndex: (index) => set({ paletteIndex: index }),
            setEntry: (entry) => set({ entry }),
            setAnglePolicy: (policy) =>
                set((state) => ({
                    anglePolicy: policy,
                    // 退出换角时清掉目标机位，避免下次进入带着旧选择
                    targetAngle: policy === "keep" ? undefined : state.targetAngle,
                })),
            setTargetAngle: (angle) => set({ targetAngle: angle }),

            addReference: (image, mode) => set((state) => ({ references: [...state.references, { image, mode, status: "idle" }] })),
            setReferenceMode: (id, mode) =>
                set((state) => ({
                    references: state.references.map((item) =>
                        item.image.id === id
                            ? // 换模式后旧拆解结果失效，字段权限不同
                              { ...item, mode, digest: undefined, status: "idle", error: undefined }
                            : item,
                    ),
                })),
            setReferenceDigest: (id, patch) => set((state) => ({ references: state.references.map((item) => (item.image.id === id ? { ...item, ...patch } : item)) })),
            removeReference: (id) => set((state) => ({ references: state.references.filter((item) => item.image.id !== id) })),
            // 上限挡在 store 里：连续拖进多张时组件层的 remaining 可能算旧值，最终由这里兜住
            addEditInput: (image) => set((state) => (state.editInputs.length >= EDIT_INPUT_MAX ? state : { editInputs: [...state.editInputs, image] })),
            addResultAsEditInput: (resultId) => {
                const state = get();
                const item = state.results.find((result) => result.id === resultId);
                if (!item) return "missing";
                // 本地副本已丢（刷新后没还原出来）时别把空地址塞进槽位，那只会变成一张破图
                if (!item.dataUrl) return "expired";
                if (state.editInputs.length >= EDIT_INPUT_MAX) return "full";
                /*
                 * 同一张结果拖两次不该变成两张参考图。按 storageKey 判重而不是按结果 id：
                 * 复制过、下载后再传回来的图没有同一个 id，但真正会吵架的是同一份 blob。
                 */
                if (item.storageKey && state.editInputs.some((input) => input.storageKey === item.storageKey)) return "duplicate";
                set((current) => ({
                    editInputs: [...current.editInputs, { id: nanoid(), name: item.label, type: item.mimeType, dataUrl: item.dataUrl, storageKey: item.storageKey }],
                }));
                return "added";
            },
            moveEditInput: (from, to) =>
                set((state) => {
                    const editInputs = moveItemTo(state.editInputs, from, to);
                    if (editInputs === state.editInputs) return state;
                    // 编号跟着图走：按 id 反查新下标，而不是按数字平移，避免以后加删除/插入时算错
                    const nextIndexById = new Map(editInputs.map((item, index) => [item.id, index]));
                    const order = state.editInputs.map((item) => nextIndexById.get(item.id) ?? -1);
                    return { editInputs, prompt: remapImageReferenceLabels(state.prompt, order) };
                }),
            removeEditInput: (id) =>
                set((state) => {
                    const index = state.editInputs.findIndex((item) => item.id === id);
                    if (index < 0) return state;
                    const editInputs = state.editInputs.filter((item) => item.id !== id);
                    // 编号即提交顺序：删一张后提示词里的「图片N」要跟着重排，否则会指向错的那张
                    return { editInputs, prompt: renumberImageReferenceLabels(state.prompt, index, editInputs.length) };
                }),

            setRatio: (ratio, target) =>
                set((state) => {
                    const key = target ?? state.entry;
                    const prevRatio = state.outputByEntry[key].ratio;
                    const nextOutput = { ...state.outputByEntry, [key]: { ...state.outputByEntry[key], ratio } };
                    if (key !== "product" || prevRatio === ratio || !state.subjectBox || state.subjectScale === "auto") {
                        return { outputByEntry: nextOutput };
                    }
                    // 仅当当前框正好对应旧比例的居中档位时，同步按新比例换算宽幅上限，避免弹窗未开时胶囊仍显示旧比例宽度
                    const prevPreset = boxFromScale(state.subjectScale, state.subjectAnchor, prevRatio);
                    const matchesPreset =
                        prevPreset &&
                        Math.abs(state.subjectBox.w - prevPreset.w) <= 0.1 &&
                        Math.abs(state.subjectBox.cx - prevPreset.cx) <= 0.1 &&
                        Math.abs(state.subjectBox.cy - prevPreset.cy) <= 0.1;
                    return {
                        outputByEntry: nextOutput,
                        ...(matchesPreset ? { subjectBox: boxFromScale(state.subjectScale, state.subjectAnchor, ratio) } : {}),
                    };
                }),
            setScale: (scale, target) =>
                set((state) => {
                    const key = target ?? state.entry;
                    return { outputByEntry: { ...state.outputByEntry, [key]: { ...state.outputByEntry[key], scale } } };
                }),
            setCount: (count, target) =>
                set((state) => {
                    const key = target ?? state.entry;
                    const clamped = Math.max(1, Math.min(4, Math.round(count)));
                    return { outputByEntry: { ...state.outputByEntry, [key]: { ...state.outputByEntry[key], count: clamped } } };
                }),
            // 档位只是产品图画布上的快捷方式：按产品图自己的比例算，不受自由生图比例影响
            setSubjectScale: (subjectScale) =>
                set((state) => ({
                    subjectScale,
                    subjectAnchor: "center",
                    subjectBox: boxFromScale(subjectScale, "center", state.outputByEntry.product.ratio),
                })),
            setSubjectAnchor: (subjectAnchor) =>
                set((state) => ({
                    subjectAnchor,
                    subjectBox: boxFromScale(state.subjectScale === "auto" ? "medium" : state.subjectScale, subjectAnchor, state.outputByEntry.product.ratio),
                })),
            // 拖动 / 缩放写回精确框；落了框就不再依赖档位，摘要与提示词都看这个值
            setSubjectBox: (subjectBox) => set({ subjectBox }),
            setExtraPrompt: (text) => set({ extraPrompt: text.slice(0, ECOM_EXTRA_PROMPT_MAX) }),
            setWithReferenceImage: (value) => set({ withReferenceImage: value }),
            setShowRiser: (value) => set({ showRiser: value }),
            setTransparentBackground: (value) => set({ transparentBackground: value }),
            // 改正文一律作废旧的还原点；优化 / 反推自己也是先 setPrompt 再 setPromptUndo
            setPrompt: (text) => set({ prompt: text.slice(0, STUDIO_PROMPT_MAX), promptUndo: undefined }),
            setPromptUndo: (promptUndo) => set({ promptUndo }),
            setModel: (model, target) =>
                set((state) => {
                    const key = target ?? state.entry;
                    return { outputByEntry: { ...state.outputByEntry, [key]: { ...state.outputByEntry[key], model } } };
                }),
            setVisionModel: (visionModel) => set({ visionModel }),

            addResults: (results) => set((state) => ({ results: [...results, ...state.results].slice(0, 60) })),
            deliverResult: (entry, result) =>
                set((state) => {
                    const run = state.runs[entry];
                    return {
                        results: [result, ...state.results].slice(0, 60),
                        runs: {
                            ...state.runs,
                            [entry]: { ...run, deliveredIds: [result.id, ...run.deliveredIds] },
                        },
                    };
                }),
            // 只删记录不删图片：「存到我的素材」用的是同一个 storageKey，图片由 cleanupUnusedImages 统一回收
            removeResult: (id) =>
                set((state) => ({
                    results: state.results.filter((item) => item.id !== id),
                    runs: {
                        product: { ...state.runs.product, deliveredIds: state.runs.product.deliveredIds.filter((itemId) => itemId !== id) },
                        free: { ...state.runs.free, deliveredIds: state.runs.free.deliveredIds.filter((itemId) => itemId !== id) },
                    },
                })),
            clearResults: () =>
                set((state) => ({
                    results: [],
                    runs: {
                        product: { ...state.runs.product, deliveredIds: [] },
                        free: { ...state.runs.free, deliveredIds: [] },
                    },
                })),
            beginRun: (entry, snapshot) =>
                set((state) => ({
                    runs: {
                        ...state.runs,
                        [entry]: {
                            ...state.runs[entry],
                            generating: true,
                            pendingCount: snapshot.count,
                            pendingRatio: snapshot.ratio,
                            deliveredIds: [],
                            startedAt: Date.now(),
                            error: undefined,
                            notice: undefined,
                        },
                    },
                })),
            endRun: (entry) =>
                set((state) => ({
                    runs: {
                        ...state.runs,
                        [entry]: { ...state.runs[entry], generating: false },
                    },
                })),
            setRunError: (entry, error) =>
                set((state) => ({
                    runs: {
                        ...state.runs,
                        [entry]: { ...state.runs[entry], error },
                    },
                })),
            setRunNotice: (entry, notice) =>
                set((state) => ({
                    runs: {
                        ...state.runs,
                        [entry]: { ...state.runs[entry], notice },
                    },
                })),
            setRunEndpoint: (entry, lastEndpoint) =>
                set((state) => ({
                    runs: {
                        ...state.runs,
                        [entry]: { ...state.runs[entry], lastEndpoint },
                    },
                })),
            updateResultUrl: (id, dataUrl) =>
                set((state) => ({
                    results: state.results.map((item) => (item.id === id ? { ...item, dataUrl } : item)),
                })),

            reset: () =>
                set({
                    productImage: undefined,
                    analysis: undefined,
                    analysisStatus: "idle",
                    analysisError: undefined,
                    categoryLocked: false,
                    productColor: undefined,
                    references: [],
                    editInputs: [],
                    results: [],
                    runs: createInitialRuns(),
                    targetAngle: undefined,
                    // 提示词属于本次内容，换一单就清空；输出参数与配方偏好保留
                    prompt: "",
                    promptUndo: undefined,
                    // 风格与截面偏好保留，换产品时不用重选
                    anglePolicy: get().anglePolicy,
                    styleId: get().styleId,
                    paletteIndex: get().paletteIndex,
                }),
        }),
        {
            name: ECOM_STUDIO_STORE_KEY,
            /*
             * localforage 是异步的，hydrate 之前页面里的 set（例如自动选中第一个风格）
             * 会把初始默认值直接写回磁盘，把上次会话的数据覆盖掉 —— 结果就是刷新后记录与偏好全没了。
             * 所以磁盘写入要等 rehydrate 结束再放行。
             */
            storage: createJSONStorage(() => ({
                getItem: (name) => localForageStorage.getItem(name),
                setItem: (name, value) => (hydrated ? localForageStorage.setItem(name, value) : Promise.resolve()),
                removeItem: (name) => localForageStorage.removeItem(name),
            })),
            /*
             * 偏好 + 生成结果都持久化。
             * 结果里只存元数据与 storageKey，图片本体一直在 IndexedDB 里，所以这里体积很小；
             * dataUrl 是 session 内才有效的 blob URL，刷新后一律由 storageKey 重新解析。
             */
            partialize: (state) => ({
                styleId: state.styleId,
                paletteIndex: state.paletteIndex,
                entry: state.entry,
                anglePolicy: state.anglePolicy,
                targetAngle: state.anglePolicy === "change" ? state.targetAngle : undefined,
                outputByEntry: state.outputByEntry,
                subjectScale: state.subjectScale,
                subjectAnchor: state.subjectAnchor,
                subjectBox: state.subjectBox,
                withReferenceImage: state.withReferenceImage,
                showRiser: state.showRiser,
                transparentBackground: state.transparentBackground,
                prompt: state.prompt,
                visionModel: state.visionModel,
                results: state.results.map((item) => ({ ...item, dataUrl: "" })),
            }),
            onRehydrateStorage: () => () => {
                hydrated = true;
                void restoreResultUrls();
            },
            version: 6,
            merge: (persisted, current) => {
                const raw = (persisted ?? {}) as Partial<EcomStudioStore>;
                return {
                    ...current,
                    ...raw,
                    outputByEntry: {
                        product: { ...DEFAULT_OUTPUT_PARAMS, ...raw.outputByEntry?.product },
                        free: { ...DEFAULT_OUTPUT_PARAMS, ...raw.outputByEntry?.free },
                    },
                    runs: current.runs,
                };
            },
        },
    ),
);

/** 刷新后旧 blob URL 已失效，按 storageKey 从 IndexedDB 重新取一次。 */
async function restoreResultUrls() {
    const current = useEcomStudioStore.getState().results;
    if (!current.length) {
        useEcomStudioStore.setState({ resultsReady: true });
        return;
    }
    try {
        const entries = await Promise.all(
            current.map(async (item): Promise<[string, string]> => [
                item.id,
                item.storageKey ? await resolveImageUrl(item.storageKey, item.dataUrl).catch(() => item.dataUrl) : item.dataUrl,
            ]),
        );
        const urlById = new Map(entries);
        // 按当前最新 results 合并，避免还原期间用户删除 / 清空 / 新增的结果被旧快照覆盖
        useEcomStudioStore.setState((state) => ({
            results: state.results.map((item) => {
                if (item.dataUrl) return item;
                const resolved = urlById.get(item.id);
                return resolved ? { ...item, dataUrl: resolved } : item;
            }),
            resultsReady: true,
        }));
    } catch {
        useEcomStudioStore.setState({ resultsReady: true });
    }
}

/**
 * 直接从磁盘读取图像工作台持久化结果里引用的图片 storageKey。
 * 刷新后用户在画布或素材库执行删除触发 cleanupUnusedImages 时，本 store 可能尚未完成异步 rehydrate，
 * 直接读内存会拿到空 results 而把历史生成图全部误删。
 */
export async function persistentStudioStorageKeys(): Promise<Set<string>> {
    try {
        const raw = await localForageStorage.getItem(ECOM_STUDIO_STORE_KEY);
        if (!raw) return new Set<string>();
        const parsed = JSON.parse(raw) as { state?: { results?: StudioResult[] } };
        return collectImageStorageKeys(parsed.state?.results);
    } catch {
        return new Set<string>();
    }
}
/** 当前生成路径：产品图固定 product；自由生图按有没有参考图分成 text / edit。 */
export function studioModeOf(entry: StudioEntry, imageCount: number): StudioMode {
    if (entry === "product") return "product";
    return imageCount > 0 ? "edit" : "text";
}

/**
 * 页面与结果墙共用这一份派生。
 * 图数一变路径跟着变，不存在「删光图还标着图生图」这种要手动同步的状态。
 */
export function useStudioMode() {
    const entry = useEcomStudioStore((state) => state.entry);
    const imageCount = useEcomStudioStore((state) => state.editInputs.length);
    return studioModeOf(entry, imageCount);
}

/** 已完成的拆解结果，按上传顺序参与字段合并。页面需要按引用做 memo 时直接用这个纯函数。 */
export function digestsOf(references: StudioReference[]) {
    return references.filter((item) => item.status === "done" && item.digest).map((item) => item.digest!);
}

export function useStudioDigests() {
    const references = useEcomStudioStore((state) => state.references);
    return digestsOf(references);
}

/** 参考图给出的机位（构图版式模式），用于自动切换角。 */
export function referenceAngleOf(references: StudioReference[]) {
    for (const item of references) {
        if (item.mode !== "layout" || !item.digest?.angle) continue;
        const angle = findEcomAngle(item.digest.angle);
        if (angle) return angle;
    }
    return undefined;
}
