import { App, Spin, Tooltip } from "antd";
import { ImagePlus, Loader2, ScanText, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EDIT_INPUT_MAX } from "@/constant/studio/edit";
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
    /** 正在反推的那张；有值就锁住其它反推，连点不会产生多次计费 */
    const [reversingId, setReversingId] = useState<string>();
    const reverseAbortRef = useRef<AbortController | null>(null);

    const inputs = useEcomStudioStore((state) => state.editInputs);
    const addEditInput = useEcomStudioStore((state) => state.addEditInput);
    const removeEditInput = useEcomStudioStore((state) => state.removeEditInput);
    const prompt = useEcomStudioStore((state) => state.prompt);
    const setPrompt = useEcomStudioStore((state) => state.setPrompt);
    const setPromptUndo = useEcomStudioStore((state) => state.setPromptUndo);

    const config = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const remaining = EDIT_INPUT_MAX - inputs.length;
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
             * 先写正文、再挂撤销点：setPrompt 会清掉旧的还原点（手输 / 优化的快照），
             * 反推自己必须在这之后重新挂上，撤销才有东西可退。
             */
            setPrompt(result);
            setPromptUndo({ kind: "reverse", prompt, imageId: image.id });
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

    async function acceptFiles(list: FileList | null) {
        const files = Array.from(list ?? []);
        if (!files.length) return;
        const images = files.filter((file) => file.type.startsWith("image/"));
        if (!images.length) {
            message.error(t("studio.product.notImage"));
            return;
        }
        // 一次拖进来超过剩余格数时只取前面几张，多出来的不静默吞掉
        const accepted = images.slice(0, remaining);
        if (images.length > accepted.length) message.info(t("studio.mode.editTooMany", { max: EDIT_INPUT_MAX }));
        setUploading(true);
        try {
            for (const file of accepted) {
                const uploaded = await uploadImage(file);
                addEditInput({ id: nanoid(), name: file.name, type: uploaded.mimeType, dataUrl: uploaded.url, storageKey: uploaded.storageKey });
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("studio.product.uploadFailed"));
        } finally {
            setUploading(false);
        }
    }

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
                    <div key={image.id} className="group relative aspect-square overflow-hidden rounded-lg border border-border bg-muted">
                        <img src={image.dataUrl} alt={image.name} className="size-full object-cover" loading="lazy" decoding="async" />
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
                            setDragging(true);
                        }}
                        onDragLeave={() => setDragging(false)}
                        onDrop={(event) => {
                            event.preventDefault();
                            setDragging(false);
                            void acceptFiles(event.dataTransfer.files);
                        }}
                        className={cn(
                            "flex items-center justify-center rounded-lg border border-dashed text-muted-foreground transition",
                            empty ? "col-span-4 h-[72px] flex-row gap-2" : "aspect-square flex-col gap-1",
                            dragging ? "border-primary bg-primary/5 text-primary" : "border-border hover:border-primary/40 hover:bg-muted/40 hover:text-foreground",
                        )}
                    >
                        {uploading ? <Spin size="small" /> : <ImagePlus className="size-4" />}
                        <span className="text-[11px] leading-3">{t("studio.mode.editAdd")}</span>
                    </button>
                ) : null}
            </div>

            {/* 空槽位是正常起点（纯文生图），不写解释；加了图才提示顺序含义 */}
            {inputs.length ? <p className="mt-1.5 text-xs leading-4 text-muted-foreground">{t("studio.mode.editInputsHint")}</p> : null}
        </div>
    );
}
