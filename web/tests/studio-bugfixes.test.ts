import { afterEach, expect, mock, spyOn, test } from "bun:test";
import axios from "axios";

// i18n 与 localStorage 依赖浏览器全局对象，需在加载被测模块前打桩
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

const { ECOM_STYLES } = await import("../src/constant/ecom/styles");
const { composeFramedProduct } = await import("../src/lib/ecom/frame-compose");
const { buildEcomPrompt } = await import("../src/lib/ecom/prompt-builder");
const { decodeBase64Bytes, toImageDataUrl } = await import("../src/lib/image-mime");
const { localForageStorage } = await import("../src/lib/localforage-storage");
const { deleteAdjacentLabel } = await import("../src/pages/studio/components/prompt-mention-textarea");
const { requestEcomImage } = await import("../src/services/api/ecom-image");
const {
    beginStudioGenerate,
    cancelStudioGenerate,
    finishStudioGenerate,
    persistentStudioStorageKeys,
    useEcomStudioStore,
} = await import("../src/stores/studio/use-ecom-studio-store");
const { defaultConfig } = await import("../src/stores/use-config-store");

afterEach(() => {
    mock.restore();
    memoryStorage.clear();
});

test("persistentStudioStorageKeys reads result storageKeys from persisted localForage record", async () => {
    const spy = spyOn(localForageStorage, "getItem").mockResolvedValue(
        JSON.stringify({
            state: {
                results: [
                    { id: "r1", storageKey: "image:studio-1", dataUrl: "" },
                    { id: "r2", storageKey: "image:studio-2", dataUrl: "" },
                    { id: "r3", storageKey: "video:ignore", dataUrl: "" },
                ],
            },
            version: 5,
        }),
    );

    const keys = await persistentStudioStorageKeys();
    expect(spy).toHaveBeenCalledWith("ecom-studio-settings");
    expect([...keys].sort()).toEqual(["image:studio-1", "image:studio-2"]);
});

test("product and free entries isolate output params, concurrent runs, errors, and cancellations while sharing results", () => {
    const store = useEcomStudioStore.getState();
    store.clearResults();

    // 1. 两个入口的输出参数完全隔离
    store.setRatio("3:4", "product");
    store.setScale("4k", "product");
    store.setCount(2, "product");
    store.setModel("ch::product-model", "product");

    store.setRatio("16:9", "free");
    store.setScale("1k", "free");
    store.setCount(3, "free");
    store.setModel("ch::free-model", "free");

    const outputs = useEcomStudioStore.getState().outputByEntry;
    expect(outputs.product).toEqual({ ratio: "3:4", scale: "4k", count: 2, model: "ch::product-model" });
    expect(outputs.free).toEqual({ ratio: "16:9", scale: "1k", count: 3, model: "ch::free-model" });

    // 2. 两个入口可同时处于生成态，交替落库到共用结果墙且各自追踪 deliveredIds
    store.beginRun("product", { count: 2, ratio: "3:4" });
    store.beginRun("free", { count: 3, ratio: "16:9" });
    expect(useEcomStudioStore.getState().runs.product.generating).toBe(true);
    expect(useEcomStudioStore.getState().runs.free.generating).toBe(true);

    const makeResult = (id: string, mode: "product" | "text") => ({
        id,
        dataUrl: `blob:${id}`,
        width: 1024,
        height: 1024,
        bytes: 10,
        mimeType: "image/png",
        prompt: "p",
        mode,
        label: id,
        ratio: mode === "product" ? "3:4" : "16:9",
        requestSize: "1024x1024",
        createdAt: "2026-01-01T00:00:00.000Z",
    });

    store.deliverResult("product", makeResult("p1", "product"));
    store.deliverResult("free", makeResult("f1", "text"));
    store.deliverResult("product", makeResult("p2", "product"));

    const stateAfterDeliver = useEcomStudioStore.getState();
    expect(stateAfterDeliver.results.map((r) => r.id)).toEqual(["p2", "f1", "p1"]);
    expect(stateAfterDeliver.runs.product.deliveredIds).toEqual(["p2", "p1"]);
    expect(stateAfterDeliver.runs.free.deliveredIds).toEqual(["f1"]);

    // 中途删图只从对应入口的 deliveredIds 移除，不干扰另一入口
    store.removeResult("p1");
    expect(useEcomStudioStore.getState().runs.product.deliveredIds).toEqual(["p2"]);
    expect(useEcomStudioStore.getState().runs.free.deliveredIds).toEqual(["f1"]);

    // 3. 报错与提示按入口隔离
    store.setRunError("product", "产品图失败");
    store.setRunNotice("free", "透明底未生效");
    expect(useEcomStudioStore.getState().runs.product.error).toBe("产品图失败");
    expect(useEcomStudioStore.getState().runs.free.error).toBeUndefined();
    expect(useEcomStudioStore.getState().runs.free.notice).toBe("透明底未生效");
    expect(useEcomStudioStore.getState().runs.product.notice).toBeUndefined();

    // 4. 取消句柄按入口隔离：取消 free 不影响 product
    const productCtrl = beginStudioGenerate("product");
    const freeCtrl = beginStudioGenerate("free");
    cancelStudioGenerate("free");
    expect(freeCtrl.signal.aborted).toBe(true);
    expect(productCtrl.signal.aborted).toBe(false);
    cancelStudioGenerate("product");
    expect(productCtrl.signal.aborted).toBe(true);
    finishStudioGenerate("product", productCtrl);
    finishStudioGenerate("free", freeCtrl);

    // 清空与收尾
    store.clearResults();
    expect(useEcomStudioStore.getState().runs.product.deliveredIds).toEqual([]);
    expect(useEcomStudioStore.getState().runs.free.deliveredIds).toEqual([]);
    store.endRun("product");
    store.endRun("free");
    expect(useEcomStudioStore.getState().runs.product.generating).toBe(false);
    expect(useEcomStudioStore.getState().runs.free.generating).toBe(false);
});

test("deleteAdjacentLabel removes adjacent label with optional single space but never crosses newlines", () => {
    const labels = ["图片1", "图片2"];
    // 紧贴标签末尾
    expect(deleteAdjacentLabel("把 图片1", 5, "backward", labels)).toEqual({ value: "把 ", caret: 2 });
    // 标签后紧跟一个空格
    expect(deleteAdjacentLabel("图片1 ", 4, "backward", labels)).toEqual({ value: "", caret: 0 });
    // 隔着换行按退格：不应误删前面的标签
    expect(deleteAdjacentLabel("图片1\n", 4, "backward", labels)).toBeNull();
    // 隔着多个空格按退格：不应误删前面的标签
    expect(deleteAdjacentLabel("图片1   ", 6, "backward", labels)).toBeNull();
});

test("composeFramedProduct degrades to null instead of throwing when canvas/image fails", async () => {
    const result = await composeFramedProduct({
        source: "data:image/png;base64,invalid",
        box: { cx: 50, cy: 50, w: 60 },
        ratio: "1:1",
    });
    expect(result).toBeNull();
});

test("buildEcomPrompt drops conflicting [Composition] and tightens [Scale]/[Scene] when large framing is locked", () => {
    const style = ECOM_STYLES[0];
    const base = {
        analysis: { category: "mini-keyboard" as const, subject: "three-key macro pad" },
        style,
        angle: "three-quarter" as const,
        palette: style.palettes[0],
        frameRatio: "1:1",
    };

    // 默认自动构图：保留配方自带的 [Composition]
    const autoPrompt = buildEcomPrompt(base);
    expect(autoPrompt).toContain("[Composition]");
    expect(autoPrompt).not.toContain("[Framing]");

    // 手动 76% 大占比构图：移除冲突的 [Composition]，并强化近景不拉远约束
    const lockedPrompt = buildEcomPrompt({
        ...base,
        subjectScale: "large",
        subjectBox: { cx: 50, cy: 50, w: 76 },
        framingLocked: true,
    });
    expect(lockedPrompt).toContain("[Framing]");
    expect(lockedPrompt).toContain("76%");
    expect(lockedPrompt).toContain("12% margin on the left");
    expect(lockedPrompt).toContain("tight hero close-up");
    expect(lockedPrompt).not.toContain("[Composition]");
    expect(lockedPrompt).toContain("NEVER zoom out, shrink or shift the product");

    // 60% 偏左下构图：同样禁止 [Scale] 催促拉远塞道具，并明确四边留白与展示台裁边不抬高产品
    const mediumOffCenterPrompt = buildEcomPrompt({
        ...base,
        subjectScale: "medium",
        subjectBox: { cx: 45, cy: 61, w: 60 },
        framingLocked: true,
        frameRect: { left: 15, top: 26, width: 60, height: 68 },
        showRiser: true,
    });
    expect(mediumOffCenterPrompt).toContain("left margin ~15%, right margin ~25%, top margin ~26%, bottom margin ~6%");
    expect(mediumOffCenterPrompt).toContain("low near the bottom edge, left of centre");
    expect(mediumOffCenterPrompt).toContain("NEVER zoom out, shrink or shift the product");
    expect(mediumOffCenterPrompt).toContain("crop the lower portion of the riser at the frame border");
    expect(mediumOffCenterPrompt).toContain("in-place background replacement");
    // 未提供机位时，保角模式从产品像素推断统一单机位透视
    expect(lockedPrompt).toContain("exact same single camera");
    expect(lockedPrompt).toContain("mismatched perspective between product and scene");
    expect(lockedPrompt).not.toContain("eye-level horizon line");

    // 45° 俯视保角：下发单一俯拍几何约束并压制配方里的平视背墙/显示器/薄圆盘
    const high45Prompt = buildEcomPrompt({
        ...base,
        analysis: { ...base.analysis, angle: "high-45", angleConfidence: 0.9 },
        showRiser: true,
    });
    expect(high45Prompt).toContain("high 35–45° downward angle");
    expect(high45Prompt).toContain("never draw a horizontal table-wall seam");
    expect(high45Prompt).toContain("Camera perspective outranks distant eye-level background props");
    expect(high45Prompt).toContain("broad top face in steep perspective");
    expect(high45Prompt).toContain("eye-level horizon line");

    // 正面平视保角：不下发俯拍压制，保留平视空间关系
    const eyeLevelPrompt = buildEcomPrompt({
        ...base,
        analysis: { ...base.analysis, angle: "front-eye", angleConfidence: 0.9 },
    });
    expect(eyeLevelPrompt).toContain("straight-on eye-level view");
    expect(eyeLevelPrompt).not.toContain("eye-level horizon line");
    expect(eyeLevelPrompt).not.toContain("Camera perspective outranks distant eye-level background props");

    // 换角模式同样约束场景与目标机位一致，且多张参考图时完整声明每一张的角色
    const changedPrompt = buildEcomPrompt({
        ...base,
        anglePolicy: "change",
        angle: "high-45",
        withReferenceImage: true,
        referenceImageCount: 3,
    });
    expect(changedPrompt).toContain("this exact same camera angle and perspective");
    expect(changedPrompt).toContain("eye-level horizon line");
    expect(changedPrompt).toContain("图片2, 图片3, 图片4 = environment reference only, never use them as the subject.");

    // 自动构图 + 保角：在 [Composition] 内声明相机高度以 [Camera] 为准，防止自建配方/参考图反压透视
    expect(autoPrompt).toContain("Follow [Camera] for camera height, elevation and horizon");
});

test("setRatio adapts preset subjectBox width when switching to wide aspect ratios", () => {
    const store = useEcomStudioStore.getState();
    store.setRatio("1:1", "product");
    store.setSubjectScale("large");
    expect(useEcomStudioStore.getState().subjectBox?.w).toBe(78);

    // 切到 16:9：未手拖的档位框应自动收紧到宽幅上限 66%，胶囊与实际合成保持一致
    store.setRatio("16:9", "product");
    expect(useEcomStudioStore.getState().subjectBox?.w).toBe(66);

    // 手动拖偏后的自由框切比例不被粗暴重置中心点
    store.setSubjectBox({ cx: 36, cy: 62, w: 54 });
    store.setRatio("3:4", "product");
    expect(useEcomStudioStore.getState().subjectBox).toEqual({ cx: 36, cy: 62, w: 54 });
});

test("requestEcomImage sends imageConfig and proper headers for official Gemini channel", async () => {
    const postSpy = spyOn(axios, "post").mockResolvedValue({
        data: {
            candidates: [
                {
                    content: {
                        parts: [{ inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } }],
                    },
                },
            ],
        },
    } as never);

    const config = {
        ...defaultConfig,
        apiFormat: "gemini" as const,
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "AIza-test-key",
        model: "gemini-ch::gemini-3-pro-image-preview",
        quality: "1k",
        size: "1536x864",
        count: "1",
        channels: [
            {
                id: "gemini-ch",
                name: "Gemini",
                baseUrl: "https://generativelanguage.googleapis.com",
                apiKey: "AIza-test-key",
                apiFormat: "gemini" as const,
                models: [{ name: "gemini-3-pro-image-preview", capability: "image" as const }],
            },
        ],
    };

    const res = await requestEcomImage(config, "a clean photo", []);
    expect(res.endpoint).toBe("gemini");
    expect(res.images).toHaveLength(1);
    expect(postSpy).toHaveBeenCalledTimes(1);

    const [url, body, opts] = postSpy.mock.calls[0] as [string, Record<string, unknown>, { headers?: Record<string, string> }];
    expect(url).toContain("https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image-preview:generateContent");
    // 官方 Gemini 不能发 Authorization: Bearer
    expect(opts.headers?.Authorization).toBeUndefined();
    expect(opts.headers?.["x-goog-api-key"]).toBe("AIza-test-key");
    // 必须携带比例与 1K 分辨率（不能被全局默认 quality: high 覆盖成 4K，也不能丢失 imageConfig）
    expect(body.generationConfig).toEqual({
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { aspectRatio: "16:9", imageSize: "1K" },
    });
});

test("requestEcomImage adapts URL and Express Mode auth for Vertex AI channel", async () => {
    const postSpy = spyOn(axios, "post").mockResolvedValue({
        data: {
            candidates: [
                {
                    content: {
                        parts: [{ inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } }],
                    },
                },
            ],
        },
    } as never);

    const config = {
        ...defaultConfig,
        apiFormat: "vertex" as const,
        baseUrl: "https://aiplatform.googleapis.com/v1",
        apiKey: "AQ.vertex-express-key",
        model: "vertex-ch::gemini-3.1-flash-image",
        quality: "2k",
        size: "1536x2048",
        count: "1",
        channels: [
            {
                id: "vertex-ch",
                name: "Vertex",
                baseUrl: "https://aiplatform.googleapis.com/v1",
                apiKey: "AQ.vertex-express-key",
                apiFormat: "vertex" as const,
                models: [{ name: "gemini-3.1-flash-image", capability: "image" as const }],
            },
        ],
    };

    const res = await requestEcomImage(config, "studio shot", []);
    expect(res.endpoint).toBe("gemini");
    expect(res.images).toHaveLength(1);

    const [url, body, opts] = postSpy.mock.calls[0] as [string, Record<string, unknown>, { headers?: Record<string, string> }];
    expect(url).toContain("https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-flash-image:generateContent?key=AQ.vertex-express-key");
    expect(opts.headers?.Authorization).toBeUndefined();
    expect(opts.headers?.["x-goog-api-key"]).toBeUndefined();
    expect(body.generationConfig).toEqual({
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { aspectRatio: "3:4", imageSize: "2K" },
    });
});

test("requestEcomImage surfaces onImage persistence failure instead of swallowing it silently", async () => {
    spyOn(axios, "post").mockResolvedValue({
        data: {
            candidates: [
                {
                    content: {
                        parts: [{ inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } }],
                    },
                },
            ],
        },
    } as never);

    const config = {
        ...defaultConfig,
        apiFormat: "gemini" as const,
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "AIza-test-key",
        model: "gemini-ch::gemini-3-pro-image-preview",
        quality: "1k",
        size: "1024x1024",
        count: "1",
        channels: [
            {
                id: "gemini-ch",
                name: "Gemini",
                baseUrl: "https://generativelanguage.googleapis.com",
                apiKey: "AIza-test-key",
                apiFormat: "gemini" as const,
                models: [{ name: "gemini-3-pro-image-preview", capability: "image" as const }],
            },
        ],
    };

    await expect(
        requestEcomImage(config, "prompt", [], {
            onImage: async () => {
                throw new Error("IndexedDB quota exceeded");
            },
        }),
    ).rejects.toThrow("IndexedDB quota exceeded");
});

test("toImageDataUrl and decodeBase64Bytes handle URL-safe, wrapped, padded, and URL payloads without atob errors", () => {
    // 含 URL-safe 字符（- / _）、换行空白与缺少 = 填充
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xfb, 0xff]);
    const standard = btoa(String.fromCharCode(...pngBytes));
    const urlSafe = standard.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const messy = `${urlSafe.slice(0, 6)}\r\n ${urlSafe.slice(6)}`;

    const normalized = toImageDataUrl(messy, "image/png");
    expect(normalized).toBe(`data:image/png;base64,${standard}`);
    expect(Array.from(decodeBase64Bytes(normalized))).toEqual(Array.from(pngBytes));

    // 中转站把完整 data URL 塞进 inlineData.data 时不再二次拼接
    const alreadyWrapped = toImageDataUrl(`data:image/png;base64,${messy}`, "image/png");
    expect(alreadyWrapped).toBe(`data:image/png;base64,${standard}`);
    expect(Array.from(decodeBase64Bytes(`data:image/png;base64,${alreadyWrapped}`))).toEqual(Array.from(pngBytes));

    // 中转站把直链 URL 塞进 inlineData.data / b64_json 时原样返回，不再误拼成 data: 触发 atob 报错
    expect(toImageDataUrl("https://cdn.example.com/out.png", "image/png")).toBe("https://cdn.example.com/out.png");
});

test("requestEcomImage prefers final non-thought Gemini images and surfaces safety/refusal reasons directly", async () => {
    const postSpy = spyOn(axios, "post").mockResolvedValueOnce({
        data: {
            candidates: [
                {
                    content: {
                        parts: [
                            { thought: true, inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } },
                            { inlineData: { mimeType: "image/png", data: "QUJDRA==" } },
                        ],
                    },
                },
            ],
        },
    } as never);

    const config = {
        ...defaultConfig,
        apiFormat: "gemini" as const,
        baseUrl: "https://gemini-thought-test.invalid",
        apiKey: "AIza-test-key",
        model: "gemini-thought-ch::gemini-3.1-flash-image",
        quality: "2k",
        size: "1536x2048",
        count: "1",
        channels: [
            {
                id: "gemini-thought-ch",
                name: "Gemini",
                baseUrl: "https://gemini-thought-test.invalid",
                apiKey: "AIza-test-key",
                apiFormat: "gemini" as const,
                models: [{ name: "gemini-3.1-flash-image", capability: "image" as const }],
            },
        ],
    };

    const res = await requestEcomImage(config, "portrait", []);
    // 跳过 thought: true 草稿图，只返回正式成图
    expect(res.images).toHaveLength(1);
    expect(res.images[0].dataUrl).toBe("data:image/png;base64,QUJDRA==");

    // 官方 Gemini 安全拦截返回无图时直接抛出真实原因，不再回退撞 OpenAI 端点（使用独立渠道避免串行节流拖慢单测）
    const safetyConfig = {
        ...config,
        baseUrl: "https://gemini-safety-test.invalid",
        model: "gemini-safety-ch::gemini-3.1-flash-image",
        channels: [
            {
                id: "gemini-safety-ch",
                name: "Gemini Safety",
                baseUrl: "https://gemini-safety-test.invalid",
                apiKey: "AIza-test-key",
                apiFormat: "gemini" as const,
                models: [{ name: "gemini-3.1-flash-image", capability: "image" as const }],
            },
        ],
    };
    postSpy.mockResolvedValueOnce({
        data: {
            promptFeedback: { blockReason: "SAFETY" },
            candidates: [{ finishReason: "SAFETY", content: { parts: [{ text: "Blocked by safety policy" }] } }],
        },
    } as never);
    await expect(requestEcomImage(safetyConfig, "blocked prompt", [])).rejects.toThrow("blockReason: SAFETY");
    expect(postSpy).toHaveBeenCalledTimes(2);
});
