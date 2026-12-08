import { App, Button } from "antd";
import { Images, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AgentResultCard } from "@/components/agent/agent-result-card";
import { PromptTemplateDialog, type PromptTemplateDraft } from "@/components/prompts/prompt-template-dialog";
import { useConfirmDelete } from "@/hooks/use-confirm-delete";
import { persistResultCover } from "@/lib/agent/persist-result-cover";
import { useAgentStore } from "@/stores/agent/use-agent-store";
import { usePromptLibraryStore } from "@/stores/use-prompt-library-store";
import type { AgentResult } from "@/types/agent";

/** 桌面端统一 3 列；容器极窄时按单列最小宽度（能放全 5 枚 24px 按钮）自动降级，避免按钮被裁切。 */
const MAX_RESULT_COLUMNS = 3;
const COLUMN_MIN = 140;
const COLUMN_GAP = 8;
/** 标签行的相对高度（约 26px 除以 170px 列宽），估算列高用。 */
const LABEL_RATIO = 0.16;

function flatPromptTitle(prompt: string, fallback: string) {
    return prompt.replace(/\s+/g, " ").trim().slice(0, 20) || fallback;
}

function useResultColumns() {
    const [node, setNode] = useState<HTMLDivElement | null>(null);
    const [columns, setColumns] = useState(MAX_RESULT_COLUMNS);

    useEffect(() => {
        if (!node) return;
        const update = () => {
            const width = node.clientWidth;
            if (!width) return;
            setColumns(Math.min(MAX_RESULT_COLUMNS, Math.max(1, Math.floor((width + COLUMN_GAP) / (COLUMN_MIN + COLUMN_GAP)))));
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(node);
        return () => observer.disconnect();
    }, [node]);

    return { ref: setNode, columns };
}

function aspectOf(item: { width: number; height: number }) {
    return item.width > 0 && item.height > 0 ? item.width / item.height : 1;
}

/** 每张图放进当前最矮的一列，短图下面不留白条。 */
function distribute<T extends { aspect: number }>(cells: T[], count: number) {
    const buckets: T[][] = Array.from({ length: count }, () => []);
    const heights = new Array(count).fill(0);

    for (const cell of cells) {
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
        heights[target] += 1 / cell.aspect + LABEL_RATIO;
    }
    return buckets;
}

/** 生成中走字计时：数字在动，用户就不会以为卡死了。 */
function useElapsedSeconds(active: boolean) {
    const [seconds, setSeconds] = useState(0);

    useEffect(() => {
        if (!active) {
            setSeconds(0);
            return;
        }
        const startedAt = Date.now();
        setSeconds(0);
        const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [active]);

    return seconds;
}

/** 生成中的占位卡：同一格从骨架换成照片，不重排面板。 */
function PendingCard() {
    const { t } = useTranslation();

    return (
        <figure className="overflow-hidden rounded-xl border border-border">
            <div className="relative aspect-square overflow-hidden border-b border-border/60">
                <div className="result-pending-sweep absolute inset-y-0 -left-1/2 w-1/2 bg-gradient-to-r from-transparent via-foreground/8 to-transparent" />
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
                    <Sparkles className="size-4 animate-pulse text-muted-foreground/70" strokeWidth={1.5} />
                    <span className="text-xs text-muted-foreground/80">{t("agent.resultWorkingCell")}</span>
                </div>
            </div>
            <figcaption className="px-2 py-1 text-xs text-muted-foreground/70">{t("agent.resultWorking")}</figcaption>
        </figure>
    );
}

export function AgentResultPanel({ conversationId, generating, onUseAsReference }: {
    conversationId?: string;
    generating?: boolean;
    onUseAsReference?: (result: AgentResult, previewUrl: string) => void;
}) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const confirmDelete = useConfirmDelete();
    const addPrompt = usePromptLibraryStore((state) => state.addPrompt);
    const removeResult = useAgentStore((state) => state.removeResult);
    const clearResults = useAgentStore((state) => state.clearResults);
    const [templateOf, setTemplateOf] = useState<{ result: AgentResult; previewUrl: string }>();
    const [savingTemplate, setSavingTemplate] = useState(false);
    const results = useAgentStore((state) => state.results);
    // 严格按当前会话隔离，无会话或新建空会话时不回退显示其他会话/历史结果
    const visible = useMemo(
        () => (conversationId ? results.filter((r) => r.conversationId === conversationId) : []),
        [conversationId, results],
    );
    const elapsed = useElapsedSeconds(Boolean(generating));
    const { ref: gridRef, columns } = useResultColumns();
    // Agent 一次请求出几张无法预知，只摆一个骨架占位
    const pending = generating ? 1 : 0;

    // 切换/新建会话时关闭上一会话的模板弹窗并重置已见列表，防止跨会话串台
    const seenIds = useRef<string[]>([]);
    const prevConversationRef = useRef<string | undefined>(conversationId);
    if (prevConversationRef.current !== conversationId) {
        prevConversationRef.current = conversationId;
        seenIds.current = visible.map((item) => item.id);
    }
    useEffect(() => {
        setTemplateOf(undefined);
    }, [conversationId]);
    const freshIds = useMemo(() => {
        const seen = new Set(seenIds.current);
        return new Set(visible.filter((item) => !seen.has(item.id)).map((item) => item.id));
    }, [visible]);
    useEffect(() => {
        seenIds.current = visible.map((item) => item.id);
    }, [visible]);

    // 右栏统一 3 列，按各图真实比例贪心分列。
    // 骨架卡排在末尾：生成中它占住「下一张图的位置」，出图后新图正好落进这一格，
    // 骨架再挪到新的末尾——预览与成图同格，且已有图的位置不因出图而跳动。
    const buckets = useMemo(() => {
        const cells = [
            ...visible.map((item) => ({ key: item.id, kind: "result" as const, item, aspect: aspectOf(item) })),
            ...Array.from({ length: pending }, (_, index) => ({ key: `pending-${index}`, kind: "pending" as const, aspect: 1 })),
        ];
        return distribute(cells, columns);
    }, [columns, pending, visible]);

    const confirmRemove = (item: AgentResult) => {
        const name = flatPromptTitle(item.prompt, t("agent.resultTitle"));
        confirmDelete({
            title: t("agent.removeResultConfirm"),
            content: t("agent.removeResultConfirmHint", { name }),
            okText: t("agent.removeResult"),
            onOk: () => removeResult(item.id),
        });
    };

    const confirmClear = () => {
        confirmDelete({
            title: t("agent.clearResultsConfirm"),
            content: t("agent.clearResultsConfirmHint", { count: visible.length }),
            okText: t("agent.clearResults"),
            onOk: () => clearResults(conversationId),
        });
    };

    // 封面必须落库成可还原的本地图，否则刷新后提示词库里的缩略图就是破图
    const saveAsTemplate = async ({ title, prompt, category, tags }: PromptTemplateDraft) => {
        const source = templateOf;
        if (!source || savingTemplate) return;
        setSavingTemplate(true);
        try {
            const cover = await persistResultCover(source.result);
            if (!cover) {
                message.error(t("agent.coverSaveFailed"));
                return;
            }
            addPrompt({
                title,
                prompt,
                category,
                tags,
                coverUrl: cover.coverUrl,
                coverStorageKey: cover.coverStorageKey,
            });
            setTemplateOf(undefined);
            message.success(t("agent.savedToPrompt"));
        } finally {
            setSavingTemplate(false);
        }
    };

    if (!visible.length && !pending) {
        return (
            <div className="flex min-h-[15rem] flex-1 items-center justify-center">
                <div className="flex max-w-[22rem] flex-col items-center gap-1.5 px-6 text-center">
                    <Images className="mb-1 size-5 text-muted-foreground/40" strokeWidth={1.5} />
                    <p className="text-sm font-medium text-foreground">{t("agent.resultEmptyTitle")}</p>
                    <p className="text-xs leading-5 text-muted-foreground">{t("agent.resultEmptyHint")}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {/* 与图像工作台结果墙一致的顶部栏：左侧计数/生成中，右侧清空/计时 */}
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
                {generating ? (
                    <>
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                            <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                            {t("agent.resultWorking")}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                            {t("agent.resultWorkingMeta", { seconds: elapsed })}
                        </span>
                    </>
                ) : (
                    <>
                        <span className="text-xs tabular-nums text-muted-foreground">{t("agent.resultCount", { count: visible.length })}</span>
                        <Button size="small" type="text" className="!h-6 !px-1.5 text-xs" onClick={confirmClear}>
                            {t("agent.clearResults")}
                        </Button>
                    </>
                )}
            </header>
            <div className="hover-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
                <div ref={gridRef} className="flex items-start gap-2">
                    {buckets.map((column, columnIndex) => (
                        <div key={columnIndex} className="flex min-w-0 flex-1 flex-col gap-2">
                            {column.map((cell) =>
                                cell.kind === "pending" ? (
                                    <PendingCard key={cell.key} />
                                ) : (
                                    <AgentResultCard
                                        key={cell.key}
                                        result={cell.item}
                                        onUseAsReference={onUseAsReference}
                                        onSaveTemplate={(result, previewUrl) => setTemplateOf({ result, previewUrl })}
                                        onRemove={confirmRemove}
                                        generating={generating}
                                        fresh={freshIds.has(cell.item.id)}
                                    />
                                ),
                            )}
                        </div>
                    ))}
                </div>
                {generating ? (
                    <p className="px-0.5 text-xs leading-5 text-muted-foreground">{t("agent.resultWorkingHint")}</p>
                ) : null}
            </div>

            <PromptTemplateDialog
                open={Boolean(templateOf)}
                coverUrl={templateOf?.previewUrl || ""}
                value={{
                    title: templateOf ? `${flatPromptTitle(templateOf.result.prompt, "对话生成")} · ${templateOf.result.width}×${templateOf.result.height}` : "",
                    prompt: templateOf?.result.prompt || "",
                    category: "",
                    tags: ["对话工作台"],
                }}
                onSave={saveAsTemplate}
                onClose={() => setTemplateOf(undefined)}
            />
        </div>
    );
}
