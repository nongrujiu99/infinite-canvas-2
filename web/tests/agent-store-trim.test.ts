import { expect, test } from "bun:test";

import { trimTo, useAgentStore } from "../src/stores/agent/use-agent-store";

test("keeps the list unchanged when under the limit", () => {
    expect(trimTo([1, 2, 3], 5)).toEqual([1, 2, 3]);
});

test("drops the oldest items when over the limit", () => {
    expect(trimTo([1, 2, 3, 4, 5], 3)).toEqual([3, 4, 5]);
});

test("returns an empty list when limit is zero", () => {
    expect(trimTo([1, 2], 0)).toEqual([]);
});

test("handles an empty list", () => {
    expect(trimTo([], 3)).toEqual([]);
});

test("removeResult and clearResults scope cleanly to target item or conversation", () => {
    useAgentStore.setState({
        conversations: [
            {
                id: "c1",
                title: "A",
                createdAt: "",
                updatedAt: "",
                messages: [{ id: "m1", role: "assistant", content: "ok", resultIds: ["r1", "r2"], createdAt: "" }],
            },
            {
                id: "c2",
                title: "B",
                createdAt: "",
                updatedAt: "",
                messages: [{ id: "m2", role: "assistant", content: "ok", resultIds: ["r3"], createdAt: "" }],
            },
        ],
        results: [
            { id: "r1", dataUrl: "", width: 1024, height: 1024, bytes: 0, mimeType: "image/png", prompt: "p1", conversationId: "c1", createdAt: "" },
            { id: "r2", dataUrl: "", width: 1024, height: 1024, bytes: 0, mimeType: "image/png", prompt: "p2", conversationId: "c1", createdAt: "" },
            { id: "r3", dataUrl: "", width: 1024, height: 1024, bytes: 0, mimeType: "image/png", prompt: "p3", conversationId: "c2", createdAt: "" },
        ],
    });

    useAgentStore.getState().removeResult("r1");
    expect(useAgentStore.getState().results.map((r) => r.id)).toEqual(["r2", "r3"]);
    expect(useAgentStore.getState().conversations[0].messages[0].resultIds).toEqual(["r2"]);

    useAgentStore.getState().clearResults("c1");
    expect(useAgentStore.getState().results.map((r) => r.id)).toEqual(["r3"]);
    expect(useAgentStore.getState().conversations[0].messages[0].resultIds).toEqual([]);
    expect(useAgentStore.getState().conversations[1].messages[0].resultIds).toEqual(["r3"]);
});

test("deleteConversation removes all results belonging to the deleted conversation and orphans", () => {
    useAgentStore.setState({
        activeConversationId: "c1",
        conversations: [
            {
                id: "c1",
                title: "A",
                createdAt: "",
                updatedAt: "",
                messages: [{ id: "m1", role: "assistant", content: "ok", resultIds: ["r1", "r-legacy"], createdAt: "" }],
            },
            {
                id: "c2",
                title: "B",
                createdAt: "",
                updatedAt: "",
                messages: [{ id: "m2", role: "assistant", content: "ok", resultIds: ["r2"], createdAt: "" }],
            },
        ],
        results: [
            { id: "r1", dataUrl: "", width: 1024, height: 1024, bytes: 0, mimeType: "image/png", prompt: "p1", conversationId: "c1", createdAt: "" },
            { id: "r-legacy", dataUrl: "", width: 1024, height: 1024, bytes: 0, mimeType: "image/png", prompt: "legacy", createdAt: "" },
            { id: "r-orphan", dataUrl: "", width: 1024, height: 1024, bytes: 0, mimeType: "image/png", prompt: "orphan", conversationId: "deleted", createdAt: "" },
            { id: "r2", dataUrl: "", width: 1024, height: 1024, bytes: 0, mimeType: "image/png", prompt: "p2", conversationId: "c2", createdAt: "" },
        ],
    });

    useAgentStore.getState().deleteConversation("c1");
    expect(useAgentStore.getState().activeConversationId).toBe("c2");
    expect(useAgentStore.getState().results.map((r) => r.id)).toEqual(["r2"]);

    // 新建会话后只对应自己空结果，不影响 c2
    const c3 = useAgentStore.getState().createConversation("C");
    expect(useAgentStore.getState().activeConversationId).toBe(c3);
    expect(useAgentStore.getState().results.filter((r) => r.conversationId === c3)).toEqual([]);
});
