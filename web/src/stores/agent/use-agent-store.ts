import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { nanoid } from "nanoid";
import { localForageStorage } from "@/lib/localforage-storage";
import {
    AGENT_CONVERSATION_MESSAGE_LIMIT,
    type AgentConversation,
    type AgentMessage,
    type AgentPreferences,
    type AgentResult,
} from "@/types/agent";

type AgentStore = {
    conversations: AgentConversation[];
    activeConversationId?: string;
    results: AgentResult[];
    preferences: AgentPreferences;

    createConversation: (title?: string) => string;
    setActiveConversation: (id?: string) => void;
    addMessage: (conversationId: string, message: AgentMessage) => void;
    updateConversationTitle: (id: string, title: string) => void;
    deleteConversation: (id: string) => void;

    addResults: (results: AgentResult[]) => void;
    removeResult: (id: string) => void;
    clearResults: (conversationId?: string) => void;

    setPreferences: (patch: Partial<AgentPreferences>) => void;
};

const AGENT_STORE_KEY = "infinite-canvas:agent_store";

/** 删会话或删结果后异步触发一次未引用图片回收（测试环境无 window 时跳过）。 */
function scheduleAgentImageCleanup() {
    if (typeof window === "undefined") return;
    void import("@/stores/use-asset-store").then(({ useAssetStore }) => {
        useAssetStore.getState().cleanupImages();
    });
}

/** 超出上限时丢弃最旧的元素，保证列表只保留最近 N 条。 */
export function trimTo<T>(list: T[], limit: number): T[] {
    return list.length > limit ? list.slice(list.length - limit) : list;
}

export const useAgentStore = create<AgentStore>()(
    persist(
        (set) => ({
            conversations: [],
            activeConversationId: undefined,
            results: [],
            preferences: {},

            createConversation: (title = "") => {
                const now = new Date().toISOString();
                const id = nanoid();
                const conversation: AgentConversation = {
                    id,
                    title: title.trim() || "新对话",
                    messages: [],
                    createdAt: now,
                    updatedAt: now,
                };
                set((state) => ({
                    conversations: [...state.conversations, conversation],
                    activeConversationId: id,
                }));
                return id;
            },

            setActiveConversation: (id) => set({ activeConversationId: id }),

            addMessage: (conversationId, message) =>
                set((state) => ({
                    conversations: state.conversations.map((conversation) =>
                        conversation.id === conversationId
                            ? {
                                  ...conversation,
                                  messages: trimTo([...conversation.messages, message], AGENT_CONVERSATION_MESSAGE_LIMIT),
                                  updatedAt: new Date().toISOString(),
                              }
                            : conversation,
                    ),
                })),

            updateConversationTitle: (id, title) =>
                set((state) => ({
                    conversations: state.conversations.map((conversation) => (conversation.id === id ? { ...conversation, title } : conversation)),
                })),

            deleteConversation: (id) => {
                set((state) => {
                    const target = state.conversations.find((conversation) => conversation.id === id);
                    const removedIds = new Set(target?.messages.flatMap((msg) => msg.resultIds || []) || []);
                    const remaining = state.conversations.filter((conversation) => conversation.id !== id);
                    const remainingIds = new Set(remaining.map((conversation) => conversation.id));
                    const deletingActive = state.activeConversationId === id;
                    return {
                        conversations: remaining,
                        // 彻底清理该会话产生的结果（按 conversationId 与消息 resultIds 双重匹配）以及无主孤儿结果
                        results: state.results.filter(
                            (result) =>
                                result.conversationId !== id &&
                                !removedIds.has(result.id) &&
                                Boolean(result.conversationId && remainingIds.has(result.conversationId)),
                        ),
                        // 删除的是当前会话时，切到剩余的第一个；删光则为 undefined，由 UI 兜底新建。
                        activeConversationId: deletingActive ? remaining[0]?.id : state.activeConversationId,
                    };
                });
                scheduleAgentImageCleanup();
            },

            addResults: (results) => set((state) => ({ results: [...state.results, ...results] })),

            // 只删记录不直接删本地 blob：「存到我的素材 / 模板」可能复用同一 storageKey，由回收器统一清理。
            removeResult: (id) => {
                set((state) => ({
                    results: state.results.filter((item) => item.id !== id),
                    conversations: state.conversations.map((conversation) => ({
                        ...conversation,
                        messages: conversation.messages.map((msg) =>
                            msg.resultIds?.includes(id)
                                ? { ...msg, resultIds: msg.resultIds.filter((itemId) => itemId !== id) }
                                : msg,
                        ),
                    })),
                }));
                scheduleAgentImageCleanup();
            },

            clearResults: (conversationId) => {
                set((state) => {
                    const target = conversationId ? state.conversations.find((conversation) => conversation.id === conversationId) : undefined;
                    const targetIds = new Set(target?.messages.flatMap((msg) => msg.resultIds || []) || []);
                    return {
                        results: conversationId
                            ? state.results.filter((item) => item.conversationId !== conversationId && !targetIds.has(item.id))
                            : [],
                        conversations: state.conversations.map((conversation) =>
                            !conversationId || conversation.id === conversationId
                                ? {
                                      ...conversation,
                                      messages: conversation.messages.map((msg) => (msg.resultIds?.length ? { ...msg, resultIds: [] } : msg)),
                                  }
                                : conversation,
                        ),
                    };
                });
                scheduleAgentImageCleanup();
            },

            setPreferences: (patch) => set((state) => ({ preferences: { ...state.preferences, ...patch } })),
        }),
        {
            name: AGENT_STORE_KEY,
            storage: createJSONStorage(() => localForageStorage),
            partialize: (state) => ({
                conversations: state.conversations,
                activeConversationId: state.activeConversationId,
                results: state.results,
                preferences: state.preferences,
            }),
        },
    ),
);

export function activeConversationOf(state: AgentStore): AgentConversation | undefined {
    return state.conversations.find((conversation) => conversation.id === state.activeConversationId);
}

export function conversationOf(state: AgentStore, id?: string): AgentConversation | undefined {
    return state.conversations.find((conversation) => conversation.id === id);
}

/** 从对话工作台状态里收集全部仍在使用的图片 storageKey（含生成结果与会话附件）。 */
export function collectAgentImageKeys(state?: Partial<Pick<AgentStore, "conversations" | "results">>): Set<string> {
    const keys = new Set<string>();
    for (const item of state?.results || []) {
        if (item.storageKey?.startsWith("image:")) keys.add(item.storageKey);
    }
    for (const conversation of state?.conversations || []) {
        for (const msg of conversation.messages || []) {
            for (const attachment of msg.attachments || []) {
                if (attachment.storageKey?.startsWith("image:")) keys.add(attachment.storageKey);
            }
        }
    }
    return keys;
}

/**
 * 直接从持久化存储里读取对话工作台引用的图片 key，避免刚刷新尚未 hydration 完时
 * 触发素材/项目清理，把历史会话里的附件和生成结果误当孤儿删掉。
 */
export async function persistentAgentStorageKeys(): Promise<Set<string>> {
    try {
        const raw = await localForageStorage.getItem(AGENT_STORE_KEY);
        if (!raw) return new Set<string>();
        const parsed = JSON.parse(raw) as { state?: Partial<Pick<AgentStore, "conversations" | "results">> };
        return collectAgentImageKeys(parsed.state);
    } catch {
        return new Set<string>();
    }
}
