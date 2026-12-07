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

    setPreferences: (patch: Partial<AgentPreferences>) => void;
};

const AGENT_STORE_KEY = "infinite-canvas:agent_store";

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

            deleteConversation: (id) =>
                set((state) => {
                    const remaining = state.conversations.filter((conversation) => conversation.id !== id);
                    const deletingActive = state.activeConversationId === id;
                    return {
                        conversations: remaining,
                        // 级联清理该会话产生的结果，避免 IndexedDB 里残留孤儿数据。
                        results: state.results.filter((result) => result.conversationId !== id),
                        // 删除的是当前会话时，切到剩余的第一个；删光则为 undefined，由 UI 兜底新建。
                        activeConversationId: deletingActive ? remaining[0]?.id : state.activeConversationId,
                    };
                }),

            addResults: (results) => set((state) => ({ results: [...state.results, ...results] })),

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
