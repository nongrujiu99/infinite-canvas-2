import { App, Image, Tooltip } from "antd";
import { BookmarkPlus, Download, FolderPlus, ImagePlus, Maximize2, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useResolvedImageSrc } from "@/components/agent/use-resolved-image-src";
import { persistResultCover } from "@/lib/agent/persist-result-cover";
import { imageExpiredFallback } from "@/lib/image-utils";
import { inferMediaRatio } from "@/lib/media-size";
import { cn } from "@/lib/utils";
import { resolveImageUrl } from "@/services/image-storage";
import { useAssetStore } from "@/stores/use-asset-store";
import type { AgentResult } from "@/types/agent";

// 与图像工作台结果卡保持一致：五颗按钮适配 3 列卡片宽度，间距 2px
const ACTION = "flex size-6 items-center justify-center rounded-lg bg-background/85 text-foreground/80 backdrop-blur-sm transition hover:bg-background hover:text-foreground";

/** 下载走 JS 触发，与图像工作台保持一致：统一用 button，避免 <a> 继承链接色导致图标风格不一。 */
function downloadResult(src: string, prompt: string) {
    const link = document.createElement("a");
    link.href = src;
    link.download = `${prompt.slice(0, 20) || "agent-result"}.png`;
    if (/^https?:\/\//i.test(src)) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
    }
    link.click();
}

/** 图片按真实宽高比撑开容器，缺失尺寸时兜正方形，避免竖图被裁掉。 */
function aspectOf(result: AgentResult) {
    return result.width > 0 && result.height > 0 ? result.width / result.height : 1;
}

/** 根据真实宽高推导标准比例标签（如 3:4、1:1），尺寸缺失时返回空串。 */
function ratioLabelOf(result: AgentResult) {
    if (result.width <= 0 || result.height <= 0) return "";
    const ratio = inferMediaRatio(`${result.width}x${result.height}`, "");
    return ratio && ratio !== "auto" ? ratio : "";
}

/**
 * 结果面板里的单张结果卡。
 *
 * 生成结果的 dataUrl 是 blob: URL，刷新后失效；这里用 storageKey 还原成
 * 可长期访问的 URL，缩略图和下载都走还原后的地址。
 */
export function AgentResultCard({ result, onUseAsReference, onSaveTemplate, onRemove, generating, fresh }: {
    result: AgentResult;
    onUseAsReference?: (result: AgentResult, previewUrl: string) => void;
    onSaveTemplate: (result: AgentResult, previewUrl: string) => void;
    onRemove: (result: AgentResult) => void;
    generating?: boolean;
    fresh?: boolean;
}) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const addAsset = useAssetStore((state) => state.addAsset);
    const [saving, setSaving] = useState(false);
    const { src, handleError } = useResolvedImageSrc(result.dataUrl, result.storageKey);
    const ratio = ratioLabelOf(result);
    const label = result.prompt?.replace(/\s+/g, " ").trim() || t("agent.resultTitle");

    const handleDownload = async () => {
        const resolved = result.storageKey ? await resolveImageUrl(result.storageKey, "") : src;
        if (!resolved) {
            message.error(t("agent.imageExpired"));
            return;
        }
        downloadResult(resolved, label);
    };

    const saveToAssets = async () => {
        if (saving) return;
        setSaving(true);
        try {
            const cover = await persistResultCover(result);
            if (!cover) {
                message.error(t("agent.coverSaveFailed"));
                return;
            }
            addAsset({
                kind: "image",
                title: `${result.prompt.slice(0, 20) || "对话生成"} · ${result.width}×${result.height}`,
                coverUrl: cover.coverUrl,
                tags: ["对话工作台", "AI 生成"],
                source: "agent",
                data: {
                    dataUrl: cover.coverUrl,
                    storageKey: cover.coverStorageKey,
                    width: result.width,
                    height: result.height,
                    bytes: result.bytes,
                    mimeType: result.mimeType,
                },
                metadata: { prompt: result.prompt, conversationId: result.conversationId },
            });
            message.success(t("agent.savedToAssets"));
        } finally {
            setSaving(false);
        }
    };

    return (
        <figure className={cn("group overflow-hidden rounded-xl border border-border transition", fresh && "result-card-in")}>
            {/* 容器按真实比例撑开，图就不必裁；antd 根节点也要给足 100% */}
            <div className="relative bg-muted" style={{ aspectRatio: aspectOf(result) }}>
                <Image
                    src={src}
                    alt={result.prompt}
                    fallback={imageExpiredFallback(t("agent.imageExpired"))}
                    onError={handleError}
                    className="size-full object-cover"
                    style={{ width: "100%", height: "100%", ...(generating ? { opacity: 0.5 } : null) }}
                    preview={{ cover: <Maximize2 className="size-4" /> }}
                />
                {/* 与图像工作台一致：静止状态只留图，hover 或键盘聚焦才露出统一风格的 5 枚操作图标 */}
                <div className="absolute inset-x-0 bottom-0 flex justify-end gap-0.5 p-1 opacity-100 transition md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                    {onUseAsReference ? (
                        <Tooltip title={t("agent.useAsReference")}>
                            <button type="button" aria-label={t("agent.useAsReference")} className={ACTION} onClick={() => onUseAsReference(result, src)}>
                                <ImagePlus className="size-3.5" />
                            </button>
                        </Tooltip>
                    ) : null}
                    <Tooltip title={t("agent.saveToPrompt")}>
                        <button type="button" aria-label={t("agent.saveToPrompt")} className={ACTION} disabled={saving} onClick={() => onSaveTemplate(result, src)}>
                            <BookmarkPlus className="size-3.5" />
                        </button>
                    </Tooltip>
                    <Tooltip title={t("agent.saveToAssets")}>
                        <button type="button" aria-label={t("agent.saveToAssets")} className={ACTION} disabled={saving} onClick={saveToAssets}>
                            <FolderPlus className="size-3.5" />
                        </button>
                    </Tooltip>
                    <Tooltip title={t("common.download")}>
                        <button type="button" aria-label={t("common.download")} className={ACTION} onClick={() => void handleDownload()}>
                            <Download className="size-3.5" />
                        </button>
                    </Tooltip>
                    <Tooltip title={t("agent.removeResult")}>
                        <button type="button" aria-label={t("agent.removeResult")} className={cn(ACTION, "hover:text-destructive")} onClick={() => onRemove(result)}>
                            <Trash2 className="size-3.5" />
                        </button>
                    </Tooltip>
                </div>
            </div>
            <figcaption className="flex flex-nowrap items-center gap-1 px-2 py-1 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" title={label}>
                    {label}
                </span>
                {ratio || (result.width > 0 && result.height > 0) ? (
                    <>
                        <span className="shrink-0 opacity-40">·</span>
                        <span className="shrink-0 tabular-nums whitespace-nowrap">
                            {ratio}
                            {result.width > 0 && result.height > 0 ? (
                                <span className="opacity-70">
                                    {ratio ? <span className="mx-1 opacity-60">·</span> : null}
                                    {result.width}×{result.height}
                                </span>
                            ) : null}
                        </span>
                    </>
                ) : null}
            </figcaption>
        </figure>
    );
}
