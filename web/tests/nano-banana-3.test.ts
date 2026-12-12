import { afterEach, expect, mock, spyOn, test } from "bun:test";
import axios from "axios";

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

const { supportsImageEditModel, supportsSuperResolveScale } = await import("../src/lib/canvas/image-edit-preferences");
const { supportsTransparentBackground } = await import("../src/lib/image-model-capabilities");
const {
    adaptMediaSizeToModel,
    computeMediaSize,
    inferMediaRatio,
    inferMediaScale,
    mediaRatioOptionsForModel,
    mediaScaleOptionsForModel,
    supportsGeminiImageSize,
} = await import("../src/lib/media-size");
const { buildGeminiImageGenerationConfig, requestGeneration } = await import("../src/services/api/image");
const { defaultConfig } = await import("../src/stores/use-config-store");

afterEach(() => {
    mock.restore();
    memoryStorage.clear();
});

test("gemini-nano-banana-3 supports 1K/2K/4K, extended ratios, transparent background, and super-resolve", () => {
    expect(supportsGeminiImageSize("relay::gemini-nano-banana-3")).toBe(true);
    expect(supportsGeminiImageSize("ch-3.1::nano-banana")).toBe(false);
    expect(mediaScaleOptionsForModel("relay::gemini-nano-banana-3", "openai")).toEqual(["1k", "2k", "4k", "auto"]);
    expect(mediaScaleOptionsForModel("gemini::gemini-nano-banana-3", "gemini")).toEqual(["1k", "2k", "4k", "auto"]);

    const banana3Ratios = mediaRatioOptionsForModel("relay::gemini-nano-banana-3", "openai").map((item) => item.value);
    expect(banana3Ratios).toContain("4:5");
    expect(banana3Ratios).toContain("5:4");
    expect(banana3Ratios).toContain("1:4");
    expect(banana3Ratios).toContain("4:1");
    expect(banana3Ratios).toContain("1:8");
    expect(banana3Ratios).toContain("8:1");
    expect(banana3Ratios).not.toContain("9:21");

    // 通用模型不被 Gemini 极端画幅污染，切回时自动收敛
    const gptRatios = mediaRatioOptionsForModel("default::gpt-image-2", "openai").map((item) => item.value);
    expect(gptRatios).not.toContain("1:4");
    expect(gptRatios).not.toContain("8:1");
    expect(adaptMediaSizeToModel(computeMediaSize("2k", "1:4"), "default::gpt-image-2", "openai")).toBe("1152x2688");

    expect(supportsTransparentBackground("relay::gemini-nano-banana-3")).toBe(true);
    expect(supportsTransparentBackground("gemini::gemini-3.1-flash-image")).toBe(false);

    const config = {
        ...defaultConfig,
        channels: [
            {
                id: "relay",
                name: "Relay",
                baseUrl: "https://relay.invalid",
                apiKey: "sk-test",
                apiFormat: "openai" as const,
                models: [{ name: "gemini-nano-banana-3", capability: "image" as const }],
            },
        ],
    };
    expect(supportsSuperResolveScale(config, "relay::gemini-nano-banana-3", "2k")).toBe(true);
    expect(supportsSuperResolveScale(config, "relay::gemini-nano-banana-3", "4k")).toBe(true);
    expect(supportsImageEditModel(config, "relay::gemini-nano-banana-3", "superResolve")).toBe(true);
});

test("buildGeminiImageGenerationConfig supports 1K/2K/4K, 1:4/1:8 ratios, and TRANSPARENT background for nano-banana-3", () => {
    const nativeConfig = {
        ...defaultConfig,
        apiFormat: "gemini" as const,
        model: "gemini-nano-banana-3",
        size: computeMediaSize("4k", "1:4"),
        quality: "4k",
        background: "transparent",
    };
    expect(buildGeminiImageGenerationConfig(nativeConfig, ["IMAGE"])).toEqual({
        responseModalities: ["IMAGE"],
        imageConfig: {
            aspectRatio: "1:4",
            imageSize: "4K",
            background: "TRANSPARENT",
        },
    });

    // 不支持透明底的 Gemini 模型不会发送 imageConfig.background
    const nonTransparentConfig = {
        ...nativeConfig,
        model: "gemini-3.1-flash-image",
    };
    expect(buildGeminiImageGenerationConfig(nonTransparentConfig, ["IMAGE"])).toEqual({
        responseModalities: ["IMAGE"],
        imageConfig: {
            aspectRatio: "1:4",
            imageSize: "4K",
        },
    });

    // 基础 Gemini 模型（仅 1K）不发送超宽 1:4 与 imageSize，收敛到支持的 9:16
    expect(
        buildGeminiImageGenerationConfig(
            { ...nativeConfig, model: "gemini-2.5-flash-image", size: computeMediaSize("1k", "1:4") },
            ["IMAGE"],
        ),
    ).toEqual({
        responseModalities: ["IMAGE"],
        imageConfig: {
            aspectRatio: "9:16",
        },
    });

    // 手输小尺寸与超细长 1K 图不会误发 "512" 或因长边误判为 2K/4K
    expect(inferMediaScale("528x2112")).toBe("1k");
    expect(inferMediaScale("384x3088")).toBe("1k");
    expect(
        buildGeminiImageGenerationConfig(
            { ...nativeConfig, size: "512x512", background: "" },
            ["IMAGE"],
        ),
    ).toEqual({
        responseModalities: ["IMAGE"],
        imageConfig: {
            aspectRatio: "1:1",
            imageSize: "1K",
        },
    });

    // 非 Gemini 模型做比例推断时按自身支持表收敛，不会算出 1:4 触发像素上限报错
    const gptRatioOptions = mediaRatioOptionsForModel("default::gpt-image-2", "openai");
    expect(inferMediaRatio("400x1600", "1:1", gptRatioOptions)).toBe("9:21");
});

test("OpenAI relay requestGeneration sends aspect_ratio, image_size, and transparent background for gemini-nano-banana-3 without 3:1 pixel rejection", async () => {
    const postSpy = spyOn(axios, "post").mockResolvedValueOnce({
        data: { data: [{ b64_json: "QUJDRA==" }] },
    } as never);

    const config = {
        ...defaultConfig,
        baseUrl: "https://relay-nb3.invalid",
        apiKey: "sk-test",
        apiFormat: "openai" as const,
        model: "relay::gemini-nano-banana-3",
        imageModel: "relay::gemini-nano-banana-3",
        size: computeMediaSize("4k", "1:8"),
        quality: "4k",
        background: "transparent",
        count: "1",
        channels: [
            {
                id: "relay",
                name: "Relay",
                baseUrl: "https://relay-nb3.invalid",
                apiKey: "sk-test",
                apiFormat: "openai" as const,
                models: [{ name: "gemini-nano-banana-3", capability: "image" as const }],
            },
        ],
    };

    const images = await requestGeneration(config, "die-cut sticker of a crystal");
    expect(images).toHaveLength(1);
    const body = postSpy.mock.calls[0][1] as Record<string, unknown>;
    expect(body.model).toBe("gemini-nano-banana-3");
    expect(body.aspect_ratio).toBe("1:8");
    expect(body.image_size).toBe("4K");
    expect(body.background).toBe("transparent");
    expect(body.quality).toBeUndefined();
    expect(body.size).toBeUndefined();
});
