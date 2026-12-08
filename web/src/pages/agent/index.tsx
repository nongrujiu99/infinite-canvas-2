import { App, Button, Dropdown, Image, Input, Popconfirm, Tooltip } from "antd";
import { Brain, Check, ChevronDown, ChevronRight, Image as ImageIcon, ImagePlus, Loader2, MessageSquare, Pencil, Plus, Send, Sparkles, Square, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useTranslation } from "react-i18next";

import { AgentQuestionNav } from "@/components/agent/agent-question-nav";
import { AgentResultPanel } from "@/components/agent/agent-result-panel";
import { StoredImage } from "@/components/agent/stored-image";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { polishAgentText, runAgentTurn, type AgentLogEntry } from "@/services/api/agent";
import { useAgentStore } from "@/stores/agent/use-agent-store";
import { isModelChannelConfigured, modelCapabilityOf, modelOptionLabel, modelOptionName, selectableModelsByCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { reasoningEffortLabel } from "@/components/text-settings-panel";
import type { ReasoningEffort } from "@/stores/use-config-store";
import type { AgentMessage, AgentResult } from "@/types/agent";
import type { ReferenceImage } from "@/types/image";
import { cn } from "@/lib/utils";

/** 单轮请求传给模型的参考图数量上限，防止多轮累积的 base64 大图撑爆请求体导致中转站报错。 */
const MAX_REFERENCE_IMAGES = 6;
/** 单张上传图片的字节上限，超出直接跳过并提示；MB 数从字节推导，避免提示文案与实际阈值不一致。 */
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENT_MB = MAX_ATTACHMENT_BYTES / 1024 / 1024;
const REASONING_EFFORTS: ReasoningEffort[] = ["auto", "low", "medium", "high", "xhigh"];

/** 把毫秒耗时格式化为易读文本，如 850ms、3.2s、1分12秒。 */
function formatDuration(ms: number): string {
    if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
    const minutes = Math.floor(ms / 60_000);
    const seconds = Math.round((ms % 60_000) / 1000);
    return `${minutes}分${seconds}秒`;
}

export default function AgentPage() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const config = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const conversations = useAgentStore((state) => state.conversations);
    const activeId = useAgentStore((state) => state.activeConversationId);
    const results = useAgentStore((state) => state.results);
    const createConversation = useAgentStore((state) => state.createConversation);
    const setActiveConversation = useAgentStore((state) => state.setActiveConversation);
    const addMessage = useAgentStore((state) => state.addMessage);
    const updateConversationTitle = useAgentStore((state) => state.updateConversationTitle);
    const deleteConversation = useAgentStore((state) => state.deleteConversation);
    const addResults = useAgentStore((state) => state.addResults);

    const [input, setInput] = useState("");
    const [attachments, setAttachments] = useState<ReferenceImage[]>([]);
    const [optimizing, setOptimizing] = useState(false);
    const [optimizeUndo, setOptimizeUndo] = useState<string>();
    const [dragging, setDragging] = useState(false);
    const dragDepthRef = useRef(0);
    const [running, setRunning] = useState(false);
    const [rawStreamText, setStreamText] = useState("");
    const [rawActiveTool, setActiveTool] = useState<string>();
    const [rawThinkLog, setThinkLog] = useState<AgentLogEntry[]>([]);
    /** 当前这轮流式过程归属的会话：切换会话后过程状态不跟着显示，避免串台。 */
    const [streamOwnerId, setStreamOwnerId] = useState<string>();
    const [thinkOpen, setThinkOpen] = useState(false);
    const [renamingId, setRenamingId] = useState<string>();
    const [renameValue, setRenameValue] = useState("");
    const [highlightId, setHighlightId] = useState<string>();
    const [activeQuestionIndex, setActiveQuestionIndex] = useState(0);
    const abortRef = useRef<AbortController | null>(null);
    const runOwnerRef = useRef<string | undefined>(undefined);
    const scrollRef = useRef<HTMLDivElement | null>(null);

    // 流式过程只归属发起请求的会话；运行中的全局标记也按会话派生，切会话后不显示别处的思考壳。
    const streamText = streamOwnerId === activeId ? rawStreamText : "";
    const activeTool = streamOwnerId === activeId ? rawActiveTool : undefined;
    const thinkLog = streamOwnerId === activeId ? rawThinkLog : [];
    const conversationRunning = running && streamOwnerId === activeId;
    const highlightTimerRef = useRef<number | undefined>(undefined);
    /** 「对话模型是生图模型」的提醒每条会话只弹一次，别每发一句都打扰。 */
    const imageModelHintRef = useRef(false);
    /** 正在异步解析加入参考图的结果 key，防止快速连点重复入队。 */
    const pendingRefKeysRef = useRef<Set<string>>(new Set());

    const activeConversation = conversations.find((conversation) => conversation.id === activeId);
    const resultById = useMemo(() => new Map(results.map((item) => [item.id, item])), [results]);
    const activeModel = config.textModel;
    const activeImageModel = config.imageModel;

    // 提问导航的数据源：只取有文本的用户消息，纯附件消息没有可定位的锚点文本，跳过
    const questions = useMemo(
        () => (activeConversation?.messages || [])
            .filter((item) => item.role === "user" && item.content.trim())
            .map((item) => ({ id: item.id, text: item.content.trim() })),
        [activeConversation?.messages],
    );

    useEffect(() => {
        if (!activeId && conversations.length) setActiveConversation(conversations[0].id);
    }, [activeId, conversations, setActiveConversation]);

    // 消息、流式输出或结果变化时，自动滚到底部，当前提问指向最后一条
    useEffect(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
        setActiveQuestionIndex(Math.max(0, questions.length - 1));
    }, [activeConversation?.messages, streamText, activeTool, questions.length]);

    // 点击提问导航：滚动到对应消息并短暂高亮，连续点击时重置计时避免提前取消高亮
    const handleJumpToMessage = useCallback((id: string) => {
        const el = document.getElementById(`msg-${id}`);
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightId(id);
        if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => setHighlightId(undefined), 1600);
    }, []);

    useEffect(() => () => {
        if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    }, []);

    // 滚动时反推当前所在提问，让对应刻度更长更亮；取滚动区上方 1/3 处作为判定线
    const syncActiveQuestion = useCallback(() => {
        const el = scrollRef.current;
        if (!el || !questions.length) return;
        const anchor = el.getBoundingClientRect().top + el.clientHeight * 0.35;
        let index = 0;
        questions.forEach((question, i) => {
            const target = document.getElementById(`msg-${question.id}`);
            if (target && target.getBoundingClientRect().top <= anchor) index = i;
        });
        setActiveQuestionIndex(index);
    }, [questions]);

    // 开始重命名：填入当前标题并进入 inline 编辑态
    const startRename = useCallback((conversation: { id: string; title: string }) => {
        setRenamingId(conversation.id);
        setRenameValue(conversation.title);
    }, []);

    // 确认重命名：非空才生效，然后退出编辑态
    const confirmRename = useCallback(() => {
        const title = renameValue.trim();
        if (renamingId && title) updateConversationTitle(renamingId, title);
        setRenamingId(undefined);
        setRenameValue("");
    }, [renameValue, renamingId, updateConversationTitle]);

    // 取消重命名
    const cancelRename = useCallback(() => {
        setRenamingId(undefined);
        setRenameValue("");
    }, []);

    // 切换或新建会话时清空未发送的附件与优化撤销点，防止旧会话参考图串入新会话
    const handleCreateConversation = useCallback(() => {
        setAttachments([]);
        setOptimizeUndo(undefined);
        createConversation();
    }, [createConversation]);

    const handleSelectConversation = useCallback((id: string) => {
        if (id === activeId) return;
        setAttachments([]);
        setOptimizeUndo(undefined);
        setActiveConversation(id);
    }, [activeId, setActiveConversation]);

    // 删除会话：删光后自动新建一个空会话，保证工作台始终有可用的对话。
    const handleDeleteConversation = useCallback((id: string) => {
        // 只中断属于该会话的在途请求：删别的会话时不应打断正在生成的那一轮。
        if (runOwnerRef.current === id) abortRef.current?.abort();
        if (id === activeId) {
            setAttachments([]);
            setOptimizeUndo(undefined);
        }
        const remaining = conversations.filter((conversation) => conversation.id !== id);
        deleteConversation(id);
        if (!remaining.length) createConversation();
    }, [activeId, conversations, deleteConversation, createConversation]);

    const channelReady = isModelChannelConfigured(config, activeModel);
    const imageChannelReady = isModelChannelConfigured(config, activeImageModel);
    const textModelOptions = useMemo(() => selectableModelsByCapability(config, "text"), [config]);
    const imageModelOptions = useMemo(() => selectableModelsByCapability(config, "image"), [config]);

    const handleSend = useCallback(async () => {
        const text = input.trim();
        // 既无文字也无附件时，无可发送内容
        if ((!text && !attachments.length) || running) return;
        // 只有图片没有文字时，给一个兜底提示文案
        const effectiveText = text || (attachments.length ? t("agent.defaultImagePrompt") : "");
        if (!channelReady) {
            message.warning(t("agent.noChannelHint"));
            return;
        }
        // 首次进入空工作台时自动创建会话并直接发出本轮消息，不再吃掉第一次发送。
        const targetId = activeId || createConversation(effectiveText.slice(0, 20) || "新对话");
        // 生图模型当对话模型时，规划与工具调用都很不稳（常见表现：把「做好了么」原样当 prompt
        // 丢给生图接口，接口返回空 → 任务失败）。这里只提醒一次，不拦着用户继续用。
        if (!imageModelHintRef.current && modelCapabilityOf(config, activeModel) === "image") {
            imageModelHintRef.current = true;
            message.warning(t("agent.imageModelAsChat", { model: modelOptionLabel(config, activeModel) }), 6);
        }

        const userMessage: AgentMessage = {
            id: `${Date.now()}-user`,
            role: "user",
            content: text,
            attachments: attachments.length ? attachments : undefined,
            createdAt: new Date().toISOString(),
        };
        addMessage(targetId, userMessage);
        setInput("");
        setAttachments([]);
        setOptimizeUndo(undefined);

        // 用首条用户消息作为会话标题
        if (activeConversation && activeConversation.messages.length === 0) {
            updateConversationTitle(targetId, effectiveText.slice(0, 20) || "新对话");
        }

        // 发给模型的 history 用兜底文案（只发图时 effectiveText = 默认指令），
        // 但气泡里存的 content 是用户真实输入（只发图时为空的 text），从而只显示图片、不显示自动补的话。
        const history = [...(activeConversation?.messages || []), { ...userMessage, content: effectiveText }].map((item) => ({ role: item.role, content: item.content }));

        // 收集本会话历史里上传过的所有附件图，作为参考图持续传给模型：
        // 否则用户上传产品图后，后续轮次（如"继续""改背景"）history 只有纯文本，
        // 图片会丢失，模型就"忘记"了产品、反复要求重新上传。
        const historicalRefs: ReferenceImage[] = [];
        for (const item of activeConversation?.messages || []) {
            if (item.attachments?.length) historicalRefs.push(...item.attachments);
        }
        // 收集历史 assistant 消息里已生成的图片，一并作为参考图传给模型：
        // 否则用户说"把刚才那张再调亮点"时，模型看不到上一轮生成的结果，无法基于它继续调整。
        // 注意：只取「最近一条」assistant 消息的结果图，而不是从对话开始累积所有结果图——
        // 否则多轮生图后 references 会无限膨胀（每张都是 base64 大图），请求体超限触发中转站
        // 报错（Failed to fetch）。用户"继续调整"几乎总是针对最近一轮的结果。
        const historicalResultRefs: ReferenceImage[] = [];
        const allResults = useAgentStore.getState().results;
        const lastAssistant = [...(activeConversation?.messages || [])].reverse().find((item) => item.role === "assistant" && item.resultIds?.length);
        if (lastAssistant) {
            for (const resultId of lastAssistant.resultIds || []) {
                const result = allResults.find((r) => r.id === resultId);
                if (result) {
                    historicalResultRefs.push({
                        id: result.id,
                        name: result.prompt || "generated",
                        type: result.mimeType || "image/png",
                        dataUrl: result.dataUrl,
                        storageKey: result.storageKey,
                        url: result.dataUrl,
                    });
                }
            }
        }

        // 本轮新上传附件 + 最近一轮结果图 + 历史附件，合并去重后做数量上限（避免参考图过多撑爆请求体）。
        // 上限截断发生在末尾，因此当前轮相关的图必须排在前面，否则历史图一多就会把本轮图挤掉。
        const references = [...attachments, ...historicalResultRefs, ...historicalRefs].filter(
            (img, index, arr) => arr.findIndex((x) => x.id === img.id) === index,
        ).slice(0, MAX_REFERENCE_IMAGES);

        const controller = new AbortController();
        abortRef.current = controller;
        runOwnerRef.current = targetId;
        setStreamOwnerId(targetId);
        setRunning(true);
        setStreamText("");
        setActiveTool(undefined);
        setThinkLog([]);
        setThinkOpen(true);

        const startTime = Date.now();

        try {
            const result = await runAgentTurn({
                config: { ...config, model: activeModel },
                systemPrompt: config.systemPrompt,
                history,
                references,
                conversationId: targetId,
                onDelta: (delta) => setStreamText(delta),
                onToolStart: (name) => setActiveTool(name),
                onThinking: (thinking) => setThinkLog((prev) => {
                    const last = prev[prev.length - 1];
                    if (last && last.kind === "thinking") {
                        return [...prev.slice(0, -1), { ...last, text: thinking }];
                    }
                    return [...prev, { id: `${Date.now()}-thinking`, kind: "thinking", text: thinking, at: new Date().toISOString() }];
                }),
                onLog: (entry) => setThinkLog((prev) => [...prev, entry]),
                signal: controller.signal,
            });
            // 会话被删除会触发 abort；即便底层返回了部分结果也不能回填到已删除的会话。
            if (controller.signal.aborted) return;

            const assistantMessage: AgentMessage = {
                id: `${Date.now()}-assistant`,
                role: "assistant",
                content: result.content || (result.images.length ? "已完成生成。" : ""),
                resultIds: result.images.map((image) => image.id),
                createdAt: new Date().toISOString(),
                durationMs: Date.now() - startTime,
            };
            if (result.images.length) addResults(result.images);
            addMessage(targetId, assistantMessage);
        } catch (error) {
            const aborted = controller.signal.aborted;
            if (!aborted) {
                message.error(error instanceof Error ? error.message : t("agent.taskFailed"));
            }
        } finally {
            abortRef.current = null;
            runOwnerRef.current = undefined;
            setRunning(false);
            setStreamText("");
            setActiveTool(undefined);
            // 思考结束后自动折叠，只留一行摘要（可点击展开查看完整过程）
            setThinkOpen(false);
        }
    }, [activeConversation, activeId, activeModel, addMessage, addResults, attachments, channelReady, config, createConversation, input, message, running, t, updateConversationTitle]);

    // 优化表达：用当前对话的文本模型把输入润色得更清晰，替换后保留原文供撤销。
    const handleOptimize = useCallback(async () => {
        const source = input.trim();
        if (!source) {
            message.info(t("agent.optimizeEmpty"));
            return;
        }
        if (optimizing || running) return;
        if (!channelReady) {
            message.warning(t("agent.noChannelHint"));
            openConfigDialog(true);
            return;
        }
        setOptimizing(true);
        try {
            const polished = await polishAgentText(config, activeModel, source);
            setOptimizeUndo(source);
            setInput(polished);
            message.success(t("agent.optimizeDone"), 4);
        } catch {
            message.error(t("agent.optimizeFailed"));
        } finally {
            setOptimizing(false);
        }
    }, [input, optimizing, running, channelReady, message, t, openConfigDialog, config, activeModel]);

    const undoOptimize = useCallback(() => {
        if (optimizeUndo === undefined) return;
        setInput(optimizeUndo);
        setOptimizeUndo(undefined);
    }, [optimizeUndo]);

    const handleCancel = useCallback(() => {
        abortRef.current?.abort();
    }, []);

    // 将右侧生成结果加进输入框附件作为参考图，先校验本地副本未失效，避免塞入破图。
    const handleUseResultAsReference = useCallback(async (result: AgentResult, previewUrl: string) => {
        const isSame = (item: ReferenceImage) => (result.storageKey && item.storageKey === result.storageKey) || item.id === result.id;
        if (attachments.some(isSame)) {
            message.info(t("agent.referenceExists"));
            return;
        }
        const pendingKey = result.storageKey || result.id;
        if (pendingRefKeysRef.current.has(pendingKey)) return;
        const originConversationId = activeId;
        pendingRefKeysRef.current.add(pendingKey);
        try {
            const src = result.storageKey ? await resolveImageUrl(result.storageKey, "") : (previewUrl || result.dataUrl);
            // 异步读取期间切换了会话：不再把旧会话结果塞进新会话输入框
            if (useAgentStore.getState().activeConversationId !== originConversationId) return;
            if (!src) {
                message.error(t("agent.imageExpired"));
                return;
            }
            setAttachments((prev) =>
                prev.some(isSame)
                    ? prev
                    : [
                          ...prev,
                          {
                              id: result.id,
                              name: result.prompt.replace(/\s+/g, " ").trim().slice(0, 20) || "generated",
                              type: result.mimeType || "image/png",
                              dataUrl: src,
                              storageKey: result.storageKey,
                              url: src,
                          },
                      ],
            );
            message.success(t("agent.referenceAdded"));
        } finally {
            pendingRefKeysRef.current.delete(pendingKey);
        }
    }, [activeId, attachments, message, t]);

    // 文件选择、拖拽、粘贴三条入口共用：先按类型/大小过滤并汇总提示，再并发落库。
    const handleFiles = useCallback(async (files: File[]) => {
        if (!files.length) return;
        const images: File[] = [];
        let rejectedType = 0;
        let rejectedSize = 0;
        for (const file of files) {
            if (!file.type.startsWith("image/")) rejectedType += 1;
            else if (file.size > MAX_ATTACHMENT_BYTES) rejectedSize += 1;
            else images.push(file);
        }
        if (rejectedType) message.warning(t("agent.nonImageFile", { count: rejectedType }));
        if (rejectedSize) message.warning(t("agent.imageTooLarge", { count: rejectedSize, limit: MAX_ATTACHMENT_MB }));
        if (!images.length) return;

        const results = await Promise.all(images.map(async (file) => {
            try {
                const uploaded = await uploadImage(file);
                return {
                    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    name: file.name || "pasted-image",
                    type: file.type,
                    dataUrl: uploaded.url,
                    storageKey: uploaded.storageKey,
                    url: uploaded.url,
                } as ReferenceImage;
            } catch {
                return undefined;
            }
        }));
        const added = results.filter((item): item is ReferenceImage => Boolean(item));
        if (added.length !== images.length) message.error(t("common.imageReadFailed"));
        if (added.length) setAttachments((prev) => [...prev, ...added]);
    }, [message, t]);

    // 剪贴板：绑在工作区根节点，域内任意位置粘贴都生效。只在真的含文件时接管，
    // 纯文本仍走浏览器默认粘贴；非图片文件交给 handleFiles 统一提示。
    const handlePaste = useCallback((event: ClipboardEvent<HTMLElement>) => {
        const files = Array.from(event.clipboardData?.items || [])
            .filter((item) => item.kind === "file")
            .map((item) => item.getAsFile())
            .filter((file): file is File => Boolean(file));
        if (!files.length) return;
        event.preventDefault();
        void handleFiles(files);
    }, [handleFiles]);

    // 拖拽：Files 类型才接管文本/链接拖拽；用深度计数避免划过子元素时浮层闪烁。
    const handleDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        setDragging(true);
    }, []);
    const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
    }, []);
    const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragging(false);
    }, []);
    const handleDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        dragDepthRef.current = 0;
        setDragging(false);
        void handleFiles(Array.from(event.dataTransfer.files || []));
    }, [handleFiles]);

    return (
        <div
            className={cn("relative flex h-full flex-col overflow-hidden", dragging && "ring-2 ring-inset ring-primary/60")}
            onPaste={handlePaste}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            {dragging ? (
                <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-background/70 backdrop-blur-[1px]">
                    <div className="flex flex-col items-center gap-2 rounded-xl border border-primary/40 bg-card/95 px-8 py-6 shadow-lg">
                        <ImagePlus className="size-7 text-primary" strokeWidth={1.5} />
                        <p className="text-[13px] font-medium text-foreground">{t("agent.dropImageHint")}</p>
                    </div>
                </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-hidden">
                <div className="mx-auto flex h-full w-full max-w-[100rem] flex-col px-4 pt-4 pb-4 sm:px-6">
                    {/* 与图像工作台保持一致：宽屏标题收进左栏顶部，三栏齐平；仅窄屏保留紧凑页头 */}
                    <header className="mb-3 flex shrink-0 items-center justify-between gap-3 lg:hidden">
                        <div className="flex min-w-0 items-baseline gap-2.5">
                            <h1 className="shrink-0 text-[16px] font-semibold tracking-tight text-foreground">{t("navigation.agent")}</h1>
                            <p className="hidden truncate text-[12px] text-muted-foreground sm:block">{t("agent.subtitle")}</p>
                        </div>
                    </header>

                    <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,11.5rem)_minmax(0,1fr)_minmax(0,29rem)] xl:grid-cols-[minmax(0,13.5rem)_minmax(0,1fr)_minmax(0,32rem)]">
                        {/* 左：会话列表（宽屏顶部承接页面标题，与图像工作台左栏一致） */}
                        <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
                            <div className="flex shrink-0 items-center justify-between border-b border-border/60 px-3 py-2">
                                <h1 className="truncate text-[14px] leading-6 font-semibold text-foreground" title={t("agent.subtitle")}>
                                    {t("navigation.agent")}
                                </h1>
                                <Tooltip title={t("agent.newConversation")}>
                                    <Button size="small" type="text" icon={<Plus className="size-3.5" />} onClick={handleCreateConversation} />
                                </Tooltip>
                            </div>
                            <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
                                {conversations.length ? (
                                    <ul className="space-y-1">
                                        {conversations.map((conversation) => (
                                            <li key={conversation.id}>
                                                {renamingId === conversation.id ? (
                                                    <div className="flex items-center gap-1 rounded-lg px-1.5 py-1">
                                                        <Input
                                                            size="small"
                                                            autoFocus
                                                            value={renameValue}
                                                            placeholder={t("agent.renamePlaceholder")}
                                                            onChange={(event) => setRenameValue(event.target.value)}
                                                            onPressEnter={confirmRename}
                                                            onKeyDown={(event) => {
                                                                if (event.key === "Escape") cancelRename();
                                                            }}
                                                        />
                                                        <Button size="small" type="text" icon={<Check className="size-3.5" />} onClick={confirmRename} />
                                                    </div>
                                                ) : (
                                                    <div
                                                        className={cn(
                                                            "group flex w-full items-center gap-1 rounded-lg pl-2.5 pr-1.5 py-1 transition",
                                                            conversation.id === activeId ? "bg-black/5 dark:bg-white/10" : "hover:bg-black/5 dark:hover:bg-white/10",
                                                        )}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={() => handleSelectConversation(conversation.id)}
                                                            className={cn(
                                                                "min-w-0 flex-1 truncate text-left text-[12px]",
                                                                conversation.id === activeId ? "text-foreground" : "text-muted-foreground",
                                                            )}
                                                        >
                                                            {conversation.title}
                                                        </button>
                                                        <span className="hidden shrink-0 items-center gap-0.5 group-hover:inline-flex">
                                                            <Tooltip title={t("agent.rename")}>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => startRename(conversation)}
                                                                    className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition hover:bg-black/10 hover:text-foreground dark:hover:bg-white/10"
                                                                >
                                                                    <Pencil className="size-3" />
                                                                </button>
                                                            </Tooltip>
                                                            <Popconfirm
                                                                title={t("agent.deleteConversationConfirm")}
                                                                okText={t("common.delete")}
                                                                cancelText={t("common.cancel")}
                                                                okButtonProps={{ danger: true }}
                                                                onConfirm={() => handleDeleteConversation(conversation.id)}
                                                            >
                                                                <button
                                                                    type="button"
                                                                    className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition hover:bg-red-500/10 hover:text-red-500"
                                                                >
                                                                    <Trash2 className="size-3" />
                                                                </button>
                                                            </Popconfirm>
                                                        </span>
                                                    </div>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="px-2 py-4 text-center text-[11px] text-muted-foreground">{t("agent.noConversation")}</p>
                                )}
                            </div>
                        </div>

                        {/* 中：对话流 */}
                        <div className="relative flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
                            <div ref={scrollRef} onScroll={syncActiveQuestion} className="hover-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
                                {activeConversation && activeConversation.messages.length ? (
                                    <div className="space-y-4">
                                        {activeConversation.messages.map((item) => {
                                            const isEmpty = !item.content?.trim() && !item.attachments?.length && !item.resultIds?.length;
                                            if (isEmpty) return null;
                                            return (
                                            <div
                                                key={item.id}
                                                id={`msg-${item.id}`}
                                                className={cn(
                                                    "flex transition-all duration-300",
                                                    item.role === "user" ? "justify-end" : "justify-start",
                                                    highlightId === item.id && "rounded-xl ring-2 ring-primary/60 ring-offset-2 ring-offset-background",
                                                )}
                                            >
                                                {item.role === "user" ? (
                                                    <div className="max-w-[80%] rounded-2xl border border-border px-4 py-2.5 text-[13px] leading-[1.4] text-foreground">
                                                        {item.attachments?.length ? (
                                                            <div className="mb-1.5 flex flex-wrap gap-1.5">
                                                                {item.attachments.map((attachment) => (
                                                                    <StoredImage key={attachment.id} dataUrl={attachment.dataUrl} storageKey={attachment.storageKey} alt={attachment.name} width={64} className="rounded-lg object-cover" />
                                                                ))}
                                                            </div>
                                                        ) : null}
                                                        {item.content?.trim() ? <p className="my-0 whitespace-pre-wrap">{item.content}</p> : null}
                                                    </div>
                                                ) : (
                                                    <div className="flex max-w-[80%] flex-col text-[13px] text-foreground">
                                                        {typeof item.durationMs === "number" ? (
                                                            <p className="mb-1.5 text-[11px] leading-none text-muted-foreground">用时 {formatDuration(item.durationMs)}</p>
                                                        ) : null}
                                                        {item.content?.trim() ? <p className="my-0 whitespace-pre-wrap leading-[1.5]">{item.content}</p> : null}
                                                        {item.resultIds?.length ? (
                                                            <div className="mt-2 flex flex-wrap gap-2">
                                                                {item.resultIds.map((id) => {
                                                                    const result = resultById.get(id);
                                                                    return result ? (
                                                                        <StoredImage
                                                                            key={id}
                                                                            dataUrl={result.dataUrl}
                                                                            storageKey={result.storageKey}
                                                                            alt={result.prompt}
                                                                            width={160}
                                                                            className="rounded-lg object-cover"
                                                                        />
                                                                    ) : null;
                                                                })}
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                )}
                                            </div>
                                            );
                                        })}
                                        {thinkLog.length ? (
                                            <div className="flex justify-start">
                                                <div className="max-w-[80%] overflow-hidden rounded-xl border border-border">
                                                    <button
                                                        type="button"
                                                        onClick={() => setThinkOpen((v) => !v)}
                                                        className="flex w-full items-center gap-1.5 px-3.5 py-2 text-[12px] text-muted-foreground transition hover:text-foreground"
                                                    >
                                                        {thinkOpen ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                                                        <span className="font-medium">{conversationRunning ? t("agent.thinking") : t("agent.thinkSummary", { count: thinkLog.length })}</span>
                                                    </button>
                                                    {thinkOpen ? (
                                                        <div className="max-h-56 space-y-1.5 overflow-y-auto border-t border-border/60 px-3.5 py-2.5 text-[12px] leading-[1.5] text-muted-foreground">
                                                            {thinkLog.map((entry) => (
                                                                <div key={entry.id} className="flex items-start gap-2">
                                                                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/50" />
                                                                    <span className="whitespace-pre-wrap">{entry.text}</span>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    ) : null}
                                                </div>
                                            </div>
                                        ) : null}
                                        {conversationRunning ? (
                                            <div className="flex justify-start">
                                                <div className="max-w-[80%] overflow-hidden rounded-xl border border-primary/30 px-3.5 pt-3 pb-2 text-[13px] text-foreground">
                                                    <div className="mb-1.5 flex items-center gap-2 text-[11px] font-medium text-primary">
                                                        <span className={activeTool ? "thinking-dots" : "thinking-dots thinking-dots-muted"} />
                                                        <span>{activeTool ? (activeTool === "generate_image" ? t("agent.toolGenerating") : t("agent.toolEditing")) : t("agent.thinking")}</span>
                                                    </div>
                                                    {streamText ? (
                                                        <p className="my-0 whitespace-pre-wrap leading-[1.4]">
                                                            {streamText}
                                                            <span className="typing-caret ml-0.5 inline-block h-4 w-[3px] translate-y-0.5 animate-pulse rounded-sm bg-primary align-middle" />
                                                        </p>
                                                    ) : null}
                                                </div>
                                            </div>
                                        ) : null}
                                    </div>
                                ) : (
                                    <div className="flex h-full items-center justify-center">
                                        <p className="text-[12px] text-muted-foreground">{t("agent.noConversation")}</p>
                                    </div>
                                )}
                            </div>

                            {/* 右缘提问导航：细刻度常驻，hover 浮出提问文本 */}
                            <AgentQuestionNav items={questions} activeIndex={activeQuestionIndex} onJump={handleJumpToMessage} />

                            {/* 输入区：卡片式 composer；拖拽/粘贴在整个工作区统一生效 */}
                            <div className="shrink-0 border-t border-border/60 p-3 sm:p-4">
                                <div className="rounded-xl border border-border transition focus-within:border-primary/50">
                                    {attachments.length ? (
                                        <div className="flex flex-wrap gap-2 px-3 pt-3">
                                            {attachments.map((attachment) => (
                                                <div key={attachment.id} className="group/att relative">
                                                    <div className="size-14 overflow-hidden rounded-lg border border-border">
                                                        <Image
                                                            src={attachment.dataUrl}
                                                            alt={attachment.name}
                                                            className="size-full object-cover"
                                                            style={{ width: "100%", height: "100%" }}
                                                            preview={{ mask: t("agent.previewImage") }}
                                                        />
                                                    </div>
                                                    <button
                                                        type="button"
                                                        title={t("common.delete")}
                                                        onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== attachment.id))}
                                                        className="absolute -right-1.5 -top-1.5 z-10 inline-flex size-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition hover:bg-red-500 hover:text-white"
                                                    >
                                                        <X className="size-3" />
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    ) : null}
                                    <Input.TextArea
                                        value={input}
                                        onChange={(event) => {
                                            setInput(event.target.value);
                                            if (optimizeUndo !== undefined) setOptimizeUndo(undefined);
                                        }}
                                        placeholder={t("agent.inputPlaceholder")}
                                        autoSize={{ minRows: 3, maxRows: 10 }}
                                        onPressEnter={(event) => {
                                            if (!event.shiftKey) {
                                                event.preventDefault();
                                                void handleSend();
                                            }
                                        }}
                                        variant="borderless"
                                        className="agent-composer-input !resize-none !bg-transparent !px-3 !py-2.5 !text-[13px] !leading-[1.6]"
                                    />
                                    {/* 工具栏：左侧能力入口（上传 / 思考强度 / 对话与生图模型 / 优化表达），右侧发送 */}
                                    <div className="flex items-center justify-between gap-2 border-t border-border/60 px-2 py-1.5">
                                        <div className="flex min-w-0 flex-wrap items-center gap-0.5">
                                            <Tooltip title={t("common.upload")}>
                                                <label className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10">
                                                    <ImagePlus className="size-4" />
                                                    <input type="file" accept="image/*" multiple className="hidden" onChange={(event) => {
                                                        void handleFiles(Array.from(event.target.files || []));
                                                        event.target.value = "";
                                                    }} />
                                                </label>
                                            </Tooltip>
                                            <Tooltip title={t("agent.reasoningEffortHint")}>
                                                <Dropdown
                                                    trigger={["click"]}
                                                    menu={{
                                                        selectedKeys: [config.reasoningEffort || "auto"],
                                                        items: REASONING_EFFORTS.map((value) => ({ key: value, label: reasoningEffortLabel(value) })),
                                                        onClick: ({ key }) => updateConfig("reasoningEffort", key as ReasoningEffort),
                                                    }}
                                                >
                                                    <button type="button" className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] text-muted-foreground transition hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10">
                                                        <Brain className="size-4" />
                                                        <span className="hidden sm:inline">{reasoningEffortLabel(config.reasoningEffort || "auto")}</span>
                                                        <ChevronDown className="size-3" />
                                                    </button>
                                                </Dropdown>
                                            </Tooltip>
                                            <Tooltip title={channelReady ? `${t("agent.model")}：${modelOptionLabel(config, activeModel)}` : t("agent.noChannelHint")}>
                                                <Dropdown
                                                    trigger={["click"]}
                                                    menu={{
                                                        selectedKeys: activeModel ? [activeModel] : [],
                                                        items: [
                                                            ...textModelOptions.map((model) => ({ key: model, label: modelOptionLabel(config, model) })),
                                                            ...(textModelOptions.length ? [{ type: "divider" as const }] : []),
                                                            { key: "__config__", label: t("navigation.config") },
                                                        ],
                                                        onClick: ({ key }) => {
                                                            if (key === "__config__") openConfigDialog(false, "preferences");
                                                            else updateConfig("textModel", key);
                                                        },
                                                    }}
                                                >
                                                    <button type="button" className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12px] text-muted-foreground transition hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10">
                                                        <span className={cn("size-1.5 shrink-0 rounded-full", channelReady ? "bg-emerald-500" : "bg-amber-500")} />
                                                        <MessageSquare className="size-3.5 shrink-0 opacity-75" />
                                                        <span className="max-w-[7.5rem] truncate">{modelOptionName(activeModel) || t("agent.model")}</span>
                                                        <ChevronDown className="size-3 shrink-0" />
                                                    </button>
                                                </Dropdown>
                                            </Tooltip>
                                            <Tooltip title={imageChannelReady ? `${t("agent.imageModel")}：${modelOptionLabel(config, activeImageModel)}` : t("agent.noImageChannelHint")}>
                                                <Dropdown
                                                    trigger={["click"]}
                                                    menu={{
                                                        selectedKeys: activeImageModel ? [activeImageModel] : [],
                                                        items: [
                                                            ...imageModelOptions.map((model) => ({ key: model, label: modelOptionLabel(config, model) })),
                                                            ...(imageModelOptions.length ? [{ type: "divider" as const }] : []),
                                                            { key: "__config__", label: t("navigation.config") },
                                                        ],
                                                        onClick: ({ key }) => {
                                                            if (key === "__config__") openConfigDialog(false, "preferences");
                                                            else updateConfig("imageModel", key);
                                                        },
                                                    }}
                                                >
                                                    <button type="button" className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12px] text-muted-foreground transition hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10">
                                                        <span className={cn("size-1.5 shrink-0 rounded-full", imageChannelReady ? "bg-emerald-500" : "bg-amber-500")} />
                                                        <ImageIcon className="size-3.5 shrink-0 opacity-75" />
                                                        <span className="max-w-[7.5rem] truncate">{modelOptionName(activeImageModel) || t("agent.imageModel")}</span>
                                                        <ChevronDown className="size-3 shrink-0" />
                                                    </button>
                                                </Dropdown>
                                            </Tooltip>
                                            <span className="mx-1 h-4 w-px shrink-0 bg-border/60" />
                                            <Tooltip title={t("agent.optimizeExpression")}>
                                                <button
                                                    type="button"
                                                    aria-label={t("agent.optimizeExpression")}
                                                    disabled={optimizing || running}
                                                    onClick={() => void handleOptimize()}
                                                    className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[12px] text-muted-foreground transition hover:bg-black/5 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                                                >
                                                    {optimizing ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                                                    <span className="hidden sm:inline">{optimizing ? t("agent.optimizing") : t("agent.optimizeExpression")}</span>
                                                </button>
                                            </Tooltip>
                                            {optimizeUndo !== undefined ? (
                                                <button type="button" onClick={undoOptimize} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] text-primary transition hover:bg-primary/10">
                                                    <Undo2 className="size-3.5" />
                                                    <span className="hidden sm:inline">{t("agent.optimizeUndo")}</span>
                                                </button>
                                            ) : null}
                                        </div>
                                        <Tooltip title={running ? t("agent.stop") : t("agent.send")}>
                                            {running ? (
                                                <Button type="primary" danger size="large" className="!h-9 !w-9 !p-0" icon={<Square className="size-3.5" />} onClick={handleCancel} />
                                            ) : (
                                                <Button type="primary" size="large" className="!h-9 !w-9 !p-0" disabled={!input.trim() && !attachments.length} icon={<Send className="size-3.5" />} onClick={() => void handleSend()} />
                                            )}
                                        </Tooltip>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* 右：结果 */}
                        <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
                            {/* 只有真正调用生图/编辑工具时才算「出图中」；纯文本问答不触发骨架与计时 */}
                            <AgentResultPanel conversationId={activeId} generating={conversationRunning && Boolean(activeTool)} onUseAsReference={handleUseResultAsReference} />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
