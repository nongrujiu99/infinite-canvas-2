import { App, Button, Image, Tooltip } from "antd";
import { BookmarkPlus, Download, FolderPlus, ImageOff, ImagePlus, Images, Maximize2, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PromptTemplateDialog, type PromptTemplateDraft } from "@/components/prompts/prompt-template-dialog";
import { STUDIO_RESULT_DRAG_TYPE } from "@/constant/studio/drag";
import { EDIT_INPUT_MAX } from "@/constant/studio/edit";
import { STUDIO_ENTRY_LABEL_KEY, STUDIO_MODE_LABEL_KEY } from "@/constant/studio/modes";
import { useConfirmDelete } from "@/hooks/use-confirm-delete";
import { parseAspectRatio } from "@/lib/media-size";
import { cn } from "@/lib/utils";
import { rebuildImageUrl } from "@/services/image-storage";
import { useEcomStudioStore, useStudioMode, type StudioEntry, type StudioResult } from "@/stores/studio/use-ecom-studio-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { usePromptLibraryStore } from "@/stores/use-prompt-library-store";

// 五颗按钮要塞进最窄 152px 的列里，间距压到 2px：5×24 + 4×2 + 边框仍有余量
const ACTION = "flex size-6 items-center justify-center rounded-lg bg-background/85 text-foreground/80 backdrop-blur-sm transition hover:bg-background hover:text-foreground";

/** 瀑布流的列宽下限与间距，两处都要用，提到外面免得对不上。 */
const COLUMN_MIN = 152;
const COLUMN_GAP = 8;
/** 标签行的相对高度（约 26px 除以 170px 列宽）。估算列高用，不影响实际渲染。 */
const LABEL_RATIO = 0.16;

/**
 * 成片的实际宽高比。
 *
 * 生成出来的图不一定是正方形：3:4 的竖图、16:9 的横图塞进同一个方格里，
 * `object-cover` 会把它裁掉一截，等于用户看不到自己刚花钱出的那张图。
 * 所以卡片按图片自己的比例撑开：优先用解码出的真实尺寸，缺失时退回请求档位，最后兜 1:1。
 */
function aspectOf(item: Pick<StudioResult, "width" | "height" | "ratio">) {
    if (item.width > 0 && item.height > 0) return item.width / item.height;
    const parsed = parseAspectRatio(item.ratio);
    return parsed ? parsed.width / parsed.height : 1;
}

function aspectOfRatio(ratio: string) {
    const parsed = parseAspectRatio(ratio);
    return parsed ? parsed.width / parsed.height : 1;
}

/** 卡片在某一列里占的相对高度：图的高度按宽高比算，再加上标签行。 */
function cellWeight(aspect: number) {
    return 1 / aspect + LABEL_RATIO;
}

/**
 * 把卡片分到各列。
 *
 * 不用 CSS 多列是因为它按「总高度均分」切，碰到 break-inside 不让断的卡片就跳过，
 * 实测六张不同比例时第二列底下空了一大截。这里前 N 张先按顺序铺满第一行（保证最新的
 * 从左往右读），之后每张都放进当前最矮的那列，列高自然咬合。
 */
function distribute<T extends { aspect: number }>(cells: T[], count: number) {
    const buckets: T[][] = Array.from({ length: count }, () => []);
    const heights = new Array(count).fill(0);

    for (const cell of cells) {
        // 还有空列时按顺序铺，第一行才是「不折行」的从左到右
        const empty = heights.indexOf(0);
        let target = empty;
        if (target < 0) {
            let shortest = Infinity;
            for (let index = 0; index < count; index += 1) {
                if (heights[index] < shortest) {
                    shortest = heights[index];
                    target = index;
                }
            }
        }
        buckets[target].push(cell);
        heights[target] += cellWeight(cell.aspect);
    }

    return buckets;
}

/**
 * 列数跟着容器宽度走：列宽不小于 COLUMN_MIN，宽多少就放几列。
 *
 * 用 callback ref 而不是 useEffect + ref：结果区在空状态下会提前 return，那个容器根本
 * 没挂上，effect 只跑一次的写法等有图了也不会再测，列数会永远停在 1。
 */
function useColumnCount() {
    const [node, setNode] = useState<HTMLDivElement | null>(null);
    const [count, setCount] = useState(1);

    useEffect(() => {
        if (!node) return;

        const update = () => {
            const width = node.clientWidth;
            if (!width) return;
            setCount(Math.max(1, Math.floor((width + COLUMN_GAP) / (COLUMN_MIN + COLUMN_GAP))));
        };

        update();
        const observer = new ResizeObserver(update);
        observer.observe(node);
        return () => observer.disconnect();
    }, [node]);

    return { ref: setNode, count };
}

/**
 * 生成用时。
 *
 * 出图要等 20–60 秒，光有个转圈看不出「到底还在不在跑」。按实际 startedAt 计算，
 * 切页返回或双入口并发时都能准确反映仍在跑的最早批次已等待多久。
 */
function useElapsedSeconds(active: boolean, startedAt: number) {
    const [seconds, setSeconds] = useState(0);

    useEffect(() => {
        if (!active) {
            setSeconds(0);
            return;
        }
        const origin = startedAt || Date.now();
        const sync = () => setSeconds(Math.max(0, Math.floor((Date.now() - origin) / 1000)));
        sync();
        const timer = window.setInterval(sync, 1000);
        return () => window.clearInterval(timer);
    }, [active, startedAt]);

    return seconds;
}

/**
 * 生成中的占位卡。
 *
 * 宽高比也照这次的档位来——出图时是同一格从骨架换成照片，而不是整块面板重排。
 * 扫光按序号错开，生成两张以上时不会同步呼吸。
 */
function PendingCard({ label, ratio, aspect, index }: { label?: string; ratio: string; aspect: number; index: number }) {
    const { t } = useTranslation();

    return (
        <figure className="overflow-hidden rounded-xl border border-border">
            <div className="relative overflow-hidden border-b border-border/60" style={{ aspectRatio: aspect }}>
                <div
                    className="result-pending-sweep absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-foreground/8 to-transparent"
                    style={{ animationDelay: `${index * 240}ms` }}
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
                    <Sparkles className="size-4 animate-pulse text-muted-foreground/70" strokeWidth={1.5} />
                    <span className="text-xs text-muted-foreground/80">{t("studio.result.workingCell")}</span>
                </div>
            </div>
            <figcaption className="flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground/70">
                <span className="min-w-0 truncate">{label || t("studio.result.working")}</span>
                <span className="opacity-40">·</span>
                <span className="shrink-0 tabular-nums">{ratio}</span>
            </figcaption>
        </figure>
    );
}

function extensionOf(mimeType: string) {
    const mime = mimeType.toLowerCase();
    if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
    if (mime.includes("webp")) return "webp";
    if (mime.includes("gif")) return "gif";
    return "png";
}

/**
 * 结果图本体。
 *
 * 持久化时 dataUrl 被清空、刷新后由 storageKey 异步还原，所以首帧拿到的可能是空地址；
 * 少数情况下本地副本已经丢了，地址永远还原不出来。两种状态都要有自己的样子，
 * 否则用户看到的是破图图标或一整片 alt 文字。
 */
function ResultImage({ item, dimmed, ready, onHealed }: { item: StudioResult; dimmed: boolean; ready: boolean; onHealed: (url: string) => void }) {
    const { t } = useTranslation();
    const [failed, setFailed] = useState(false);
    const healedRef = useRef(false);

    // 地址被还原后重新给一次机会，不要把上一轮的失败状态带下来
    useEffect(() => {
        setFailed(false);
        healedRef.current = false;
    }, [item.dataUrl]);

    const handleError = () => {
        // 内存中缓存的 blob: 地址可能已失效，先从 IndexedDB 重建一次自愈
        if (item.storageKey && !healedRef.current) {
            healedRef.current = true;
            void rebuildImageUrl(item.storageKey).then((rebuilt) => {
                if (rebuilt && rebuilt !== item.dataUrl) onHealed(rebuilt);
                else setFailed(true);
            });
            return;
        }
        setFailed(true);
    };

    // 还原还没跑完：先给一块安静的空位，不谎称「加载中」也不谎称「已失效」
    if (!item.dataUrl && !ready) return <div className="size-full animate-pulse bg-muted/60" />;

    if (!item.dataUrl || failed) {
        return (
            <div className="flex size-full flex-col items-center justify-center gap-1.5 bg-muted/50 px-2 text-center">
                <ImageOff className="size-4 text-muted-foreground/50" strokeWidth={1.5} />
                <span className="text-xs text-muted-foreground/80">{t("studio.result.imageMissing")}</span>
            </div>
        );
    }

    return (
        <Image
            src={item.dataUrl}
            alt={item.label}
            className="size-full object-cover"
            style={{ width: "100%", height: "100%", ...(dimmed ? { opacity: 0.5 } : null) }}
            preview={{ cover: <Maximize2 className="size-4" /> }}
            onError={handleError}
        />
    );
}

export function ResultGrid() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const confirmDelete = useConfirmDelete();
    const results = useEcomStudioStore((state) => state.results);
    const resultsReady = useEcomStudioStore((state) => state.resultsReady);
    const entry = useEcomStudioStore((state) => state.entry);
    const mode = useStudioMode();
    // 共用结果墙汇总两个入口正在跑的批次：支持产品图与自由生图同时生成、各自展示骨架卡
    const runs = useEcomStudioStore((state) => state.runs);
    const activeEntries = useMemo(
        () => (["product", "free"] as StudioEntry[]).filter((key) => runs[key].generating),
        [runs],
    );
    const anyGenerating = activeEntries.length > 0;
    const totalPendingCount = activeEntries.reduce((sum, key) => sum + runs[key].pendingCount, 0);
    const earliestStartedAt = activeEntries.length ? Math.min(...activeEntries.map((key) => runs[key].startedAt || Date.now())) : 0;
    // 交付提示按当前入口展示，避免自由生图的「透明底未生效」串到产品图下
    const generateNotice = runs[entry].generating ? undefined : runs[entry].notice;
    const clearResults = useEcomStudioStore((state) => state.clearResults);
    const removeResult = useEcomStudioStore((state) => state.removeResult);
    const updateResultUrl = useEcomStudioStore((state) => state.updateResultUrl);
    const addAsset = useAssetStore((state) => state.addAsset);
    const addPromptTemplate = usePromptLibraryStore((state) => state.addPrompt);
    const addResultAsEditInput = useEcomStudioStore((state) => state.addResultAsEditInput);
    const [templateOf, setTemplateOf] = useState<StudioResult | null>(null);
    /** 正在被拖动的那张：淡下去，和「拖起来了」有对应的视觉反馈。 */
    const [draggingId, setDraggingId] = useState<string>();
    const elapsed = useElapsedSeconds(anyGenerating, earliestStartedAt);
    const { ref: gridRef, count: columnCount } = useColumnCount();

    /*
     * 只有真正新出的图才播淡入。分列是按高度贪心算的，新增一张会让后面的卡换列、
     * 也就是重新挂载；要是每张都播动画，整面图墙会一起闪一下。
     */
    const seenIds = useRef<string[]>([]);
    const freshIds = useMemo(() => {
        const seen = new Set(seenIds.current);
        return new Set(results.filter((item) => !seen.has(item.id)).map((item) => item.id));
    }, [results]);
    useEffect(() => {
        seenIds.current = results.map((item) => item.id);
    }, [results]);

    /** 素材与模板的标签：产品图沿用「电商生图」，文生图/图生图用模式名。 */
    const tagsOf = (item: StudioResult) => [item.mode === "product" ? t("studio.result.tagProduct") : t(STUDIO_MODE_LABEL_KEY[item.mode]), item.label];

    const saveToAssets = (item: StudioResult) => {
        if (!item.dataUrl) {
            message.error(t("studio.result.imageMissing"));
            return;
        }
        addAsset({
            kind: "image",
            title: `${item.label} · ${item.ratio}`,
            coverUrl: item.dataUrl,
            tags: tagsOf(item),
            source: "ecom-studio",
            data: { dataUrl: item.dataUrl, storageKey: item.storageKey, width: item.width, height: item.height, bytes: item.bytes, mimeType: item.mimeType },
            metadata: { prompt: item.prompt, extraPrompt: item.extraPrompt, mode: item.mode, label: item.label, styleId: item.styleId, ratio: item.ratio, anglePolicy: item.anglePolicy },
        });
        message.success(t("studio.result.savedToAssets"));
    };

    /**
     * 把这张结果收作参考图。
     *
     * 和拖到左侧是同一件事、同一条 store 动作，只是路径不同：拖拽更顺手，
     * 按钮解决「不知道能拖」以及触屏拖不动的问题。产品模式没有参考图槽位，所以不显示。
     */
    const useAsReference = (item: StudioResult) => {
        const status = addResultAsEditInput(item.id);
        if (status === "added") message.success(t("studio.mode.referenceAdded"));
        else if (status === "duplicate") message.info(t("studio.mode.referenceExists"));
        else if (status === "full") message.warning(t("studio.mode.editFull", { max: EDIT_INPUT_MAX }));
        else if (status === "expired") message.error(t("studio.result.imageMissing"));
    };

    const download = (item: StudioResult) => {
        if (!item.dataUrl) {
            message.error(t("studio.result.imageMissing"));
            return;
        }
        const link = document.createElement("a");
        link.href = item.dataUrl;
        // 产品图沿用 `ecom-配方-比例-id`；另两种没有配方，用 `image-模式` 打头
        const slug = item.mode === "product" ? `ecom-${item.styleId ?? "style"}` : `image-${item.mode}`;
        link.download = `${slug}-${item.ratio.replace(":", "x")}-${item.id}.${extensionOf(item.mimeType)}`;
        // 远端跨域直链浏览器会忽略 download 属性，补 target="_blank" 避免把当前工作台导航走
        if (/^https?:\/\//i.test(item.dataUrl)) {
            link.target = "_blank";
            link.rel = "noopener noreferrer";
        }
        link.click();
    };

    /*
     * 删除只删记录，图片由回收器统一清理 —— 点错就真的找不回来，
     * 所以和提示词库、素材库一样先确认一次。
     */
    const confirmRemove = (item: StudioResult) => {
        confirmDelete({
            title: t("studio.result.removeConfirm"),
            content: t("studio.result.removeConfirmHint", { name: `${item.label} · ${item.ratio}` }),
            okText: t("studio.result.remove"),
            onOk: () => removeResult(item.id),
        });
    };

    const confirmClear = () => {
        confirmDelete({
            title: t("studio.result.clearConfirm"),
            content: t("studio.result.clearConfirmHint", { count: results.length }),
            okText: t("studio.result.clear"),
            onOk: clearResults,
        });
    };

    /*
     * 存模板时封面直接复用这张结果的 storageKey，不另存一份：
     * 结果图本身就是那次出图的成品，studio 里也不会有人覆写这把 key（不像画布节点
     * 会被编辑、放大覆盖）。回收器把提示词库的 coverStorageKey 算作在用，删结果也不会丢图。
     */
    const saveAsTemplate = ({ title, prompt, category, tags }: PromptTemplateDraft) => {
        const item = templateOf;
        if (!item) return;
        addPromptTemplate({
            title: title || `${item.label} · ${item.ratio}`,
            prompt,
            coverUrl: item.dataUrl,
            coverStorageKey: item.storageKey,
            category,
            tags,
        });
        setTemplateOf(null);
        message.success(t("studio.result.savedToPrompt"));
    };

    /*
     * 汇总两个入口正在生成的剩余骨架卡：每批按自己的比例和剩余张数占位，
     * 双入口同时生成时都能各自逐张让位，互不打架。
     */
    const pendingCells = useMemo(() => {
        const dual = activeEntries.length > 1;
        const list: { key: string; kind: "pending"; index: number; ratio: string; aspect: number; label?: string }[] = [];
        for (const runEntry of activeEntries) {
            const run = runs[runEntry];
            const remaining = Math.max(0, run.pendingCount - run.deliveredIds.length);
            const ratio = run.pendingRatio || "1:1";
            const aspect = aspectOfRatio(ratio);
            const label = dual ? t(STUDIO_ENTRY_LABEL_KEY[runEntry]) : undefined;
            for (let i = 0; i < remaining; i += 1) {
                list.push({ key: `pending-${runEntry}-${i}`, kind: "pending", index: list.length, ratio, aspect, label });
            }
        }
        return list;
    }, [activeEntries, runs, t]);

    const buckets = useMemo(() => {
        /*
         * 顺序是「仍在跑的批次已经出的图 → 还没出的骨架 → 更早的结果」。
         * 用 deliveredIds 精确标记本批已交付结果，双入口交错出图或中途删图都不会算错位置。
         */
        const delivered = new Set(activeEntries.flatMap((key) => runs[key].deliveredIds));
        const fresh = results.filter((item) => delivered.has(item.id)).map((item) => ({ key: item.id, kind: "result" as const, item, aspect: aspectOf(item) }));
        const older = results.filter((item) => !delivered.has(item.id)).map((item) => ({ key: item.id, kind: "result" as const, item, aspect: aspectOf(item) }));
        return distribute([...fresh, ...pendingCells, ...older], columnCount);
    }, [activeEntries, columnCount, pendingCells, results, runs]);

    // 空态提示跟着模式走：文生图没有产品图可上传，照搬电商那句会让人找不到东西
    const emptyHint = mode === "product" ? t("studio.result.emptyHint") : mode === "text" ? t("studio.result.emptyHintText") : t("studio.result.emptyHintEdit");

    if (!results.length && !pendingCells.length) {
        return (
            <div className="flex min-h-[15rem] flex-1 items-center justify-center">
                <div className="flex max-w-[22rem] flex-col items-center gap-1.5 px-6 text-center">
                    <Images className="mb-1 size-5 text-muted-foreground/40" strokeWidth={1.5} />
                    <p className="text-sm font-medium text-foreground">{t("studio.result.empty")}</p>
                    <p className="text-xs leading-5 text-muted-foreground">{emptyHint}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {/* 生成中把「共 N 张 / 清空」换成进度行：固定在板块顶部，滚动结果墙时始终可见 */}
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
                {anyGenerating ? (
                    <>
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                            <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                            {t("studio.result.working")}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                            {t("studio.result.workingMeta", { count: totalPendingCount, seconds: elapsed })}
                        </span>
                    </>
                ) : (
                    <>
                        <span className="text-xs tabular-nums text-muted-foreground">{t("studio.result.count", { count: results.length })}</span>
                        <Button size="small" type="text" className="!h-6 !px-1.5 text-xs" onClick={confirmClear}>
                            {t("studio.result.clear")}
                        </Button>
                    </>
                )}
            </header>

            <div className="hover-scrollbar min-h-0 flex-1 space-y-2 p-2.5 lg:overflow-y-auto">
                {/* 少出了几张 / 透明底未生效：按当前入口展示 */}
                {generateNotice ? <p className="px-0.5 text-xs leading-5 text-amber-700 dark:text-amber-400">{generateNotice}</p> : null}

                {/* 宽高比各自为政，列高参差——所以分列而不是排成网格，短图下面不留白条 */}
                <div ref={gridRef} className="flex items-start gap-2">
                {buckets.map((column, columnIndex) => (
                    <div key={columnIndex} className="flex min-w-0 flex-1 flex-col gap-2">
                        {column.map((cell) =>
                            cell.kind === "pending" ? (
                                <PendingCard key={cell.key} label={cell.label} ratio={cell.ratio} aspect={cell.aspect} index={cell.index} />
                            ) : (
                                <figure
                                    key={cell.key}
                                    className={cn(
                                        "group overflow-hidden rounded-xl border border-border transition",
                                        // 新出图才淡入；换列重挂的旧图不重播，否则整墙一起闪
                                        freshIds.has(cell.item.id) && "result-card-in",
                                    )}
                                >
                                    {/* 容器按真实比例撑开，图就不必裁；antd 的根节点也要给足 100%，否则只靠 img 撑不满 */}
                                    <div
                                        className={cn("relative bg-muted", draggingId === cell.item.id && "opacity-40")}
                                        style={{ aspectRatio: cell.aspect }}
                                        /*
                                         * 拖到左侧参考图。产品模式没有参考图槽位，干脆不给拖起点，
                                         * 免得拖了一半发现哪都放不下。
                                         */
                                        draggable={mode !== "product"}
                                        onDragStart={(event) => {
                                            event.dataTransfer.effectAllowed = "copy";
                                            event.dataTransfer.setData(STUDIO_RESULT_DRAG_TYPE, cell.item.id);
                                            // Firefox 没有文本载荷就不会真正启动拖拽
                                            event.dataTransfer.setData("text/plain", cell.item.label);
                                            setDraggingId(cell.item.id);
                                        }}
                                        onDragEnd={() => setDraggingId(undefined)}
                                    >
                                        <ResultImage item={cell.item} dimmed={anyGenerating} ready={resultsReady} onHealed={(url) => updateResultUrl(cell.item.id, url)} />
                                        {/* 操作只在实际用到时出现，静止状态只留图，图墙才干净 */}
                                        <div className="absolute inset-x-0 bottom-0 flex justify-end gap-0.5 p-1 opacity-100 transition md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                            {/* 图生图的主线是「拿这张继续改」，所以排在第一个 */}
                                            {mode !== "product" ? (
                                                <Tooltip title={`${t("studio.result.useAsReference")} · ${t("studio.result.useAsReferenceHint")}`}>
                                                    <button type="button" aria-label={t("studio.result.useAsReference")} className={ACTION} onClick={() => useAsReference(cell.item)}>
                                                        <ImagePlus className="size-3.5" />
                                                    </button>
                                                </Tooltip>
                                            ) : null}
                                            <Tooltip title={t("studio.result.saveToPrompt")}>
                                                <button type="button" aria-label={t("studio.result.saveToPrompt")} className={ACTION} onClick={() => setTemplateOf(cell.item)}>
                                                    <BookmarkPlus className="size-3.5" />
                                                </button>
                                            </Tooltip>
                                            <Tooltip title={t("studio.result.saveToAssets")}>
                                                <button type="button" aria-label={t("studio.result.saveToAssets")} className={ACTION} onClick={() => saveToAssets(cell.item)}>
                                                    <FolderPlus className="size-3.5" />
                                                </button>
                                            </Tooltip>
                                            <Tooltip title={t("studio.result.download")}>
                                                <button type="button" aria-label={t("studio.result.download")} className={ACTION} onClick={() => download(cell.item)}>
                                                    <Download className="size-3.5" />
                                                </button>
                                            </Tooltip>
                                            <Tooltip title={t("studio.result.remove")}>
                                                <button type="button" aria-label={t("studio.result.remove")} className={cn(ACTION, "hover:text-destructive")} onClick={() => confirmRemove(cell.item)}>
                                                    <Trash2 className="size-3.5" />
                                                </button>
                                            </Tooltip>
                                        </div>
                                    </div>
                                    <figcaption className="flex flex-nowrap items-center gap-1 px-2 py-1 text-xs text-muted-foreground">
                                        {/* 名称是唯一可伸缩的一段：限宽 + 省略号，长配方名不会把比例和尺寸挤出卡片 */}
                                        <span className="min-w-0 max-w-[60%] truncate" title={cell.item.label}>
                                            {cell.item.label}
                                        </span>
                                        <span className="shrink-0 opacity-40">·</span>
                                        {/* 比例与真实像素合成一个不可断的组，窄卡里也不会被折成两行 */}
                                        <span className="shrink-0 tabular-nums whitespace-nowrap">
                                            {cell.item.ratio}
                                            {cell.item.width > 0 && cell.item.height > 0 ? (
                                                <span className="opacity-70">
                                                    <span className="mx-1 opacity-60">·</span>
                                                    {cell.item.width}×{cell.item.height}
                                                </span>
                                            ) : null}
                                        </span>
                                    </figcaption>
                                </figure>
                            ),
                        )}
                    </div>
                ))}
            </div>

                {/* 第一次用不知道要等多久，这里给个量级；等太久再换成另一句，免得以为已经死了 */}
                {anyGenerating ? (
                    <p className="px-0.5 text-xs leading-5 text-muted-foreground">{elapsed >= 45 ? t("studio.result.workingSlow") : t("studio.result.workingHint")}</p>
                ) : null}
            </div>

            {/* 和画布图片节点共用同一个弹窗：缩略图、分类、标签这些行为不必再写一遍 */}
            <PromptTemplateDialog
                open={Boolean(templateOf)}
                coverUrl={templateOf?.dataUrl || ""}
                value={{
                    title: templateOf ? `${templateOf.label} · ${templateOf.ratio}` : "",
                    prompt: templateOf?.prompt || "",
                    category: "",
                    tags: templateOf ? tagsOf(templateOf) : [],
                }}
                onSave={saveAsTemplate}
                onClose={() => setTemplateOf(null)}
            />
        </div>
    );
}
