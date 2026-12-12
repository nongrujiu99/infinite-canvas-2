export const mediaScaleOptions = ["1k", "2k", "4k", "auto"] as const;
export const mediaRatioOptions = [
    { value: "1:1", width: 1, height: 1 },
    { value: "2:3", width: 2, height: 3 },
    { value: "3:2", width: 3, height: 2 },
    { value: "4:3", width: 4, height: 3 },
    { value: "3:4", width: 3, height: 4 },
    { value: "4:5", width: 4, height: 5 },
    { value: "5:4", width: 5, height: 4 },
    { value: "16:9", width: 16, height: 9 },
    { value: "9:16", width: 9, height: 16 },
    { value: "21:9", width: 21, height: 9 },
    { value: "9:21", width: 9, height: 21 },
    { value: "1:4", width: 1, height: 4 },
    { value: "4:1", width: 4, height: 1 },
    { value: "1:8", width: 1, height: 8 },
    { value: "8:1", width: 8, height: 1 },
    { value: "auto", width: 0, height: 0 },
] as const;

const defaultRatioValues = new Set(["1:1", "2:3", "3:2", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21", "auto"]);
const geminiBaseRatioValues = new Set(["1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4", "16:9", "9:16", "21:9", "auto"]);
const geminiExtendedRatioValues = new Set(["1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4", "16:9", "9:16", "21:9", "1:4", "4:1", "1:8", "8:1", "auto"]);

function isGeminiLikeFormat(apiFormat: string) {
    return apiFormat === "gemini" || apiFormat === "vertex";
}

function modelBareName(model: string) {
    return model.split("::").pop()?.toLowerCase() || "";
}

export function usesAspectRatioImageParams(model: string, apiFormat: string) {
    const name = modelBareName(model);
    return isGeminiLikeFormat(apiFormat) || name.includes("nano-banana") || (name.includes("gemini") && name.includes("image"));
}

export function supportsGeminiImageSize(model: string) {
    const name = modelBareName(model);
    return (
        name.includes("gemini-3") ||
        name.includes("gemini-4") ||
        name.includes("3.1") ||
        name.includes("3-pro") ||
        name.includes("nano-banana-2") ||
        name.includes("nano-banana-3") ||
        name.includes("nano-banana-pro")
    );
}

export function mediaScaleOptionsForModel(model: string, apiFormat: string) {
    return usesAspectRatioImageParams(model, apiFormat) && !supportsGeminiImageSize(model) ? (["1k", "auto"] as const) : mediaScaleOptions;
}

export function mediaRatioOptionsForModel(model: string, apiFormat: string) {
    if (!usesAspectRatioImageParams(model, apiFormat)) {
        return mediaRatioOptions.filter((item) => defaultRatioValues.has(item.value));
    }
    const allowed = supportsGeminiImageSize(model) ? geminiExtendedRatioValues : geminiBaseRatioValues;
    return mediaRatioOptions.filter((item) => allowed.has(item.value));
}

export function adaptMediaSizeToModel(size: string, model: string, apiFormat: string) {
    const options = mediaRatioOptionsForModel(model, apiFormat);
    const scaleOptions = mediaScaleOptionsForModel(model, apiFormat);
    const ratio = inferMediaRatio(size || "auto");
    const scale = inferMediaScale(size || "auto");
    if (ratio === "auto" && scale === "auto") return "auto";
    const nextScale = scaleOptions.some((option) => option === scale) ? scale : "1k";
    if (options.some((item) => item.value === ratio)) return computeMediaSize(nextScale, ratio === "auto" ? "1:1" : ratio);
    const current = parseAspectRatio(ratio);
    if (!current) return "auto";
    const closest = options
        .filter((item) => item.value !== "auto")
        .reduce((best, item) => Math.abs(item.width / item.height - current.width / current.height) < Math.abs(best.width / best.height - current.width / current.height) ? item : best);
    return computeMediaSize(nextScale, closest.value);
}

export const imageSizePresets: Record<string, Record<string, string>> = {
    "1k": { "1:1": "1024x1024", "2:3": "1024x1536", "3:2": "1536x1024", "4:3": "1024x768", "3:4": "768x1024", "4:5": "896x1120", "5:4": "1120x896", "16:9": "1536x864", "9:16": "864x1536", "21:9": "2016x864", "9:21": "864x2016", "1:4": "512x2048", "4:1": "2048x512", "1:8": "384x3072", "8:1": "3072x384" },
    "2k": { "1:1": "2048x2048", "2:3": "1360x2048", "3:2": "2048x1360", "4:3": "2048x1536", "3:4": "1536x2048", "4:5": "1792x2240", "5:4": "2240x1792", "16:9": "2048x1152", "9:16": "1152x2048", "21:9": "2688x1152", "9:21": "1152x2688", "1:4": "1024x4096", "4:1": "4096x1024", "1:8": "768x6144", "8:1": "6144x768" },
    "4k": { "1:1": "2880x2880", "2:3": "2336x3520", "3:2": "3520x2336", "4:3": "3312x2480", "3:4": "2480x3312", "4:5": "2560x3200", "5:4": "3200x2560", "16:9": "3840x2160", "9:16": "2160x3840", "21:9": "3840x1648", "9:21": "1648x3840", "1:4": "1536x6144", "4:1": "6144x1536", "1:8": "1024x8192", "8:1": "8192x1024" },
};

export function parsePixelSize(value: string) {
    const match = String(value || "").match(/^(\d+)x(\d+)$/i);
    if (!match) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
}

export function parseAspectRatio(value: string) {
    const match = String(value || "").match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!width || !height) return null;
    return { width, height };
}

export const videoRatioOptions = [
    { value: "1:1", width: 1, height: 1 },
    { value: "3:4", width: 3, height: 4 },
    { value: "4:3", width: 4, height: 3 },
    { value: "16:9", width: 16, height: 9 },
    { value: "9:16", width: 9, height: 16 },
    { value: "21:9", width: 21, height: 9 },
    { value: "auto", width: 0, height: 0 },
] as const;

export const VIDEO_SECONDS_MIN = 4;
export const VIDEO_SECONDS_MAX = 30;

export type VideoSecondsSpec = { min: number; max: number; step: number | null; values?: number[] };

export function videoSecondsSpecForModel(model: string): VideoSecondsSpec {
    const name = model.split("::").pop()?.toLowerCase() || "";
    if (name.includes("sora-2")) return { min: 4, max: 12, step: null, values: [4, 8, 12] };
    if (name.includes("veo-2")) return { min: 5, max: 8, step: 1 };
    if (name.includes("veo")) return { min: 4, max: 8, step: null, values: [4, 6, 8] };
    if (name.includes("grok-imagine-video")) return { min: 1, max: 15, step: 1 };
    if (name.includes("seedance-2-5") || name.includes("seedance-2.5")) return { min: 4, max: 30, step: 1 };
    if (name.includes("seedance-2")) return { min: 4, max: 15, step: 1 };
    if (name.includes("seedance-1")) return { min: 2, max: 12, step: 1 };
    return { min: VIDEO_SECONDS_MIN, max: VIDEO_SECONDS_MAX, step: 1 };
}

export function adaptVideoSecondsToModel(value: string, model: string) {
    const spec = videoSecondsSpecForModel(model);
    const seconds = Math.max(spec.min, Math.min(spec.max, Math.floor(Number(value) || 6)));
    if (!spec.values?.length) return String(seconds);
    return String(spec.values.reduce((closest, option) => Math.abs(option - seconds) < Math.abs(closest - seconds) ? option : closest));
}

export function normalizeMediaScale(value: string | undefined) {
    const scale = String(value || "").trim().toLowerCase();
    if (scale === "2k" || scale === "2048") return "2k";
    if (scale === "4k" || scale === "3840") return "4k";
    if (scale === "auto") return "auto";
    if (mediaScaleOptions.includes(scale as (typeof mediaScaleOptions)[number])) return scale;
    return "1k";
}

export function inferMediaScale(size: string, storedScale?: string) {
    if (storedScale) return normalizeMediaScale(storedScale);
    if (!size || size === "auto") return "auto";
    if (parseAspectRatio(size)) return "auto";
    const pixels = parsePixelSize(size);
    if (!pixels) return "auto";
    const presetScale = Object.keys(imageSizePresets).find((scale) => Object.values(imageSizePresets[scale]).includes(`${pixels.width}x${pixels.height}`));
    if (presetScale) return presetScale;
    // 用等价边长（面积开方）而非长边判断档位，避免 1:4 / 1:8 等超细长比例的 1K 图因长边超 1536 被误判成 2K/4K
    const equivalentEdge = Math.sqrt(pixels.width * pixels.height);
    if (equivalentEdge >= 2500) return "4k";
    if (equivalentEdge >= 1500) return "2k";
    return "1k";
}

export function inferMediaRatio(size: string, fallback = "1:1", options: ReadonlyArray<{ value: string; width: number; height: number }> = mediaRatioOptions) {
    if (!size || size === "auto") return "auto";
    if (options.some((item) => item.value === size)) return size;
    const pixels = parsePixelSize(size) || parseAspectRatio(size);
    if (!pixels) return fallback;
    const target = pixels.width / pixels.height;
    const candidates = options.filter((item) => item.value !== "auto");
    if (!candidates.length) return fallback;
    return candidates.reduce((best, item) => {
        const current = item.width / item.height;
        const bestOption = candidates.find((option) => option.value === best);
        const bestRatio = (bestOption?.width || 1) / Math.max(1, bestOption?.height || 1);
        return Math.abs(current - target) < Math.abs(bestRatio - target) ? item.value : best;
    }, candidates.some((item) => item.value === fallback) ? fallback : candidates[0].value);
}

export function computeMediaSize(scale: string, ratio: string) {
    if (ratio === "auto" || !ratio) return "auto";
    const normalizedScale = normalizeMediaScale(scale);
    if (normalizedScale === "auto") return ratio;
    return imageSizePresets[normalizedScale][ratio];
}

export function readMediaDimensions(size: string, scale: string, ratio: string) {
    const pixels = parsePixelSize(size);
    if (pixels) return pixels;
    const computed = computeMediaSize(scale === "auto" ? "1k" : scale, ratio === "auto" ? "1:1" : ratio);
    return parsePixelSize(computed) || { width: 0, height: 0 };
}

export function clampVideoSeconds(value: string) {
    const seconds = Math.floor(Number(value) || 6);
    return String(Math.max(VIDEO_SECONDS_MIN, Math.min(VIDEO_SECONDS_MAX, seconds)));
}

export function parseVideoResolution(value: string | undefined) {
    const raw = String(value || "").trim().toLowerCase();
    if (raw === "low") return "480";
    if (raw === "auto" || raw === "high" || raw === "medium") return "720";
    const number = raw.replace(/p$/i, "");
    return /^\d+$/.test(number) && Number(number) > 0 ? number : "720";
}

export function inferVideoRatio(size: string) {
    if (!size || size === "auto") return "auto";
    if (videoRatioOptions.some((item) => item.value === size)) return size;
    const pixels = parsePixelSize(size) || parseAspectRatio(size);
    if (!pixels) return "16:9";
    const target = pixels.width / pixels.height;
    return videoRatioOptions
        .filter((item) => item.value !== "auto")
        .reduce((best, item) => {
            const current = item.width / item.height;
            const bestOption = videoRatioOptions.find((option) => option.value === best);
            const bestRatio = (bestOption?.width || 16) / (bestOption?.height || 9);
            return Math.abs(current - target) < Math.abs(bestRatio - target) ? item.value : best;
        }, "16:9");
}

export function computeVideoSize(resolution: string, ratio: string) {
    if (ratio === "auto" || !ratio) return "auto";
    const parsed = parseAspectRatio(ratio);
    if (!parsed) return "auto";
    const p = Math.max(1, Math.floor(Number(parseVideoResolution(resolution)) || 720));
    const landscape = parsed.width >= parsed.height;
    const width = evenRound(landscape ? (p * parsed.width) / parsed.height : p);
    const height = evenRound(landscape ? p : (p * parsed.height) / parsed.width);
    return `${width}x${height}`;
}

export function readVideoDimensions(size: string, resolution: string, ratio: string) {
    const pixels = parsePixelSize(size);
    if (pixels) return pixels;
    const computed = computeVideoSize(resolution, ratio === "auto" ? "16:9" : ratio);
    return parsePixelSize(computed) || { width: 0, height: 0 };
}

function evenRound(value: number) {
    return Math.max(2, Math.round(value / 2) * 2);
}
