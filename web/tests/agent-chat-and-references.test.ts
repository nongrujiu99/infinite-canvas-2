import { expect, test } from "bun:test";

// i18n 初始化依赖浏览器 localStorage，测试环境需在加载被测模块前打桩
const memoryStorage = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => memoryStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void memoryStorage.set(key, value),
    removeItem: (key: string) => void memoryStorage.delete(key),
    clear: () => void memoryStorage.clear(),
    key: (index: number) => [...memoryStorage.keys()][index] ?? null,
    get length() {
        return memoryStorage.size;
    },
};

const { buildAgentChatMessages, buildAgentSystemPrompt, isAgentModelReady, resolveUsableReferences } = await import("../src/services/api/agent");
const { parseGeminiToolResponse } = await import("../src/services/api/image");
const { collectAgentImageKeys } = await import("../src/stores/agent/use-agent-store");
const { defaultConfig } = await import("../src/stores/use-config-store");

test("collectAgentImageKeys collects both result and conversation attachment image keys", () => {
    const keys = collectAgentImageKeys({
        results: [
            { id: "r1", dataUrl: "blob:1", storageKey: "image:res-1", prompt: "p", createdAt: "" },
            { id: "r2", dataUrl: "blob:2", storageKey: "video:ignore", prompt: "p", createdAt: "" },
        ],
        conversations: [
            {
                id: "c1",
                title: "t",
                createdAt: "",
                updatedAt: "",
                messages: [
                    {
                        id: "m1",
                        role: "user",
                        content: "hi",
                        createdAt: "",
                        attachments: [
                            { id: "a1", name: "old.png", type: "image/png", dataUrl: "blob:old", storageKey: "image:att-1" },
                            { id: "a2", name: "no-key.png", type: "image/png", dataUrl: "data:image/png;base64,abc" },
                        ],
                    },
                ],
            },
        ],
    });
    expect([...keys].sort()).toEqual(["image:att-1", "image:res-1"]);
});

test("resolveUsableReferences skips expired historical images while preserving newly uploaded valid ones", async () => {
    const logs: string[] = [];
    const refs = [
        { id: "new-1", name: "fresh.png", type: "image/png", dataUrl: "blob:fresh", storageKey: "image:fresh" },
        { id: "old-1", name: "expired.png", type: "image/png", dataUrl: "blob:expired", storageKey: "image:expired" },
    ];
    const usable = await resolveUsableReferences(refs, {
        onLog: (entry) => logs.push(entry.text),
        loader: async (image) => {
            if (image.id === "old-1") throw new Error("图片临时地址已失效");
            return "data:image/png;base64,FRESH";
        },
    });
    expect(usable).toHaveLength(1);
    expect(usable[0].id).toBe("new-1");
    expect(usable[0].dataUrl).toBe("data:image/png;base64,FRESH");
    expect(usable[0].storageKey).toBeUndefined();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("expired.png");
});

test("resolveUsableReferences rethrows when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const refs = [{ id: "1", name: "a.png", type: "image/png", dataUrl: "blob:a" }];
    await expect(
        resolveUsableReferences(refs, {
            signal: controller.signal,
            loader: async () => {
                throw new DOMException("Aborted", "AbortError");
            },
        }),
    ).rejects.toThrow("Aborted");
});

test("buildAgentChatMessages attaches references before the latest user question instead of appending a trailing user turn", () => {
    const messages = buildAgentChatMessages(
        {
            config: defaultConfig,
            history: [
                { role: "user", content: "圣诞氛围的" },
                { role: "assistant", content: "已生成" },
                { role: "user", content: "默认出图尺寸是什么" },
            ],
        },
        [{ id: "ref-1", name: "ref.png", type: "image/png", dataUrl: "data:image/png;base64,AAA" }],
    );

    // system + 3 history turns，不再多出一条把提问覆盖掉的末尾 user 消息
    expect(messages).toHaveLength(4);
    const last = messages[messages.length - 1];
    expect("role" in last && last.role === "user").toBe(true);
    if ("role" in last && Array.isArray(last.content)) {
        const lastPart = last.content[last.content.length - 1];
        expect(lastPart).toEqual({ type: "text", text: "默认出图尺寸是什么" });
        expect(last.content.some((part) => part.type === "image_url")).toBe(true);
    } else {
        throw new Error("Expected multimodal array content on last user message");
    }
});

test("buildAgentSystemPrompt injects real channel/model/size context and blocks tool calls on pure Q&A", () => {
    const config = {
        ...defaultConfig,
        channels: [
            { id: "c1", name: "主渠道", baseUrl: "https://a.test", apiKey: "k1", apiFormat: "openai" as const, models: [{ name: "gpt-5.5", capability: "text" as const }] },
            { id: "c2", name: "生图渠道", baseUrl: "https://b.test", apiKey: "k2", apiFormat: "gemini" as const, models: [{ name: "gemini-3-pro-image", capability: "image" as const }] },
        ],
        model: "c1::gpt-5.5",
        textModel: "c1::gpt-5.5",
        imageModel: "c2::gemini-3-pro-image",
        size: "2048x2048",
        quality: "high",
    };

    const prompt = buildAgentSystemPrompt(config, "请保持专业语气");
    expect(prompt).toContain("严禁调用 generate_image 或 edit_image");
    expect(prompt).toContain("gpt-5.5（主渠道）");
    expect(prompt).toContain("gemini-3-pro-image（生图渠道）");
    expect(prompt).toContain("默认出图尺寸：2048x2048");
    expect(prompt).toContain("默认画质：high");
    expect(prompt).toContain("请保持专业语气");
    expect(prompt).not.toContain("1080x1620");
});

test("parseGeminiToolResponse keeps thought parts out of final content", () => {
    const parsed = parseGeminiToolResponse({
        candidates: [
            {
                content: {
                    parts: [
                        { thought: true, text: "internal reasoning step" },
                        { text: "默认出图尺寸是 2048x2048。" },
                    ],
                },
            },
        ],
    });
    expect(parsed.thinking).toBe("internal reasoning step");
    expect(parsed.content).toBe("默认出图尺寸是 2048x2048。");
});

test("isAgentModelReady rejects empty imageModel or channel missing apiKey", () => {
    expect(isAgentModelReady(defaultConfig, "")).toBe(false);
    expect(isAgentModelReady(defaultConfig, defaultConfig.imageModel)).toBe(false);
    const configured = {
        ...defaultConfig,
        channels: defaultConfig.channels.map((ch) => ({ ...ch, apiKey: "sk-test" })),
    };
    expect(isAgentModelReady(configured, configured.imageModel)).toBe(true);
});
