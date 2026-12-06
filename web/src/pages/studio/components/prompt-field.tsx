import { App } from "antd";
import { BookMarked, Loader2, Sparkles, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PromptLibraryModal } from "@/components/canvas/prompt-library-modal";
import { STUDIO_PROMPT_MAX } from "@/constant/studio/prompt";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { cn } from "@/lib/utils";
import { optimizeStudioPrompt } from "@/services/api/studio-prompt";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";
import { isModelChannelConfigured, resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { PromptMentionTextarea, type PromptMentionCandidate } from "./prompt-mention-textarea";

/**
 * 自由生图的提示词输入框。
 *
 * 高度按 9 行正文给（14px / 24px 行高，约 206px）：提示词是这个入口唯一的内容来源，
 * 写成两行的小框等于逼用户在小窗里滚一段长文本；改用大框后，
 * 常见的一整段（主体 + 场景 + 光线 + 风格）能一眼看完，也方便对照着改。
 *
 * 文案按「有没有参考图」切换：没有图时是「描述你想要的画面」，有图时是「只写要怎么改」。
 * 同一段草稿两种用法都成立，所以不再拆成两个组件、两个入口。
 *
 * 有参考图时可以敲 `@` 引用：候选就是上面那排槽位，插入的「图片N」与提交顺序同源
 * （两者都取自 `imageReferenceLabel`），所以「把图片2 换成红色」不会指错张。
 *
 * 「提示词库」按钮与画布生成配置面板共用同一个弹窗（`PromptLibraryModal`）：
 * 库里的模板点一下就追加到当前内容后面，不新建节点、不需要连线。
 * 这里复用的是同一份本地数据与同一套文案，所以两边看到的列表、封面、搜索都一致。
 *
 * 与产品图模式的「补充描述」分开：那段文字进的是 [Operator notes]，作用域只到场景层；
 * 这里的文字就是完整的提示词，不经过视觉配方，也不追加任何 [Product lock]。
 */
export function PromptField() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const prompt = useEcomStudioStore((state) => state.prompt);
    const setPrompt = useEcomStudioStore((state) => state.setPrompt);
    // 有参考图时模型是在改图，提示词该写「改什么」而不是「画什么」
    const editInputs = useEcomStudioStore((state) => state.editInputs);
    const withInputs = editInputs.length > 0;

    const config = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const [optimizing, setOptimizing] = useState(false);
    /** 优化前的原文：按钮只在优化过之后出现，点一下还原，不覆盖就不给撤销 */
    const [optimizeUndo, setOptimizeUndo] = useState<string>();
    const abortRef = useRef<AbortController | null>(null);
    const [libraryOpen, setLibraryOpen] = useState(false);
    useEffect(() => () => abortRef.current?.abort(), []);

    const labels = editInputs.map((_, index) => imageReferenceLabel(index));
    const candidates: PromptMentionCandidate[] = editInputs.map((image, index) => ({
        label: imageReferenceLabel(index),
        title: image.name || t("studio.mode.editInputs"),
        previewUrl: image.dataUrl,
    }));

    const handleOptimize = useCallback(async () => {
        const source = prompt.trim();
        if (!source) {
            message.info(t("studio.mode.optimizeEmpty"));
            return;
        }
        if (optimizing) return;
        const textModel = resolveModelForCapability(config, undefined, "text");
        // 找不到可用的文本渠道时直接说清楚：图片渠道配好也可能没有文本模型
        if (!isAiConfigReady(config, textModel)) {
            message.warning(t("studio.mode.optimizeNoChannel"));
            openConfigDialog(true);
            return;
        }
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setOptimizing(true);
        try {
            const optimized = await optimizeStudioPrompt(config, { prompt: source, references: editInputs, signal: controller.signal });
            if (controller.signal.aborted) return;
            setOptimizeUndo(source);
            setPrompt(optimized);
            message.success(t("studio.mode.optimizeDone"), 6);
        } catch (error) {
            if (controller.signal.aborted) return;
            message.error(error instanceof Error && error.message ? `${t("studio.mode.optimizeFailed")}：${error.message}` : t("studio.mode.optimizeFailed"));
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            setOptimizing(false);
        }
    }, [config, editInputs, isAiConfigReady, message, openConfigDialog, optimizing, prompt, setPrompt, t]);

    const undoOptimize = () => {
        if (optimizeUndo === undefined) return;
        setPrompt(optimizeUndo);
        setOptimizeUndo(undefined);
    };

    /**
     * 从提示词库取一条：接在现有内容后面（空则直接填入），与画布的插入规则一致。
     * 库里存的是完整提示词，插进来通常就是要整段替换，但用户也可能想「在已有描述后追加一段风格」，
     * 所以不覆盖原内容；要替换的话自己全选删掉即可。
     */
    const pickLibraryPrompt = useCallback(
        (text: string) => {
            setLibraryOpen(false);
            const merged = prompt.trim() ? `${prompt.trim()}\n${text}` : text;
            // 输入框有硬上限，插进来超了会被静默截掉尾巴，不如当场截断并说明
            if (merged.length > STUDIO_PROMPT_MAX) {
                setPrompt(merged.slice(0, STUDIO_PROMPT_MAX));
                message.info(t("studio.mode.libraryTruncated", { max: STUDIO_PROMPT_MAX }));
            } else {
                setPrompt(merged);
            }
            // 正文已被改写，旧的「撤销优化」还原点对不上新内容，收起避免一键退回旧文案
            setOptimizeUndo(undefined);
        },
        [message, prompt, setPrompt, t],
    );

    const textModel = resolveModelForCapability(config, undefined, "text");
    const optimizeReady = isModelChannelConfigured(config, textModel);

    return (
        <div>
            <PromptMentionTextarea
                value={prompt}
                onChange={setPrompt}
                placeholder={t(withInputs ? "studio.mode.editPromptPlaceholder" : "studio.mode.promptPlaceholder")}
                maxLength={STUDIO_PROMPT_MAX}
                labels={labels}
                candidates={candidates}
            />
            <div className="mt-1.5">
                <p className="text-xs leading-4 text-muted-foreground">
                    {t(withInputs ? "studio.mode.editPromptHint" : "studio.mode.promptHint")}
                    {/* 有图才提 @：没有候选时敲 @ 什么都不会发生，提前说不存在的能力比不说更糟 */}
                    {withInputs ? <span className="whitespace-nowrap text-muted-foreground/70"> · {t("studio.mode.mentionTip")}</span> : null}
                </p>
                {/* 按钮另起一行：提示本身就占两行，和按钮挤一行会把控制区压成三行小字 */}
                <div className="mt-1 flex items-center justify-between gap-2">
                    {/* 与画布同一个入口、同一套弹窗：模板只存在本地，取用不新建节点也不需要连线 */}
                    <button
                        type="button"
                        onClick={() => setLibraryOpen(true)}
                        title={t("canvas.promptLibrary.title")}
                        className="inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground transition hover:bg-primary/10 hover:text-primary"
                    >
                        <BookMarked className="size-3" />
                        {t("canvas.promptLibrary.title")}
                    </button>
                    <div className="flex min-w-0 items-center justify-end gap-2">
                        {optimizeUndo !== undefined ? (
                            <button type="button" onClick={undoOptimize} className="inline-flex h-5 items-center gap-1 rounded-sm px-1 text-xs text-primary transition hover:bg-primary/10">
                                <Undo2 className="size-3" />
                                {t("studio.mode.optimizeUndo")}
                            </button>
                        ) : null}
                        <button
                            type="button"
                            onClick={() => void handleOptimize()}
                            disabled={optimizing}
                            title={optimizeReady ? t("studio.mode.optimizeHint") : t("studio.mode.optimizeNoChannel")}
                            className={cn(
                                "inline-flex h-5 items-center gap-1 rounded-sm px-1 text-xs transition",
                                "text-muted-foreground hover:bg-primary/10 hover:text-primary disabled:cursor-wait disabled:opacity-60",
                            )}
                        >
                            {optimizing ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
                            {optimizing ? t("studio.mode.optimizing") : t("studio.mode.optimize")}
                        </button>
                        {/* 字数自己画：antd 的 showCount 会绝对定位到边框外面，压住下面这行提示 */}
                        <span className={cn("text-xs leading-4 tabular-nums", prompt.length > STUDIO_PROMPT_MAX * 0.9 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground/60")}>
                            {prompt.length}/{STUDIO_PROMPT_MAX}
                        </span>
                    </div>
                </div>
            </div>
            <PromptLibraryModal open={libraryOpen} onPick={pickLibraryPrompt} onClose={() => setLibraryOpen(false)} />
        </div>
    );
}
