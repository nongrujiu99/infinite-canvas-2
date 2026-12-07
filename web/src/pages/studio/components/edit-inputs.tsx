import { App, Image, Spin, Tooltip } from "antd";
import { ImagePlus, Loader2, ScanText, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { useTranslation } from "react-i18next";

import { EDIT_INPUT_MAX } from "@/constant/studio/edit";
import { STUDIO_RESULT_DRAG_TYPE } from "@/constant/studio/drag";
import { STUDIO_PROMPT_MAX } from "@/constant/studio/prompt";
import { cn } from "@/lib/utils";
import { reverseStudioPrompt } from "@/services/api/studio-prompt";
import { uploadImage } from "@/services/image-storage";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";
import { resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";

/**
 * 自由生图的参考图槽位（0–4 张，可选）。
 *
 * 与产品图模式的上传框不是一套：那里只允许一件产品、还要顺带识别，
 * 这里可以是「主体 + 风格参考 + 场景参考」，顺序就是提交顺序，所以要编号、可单张移除。
 * 槽位固定 4 格，没放满时最后一格是添加入口，用户一眼能看出还能加几张；
 * 一张都没有时不是错误状态——那是纯文生图，所以计数位显示「可选」而不是「0/4」。
 */
export function EditInputs() {
    const { t } = useTranslation();
    const { message, modal } = App.useApp();
    const inputRef = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [dragging, setDragging] = useState(false);
    /** 点开看大图的那张；只用来放大看细节，不参与提交 */
    const [previewImage, setPreviewImage] = useState<ReferenceImage>();
    /**
     * 拖动排序中的起点与落点。
     * 和文件拖入的 `dragging` 分开：那个是外来文件，这个只在缩略图之间成立。
     */
    const [dragOrder, setDragOrder] = useState<{ from: number; over: number }>();
    /**
     * 结果图正悬在哪个槽位上（`"add"` 是末尾的添加格）。
     *
     * 只用来画落点高亮：结果图从右侧结果墙拖过来，不先亮一下用户不知道自己接没接住。
     * 与 `dragOrder` 分开，因为它们是两种拖动——一个是换位，一个是新增。
     */
    const [resultTarget, setResultTarget] = useState<number | "add">();
    /** 正在反推的那张；有值就锁住其它反推，连点不会产生多次计费 */
    const [reversingId, setReversingId] = useState<string>();
    const reverseAbortRef = useRef<AbortController | null>(null);

    const inputs = useEcomStudioStore((state) => state.editInputs);
    const addEditInput = useEcomStudioStore((state) => state.addEditInput);
    const addResultAsEditInput = useEcomStudioStore((state) => state.addResultAsEditInput);
    const moveEditInput = useEcomStudioStore((state) => state.moveEditInput);
    const removeEditInput = useEcomStudioStore((state) => state.removeEditInput);
    const prompt = useEcomStudioStore((state) => state.prompt);
    const setPrompt = useEcomStudioStore((state) => state.setPrompt);
    const setPromptUndo = useEcomStudioStore((state) => state.setPromptUndo);

    const config = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    // 一张都没有时整行进图：一格 + 三格空白看起来像缺了半页，横条也更明确地说「这里可以放」
    const empty = inputs.length === 0;

    useEffect(() => () => reverseAbortRef.current?.abort(), []);

    // 反推绑定在某一张图上：那张被删掉就把请求一起取消，别让结果写进已经换过的草稿
    useEffect(() => {
        if (!reversingId) return;
        if (inputs.some((image) => image.id === reversingId)) return;
        reverseAbortRef.current?.abort();
    }, [inputs, reversingId]);

    async function runReverse(image: ReferenceImage) {
        reverseAbortRef.current?.abort();
        const controller = new AbortController();
        reverseAbortRef.current = controller;
        setReversingId(image.id);
        try {
            const result = await reverseStudioPrompt(config, { image, signal: controller.signal });
            if (controller.signal.aborted) return;
            /*
             * 先读当前最新正文做撤销快照，再写正文、挂撤销点：
             * 反推等待期间用户可能手改过正文，读闭包旧值会丢掉用户刚写的内容。
             */
            const previousPrompt = useEcomStudioStore.getState().prompt;
            setPrompt(result);
            setPromptUndo({ kind: "reverse", prompt: previousPrompt, imageId: image.id });
            if (result.length >= STUDIO_PROMPT_MAX) message.info(t("studio.mode.reverseTruncated", { max: STUDIO_PROMPT_MAX }));
            message.success(t("studio.mode.reverseDone"), 6);
        } catch (error) {
            if (controller.signal.aborted) return;
            message.error(error instanceof Error && error.message ? `${t("studio.mode.reverseFailed")}：${error.message}` : t("studio.mode.reverseFailed"));
        } finally {
            if (reverseAbortRef.current === controller) reverseAbortRef.current = null;
            setReversingId(undefined);
        }
    }

    function requestReverse(image: ReferenceImage) {
        if (reversingId) return;
        // 反推走文本 / 视觉模型：图片渠道配好也可能没有可用的文本模型
        if (!isAiConfigReady(config, resolveModelForCapability(config, undefined, "text"))) {
            message.warning(t("studio.mode.reverseNoChannel"));
            openConfigDialog(true);
            return;
        }
        // 反推是整段覆盖而不是追加，已有内容先说清楚，虽然还能撤销
        if (!prompt.trim()) {
            void runReverse(image);
            return;
        }
        modal.confirm({
            title: t("studio.mode.reverseReplaceTitle"),
            content: t("studio.mode.reverseReplaceContent"),
            okText: t("studio.mode.reverseReplaceOk"),
            cancelText: t("common.cancel"),
            onOk: () => runReverse(image),
        });
    }

    /**
     * 文件入口只有这一条：点选、拖拽、粘贴都走它。
     * 超过剩余格数时只取前几张，多出来的明确提示，不静默吞掉。
     * `source` 只影响提示语——粘贴没有任何点击动作，需要一句「图确实进来了」的确认。
     */
    const acceptFiles = useCallback(
        async (list: FileList | File[] | null, source: "pick" | "paste" = "pick") => {
            const images = Array.from(list ?? []).filter((file) => file.type.startsWith("image/"));
            if (!images.length) {
                message.error(t("studio.product.notImage"));
                return;
            }
            const currentRemaining = Math.max(0, EDIT_INPUT_MAX - useEcomStudioStore.getState().editInputs.length);
            const accepted = images.slice(0, currentRemaining);
            if (images.length > accepted.length) message.info(t("studio.mode.editTooMany", { max: EDIT_INPUT_MAX }));
            if (!accepted.length) return;
            setUploading(true);
            try {
                let addedCount = 0;
                for (const file of accepted) {
                    if (useEcomStudioStore.getState().editInputs.length >= EDIT_INPUT_MAX) break;
                    const uploaded = await uploadImage(file);
                    if (useEcomStudioStore.getState().editInputs.length >= EDIT_INPUT_MAX) break;
                    addEditInput({ id: nanoid(), name: file.name || "clipboard-image.png", type: uploaded.mimeType, dataUrl: uploaded.url, storageKey: uploaded.storageKey });
                    addedCount += 1;
                }
                if (source === "paste" && addedCount > 0) message.success(t("studio.mode.pasteAdded", { count: addedCount }));
            } catch (error) {
                message.error(error instanceof Error ? error.message : t("studio.product.uploadFailed"));
            } finally {
                setUploading(false);
            }
        },
        [addEditInput, message, t],
    );

    /** 判断这次拖动是不是结果墙来的。`types` 在 dragover 阶段就能读，`getData` 要到 drop。 */
    const isResultDrag = (event: ReactDragEvent) => event.dataTransfer.types.includes(STUDIO_RESULT_DRAG_TYPE);

    /**
     * 结果图收进参考图。拖动和结果卡上的按钮走同一条路，
     * 提示按 store 返回的状态给：重复、已满都各说各的，不静默忽略。
     */
    const addResult = useCallback(
        (resultId: string) => {
            const status = addResultAsEditInput(resultId);
            if (status === "added") message.success(t("studio.mode.referenceAdded"));
            else if (status === "duplicate") message.info(t("studio.mode.referenceExists"));
            else if (status === "full") message.warning(t("studio.mode.editFull", { max: EDIT_INPUT_MAX }));
            else if (status === "expired") message.error(t("studio.result.imageMissing"));
            // missing：那张结果刚好被删掉，没有可提示的对象
        },
        [addResultAsEditInput, message, t],
    );

    /*
     * 粘贴挂在 document 上，而不是绑在槽位上：截完图最顺手的动作就是直接按粘贴，
     * 不该逼用户先找到那个空格子点一下。只在剪贴板真的含图片时接管，
     * 纯文本粘贴照旧走浏览器默认（否则提示词框里粘文字会失效）。
     */
    useEffect(() => {
        const onPaste = (event: ClipboardEvent) => {
            const images = Array.from(event.clipboardData?.items ?? [])
                .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
                .map((item) => item.getAsFile())
                .filter((file): file is File => Boolean(file));
            if (!images.length) return;
            event.preventDefault();
            void acceptFiles(images, "paste");
        };
        document.addEventListener("paste", onPaste);
        return () => document.removeEventListener("paste", onPaste);
    }, [acceptFiles]);

    return (
        <div>
            <input
                ref={inputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(event) => {
                    void acceptFiles(event.target.files);
                    event.target.value = "";
                }}
            />

            {/*
             * 大图用受控的 antd 预览：图片本身藏起来、只借用它的浮层。
             * 不直接拿 Image 当缩略图，是因为它自带的 hover 蒙层会盖住上面的反推与删除按钮。
             */}
            {previewImage ? (
                <Image
                    src={previewImage.dataUrl}
                    alt={t("studio.mode.editInputs")}
                    style={{ display: "none" }}
                    preview={{
                        open: true,
                        src: previewImage.dataUrl,
                        onOpenChange: (open) => {
                            if (!open) setPreviewImage(undefined);
                        },
                    }}
                />
            ) : null}

            <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-xs font-medium tracking-wide text-muted-foreground">{t("studio.mode.editInputs")}</span>
                {/* 0 张时写「可选」：空槽位是正常起点，不是待办事项 */}
                {inputs.length ? (
                    <span className={cn("shrink-0 text-xs tabular-nums", inputs.length >= EDIT_INPUT_MAX ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground/60")}>
                        {inputs.length}/{EDIT_INPUT_MAX}
                    </span>
                ) : (
                    <span className="shrink-0 text-xs text-muted-foreground/60">{t("studio.mode.editOptional")}</span>
                )}
            </div>

            <div className="grid grid-cols-4 gap-2">
                {inputs.map((image, index) => (
                    <div
                        key={image.id}
                        draggable
                        onDragStart={(event) => {
                            setDragOrder({ from: index, over: index });
                            event.dataTransfer.effectAllowed = "move";
                            // Firefox 不 setData 就不会真的开始拖动
                            event.dataTransfer.setData("text/plain", String(index));
                        }}
                        onDragOver={(event) => {
                            // 结果墙拖来的图：接住并追加，不接管排序
                            if (isResultDrag(event)) {
                                event.preventDefault();
                                event.dataTransfer.dropEffect = "copy";
                                setResultTarget(index);
                                return;
                            }
                            // 只有内部发起的拖动才接管：外部文件拖到缩略图上时不拦，避免抢掉上传
                            if (!dragOrder) return;
                            event.preventDefault();
                            event.dataTransfer.dropEffect = "move";
                            setDragOrder((prev) => (prev && prev.over !== index ? { ...prev, over: index } : prev));
                        }}
                        onDragLeave={() => setResultTarget((prev) => (prev === index ? undefined : prev))}
                        onDrop={(event) => {
                            if (isResultDrag(event)) {
                                event.preventDefault();
                                setResultTarget(undefined);
                                addResult(event.dataTransfer.getData(STUDIO_RESULT_DRAG_TYPE));
                                return;
                            }
                            if (!dragOrder) return;
                            event.preventDefault();
                            moveEditInput(dragOrder.from, index);
                            setDragOrder(undefined);
                        }}
                        onDragEnd={() => setDragOrder(undefined)}
                        className={cn(
                            "group relative aspect-square overflow-hidden rounded-lg border border-border bg-muted",
                            // 拖动中把原位置淡下去，落点用主题色描边，用户能看出「会插到这里」
                            dragOrder?.from === index ? "opacity-40" : undefined,
                            dragOrder && dragOrder.over === index && dragOrder.from !== index ? "ring-2 ring-primary ring-offset-1 ring-offset-background" : undefined,
                            resultTarget === index ? "ring-2 ring-primary ring-offset-1 ring-offset-background" : undefined,
                        )}
                    >
                        {/* 光标表达「可拖」优先：放下时仍能点开大图，但按住拖更常用；
                            真正拖动时的光标由浏览器按 dropEffect 接管，这里只管按下前后 */}
                        <button
                            type="button"
                            onClick={() => setPreviewImage(image)}
                            aria-label={t("studio.mode.viewImage")}
                            title={t("studio.mode.viewImage")}
                            className="block size-full cursor-grab active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset focus-visible:outline-none"
                        >
                            <img src={image.dataUrl} alt={image.name} className="size-full object-cover" loading="lazy" decoding="async" draggable={false} />
                        </button>
                        {/* 编号就是提交顺序，第一张是主体 */}
                        <span className="absolute top-1 left-1 rounded bg-background/85 px-1 text-[10px] leading-4 tabular-nums text-muted-foreground">{index + 1}</span>
                        {/*
                         * 反推按这张图走，结果写进下面的提示词框，所以入口贴在图上而不是另起一块。
                         * 常驻显示（悬停才出现等于没有）：这是不写提示词的用户最需要的一条路。
                         */}
                        <Tooltip title={reversingId === image.id ? t("studio.mode.reversing") : t("studio.mode.reverseHint")}>
                            <button
                                type="button"
                                onClick={() => requestReverse(image)}
                                disabled={Boolean(reversingId)}
                                aria-label={t("studio.mode.reverse")}
                                className="absolute top-1 right-7 grid size-5 place-items-center rounded bg-background/85 text-muted-foreground transition hover:text-primary focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none disabled:cursor-wait"
                            >
                                {reversingId === image.id ? <Loader2 className="size-3 animate-spin" /> : <ScanText className="size-3" />}
                            </button>
                        </Tooltip>
                        <Tooltip title={t("studio.mode.editRemove")}>
                            <button
                                type="button"
                                aria-label={t("studio.mode.editRemove")}
                                onClick={() => removeEditInput(image.id)}
                                className="absolute top-1 right-1 grid size-5 place-items-center rounded bg-background/85 text-muted-foreground transition hover:text-destructive focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none"
                            >
                                <X className="size-3" />
                            </button>
                        </Tooltip>
                    </div>
                ))}

                {inputs.length < EDIT_INPUT_MAX ? (
                    <button
                        type="button"
                        onClick={() => inputRef.current?.click()}
                        onDragOver={(event) => {
                            event.preventDefault();
                            if (isResultDrag(event)) {
                                event.dataTransfer.dropEffect = "copy";
                                setResultTarget("add");
                                return;
                            }
                            setDragging(true);
                        }}
                        onDragLeave={() => {
                            setDragging(false);
                            setResultTarget((prev) => (prev === "add" ? undefined : prev));
                        }}
                        onDrop={(event) => {
                            event.preventDefault();
                            setDragging(false);
                            setResultTarget(undefined);
                            if (isResultDrag(event)) {
                                addResult(event.dataTransfer.getData(STUDIO_RESULT_DRAG_TYPE));
                                return;
                            }
                            void acceptFiles(event.dataTransfer.files);
                        }}
                        className={cn(
                            "flex items-center justify-center rounded-lg border border-dashed text-muted-foreground transition",
                            empty ? "col-span-4 h-[72px] flex-row gap-2" : "aspect-square flex-col gap-1",
                            resultTarget === "add" ? "border-primary bg-primary/5 text-primary" : dragging ? "border-primary bg-primary/5 text-primary" : "border-border hover:border-primary/40 hover:bg-muted/40 hover:text-foreground",
                        )}
                    >
                        {uploading ? <Spin size="small" /> : <ImagePlus className="size-4" />}
                        <span className="text-[11px] leading-3">{empty ? t("studio.mode.editAddOrPaste") : t("studio.mode.editAdd")}</span>
                    </button>
                ) : null}
            </div>

            {/* 空槽位是正常起点（纯文生图），不写解释；加了图才提示顺序含义 */}
            {inputs.length ? (
                <p className="mt-1.5 text-xs leading-4 text-muted-foreground">
                    {t("studio.mode.editInputsHint")}
                    {inputs.length > 1 ? ` · ${t("studio.mode.editReorderHint")}` : null}
                </p>
            ) : null}
        </div>
    );
}
