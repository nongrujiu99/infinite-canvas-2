import { resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import { STUDIO_PROMPT_MAX } from "@/constant/studio/prompt";
import i18n from "@/i18n";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { buildReverseSystemPrompt, normalizeReverseLanguage, resolveReversePrompt } from "@/lib/reverse-instruction";
import { imageToDataUrl } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";
import { requestImageQuestion, type AiTextMessage } from "./image";

/**
 * 「优化提示词」（自由生图与画布共用）。
 *
 * 只做两件事：把没交代清楚的画面信息补全，以及保持用户自己的语言，不套电商配方或平台版式。
 * 另外不能改变「图片N」编号，否则提示词与提交的参考图顺序就对不上了。
 *
 * 一次优化就是一次文本 / 视觉补全，卡在 45 秒内；超时或失败都由调用方保留原文。
 */
const OPTIMIZE_TIMEOUT_MS = 45_000;

export type StudioPromptOptimizeInput = {
    prompt: string;
    /** 本次会随请求提交的参考图，顺序决定「图片N」的指向。 */
    references?: ReferenceImage[];
    /** 自定义系统提示词；缺省使用通用生图提示词补全规则。 */
    systemPrompt?: string;
    signal?: AbortSignal;
};

export const STUDIO_OPTIMIZE_SYSTEM_PROMPT = [
    "你是图像提示词优化助手。用户会给一句粗略的画面描述，或一句「这张图要怎么改」的要求。",
    "你的任务：把它补成一段可以直接发给图像模型的完整提示词。",
    "",
    "规则：",
    "1. 使用与用户输入相同的语言：中文输入就输出中文，英文输入就输出英文，不要翻译。",
    "2. 保留用户已经写明的全部内容与约束：主体、数量、文案文字、颜色、品牌名、风格、构图要求，都按原样保留，不改写意思。",
    "3. 只补画面必需但缺失的信息：场景与道具、构图与取景、光线方向与质感、材质、配色、氛围。不要新增用户没有提到的产品事实、文字或品牌。",
    "4. 提示词里出现的「图片1」/「Image 1」这类编号指向附带的参考图，必须原样保留，不要换成别的写法，也不要新增编号。",
    "5. 这是通用出图，不是套版：不要加入平台版式、电商投放、标题/卖点排版这类用户没有提到的意图。",
    "6. 写成连续的一到两段散文：不要分点、不要标题、不要解释、不要前后缀、不要引号、不要 Markdown 代码块。",
    "7. 长度适中：中文约 80–180 字，英文约 60–120 词，不要为了凑字数堆砌形容词。",
    "",
    "只输出提示词本身。",
].join("\n");

/** 兜掉模型爱加的代码块、前缀与整段引号。 */
function cleanOutput(raw: string) {
    const text = raw
        .trim()
        .replace(/^```[a-z]*\s*/i, "")
        .replace(/\s*```$/, "")
        .replace(/^(?:final\s+)?(?:image\s+)?prompt\s*[:：]\s*/i, "")
        .replace(/^(?:优化后的)?提示词\s*[:：]\s*/, "")
        .trim();
    return /^["“「']/.test(text) && /["”」']$/.test(text) ? text.slice(1, -1).trim() : text;
}

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("Prompt optimization timed out", "TimeoutError")), timeoutMs);
    const forward = () => controller.abort(signal?.reason);
    if (signal) {
        if (signal.aborted) forward();
        else signal.addEventListener("abort", forward, { once: true });
    }
    return {
        signal: controller.signal,
        cleanup() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", forward);
        },
    };
}

export async function optimizeStudioPrompt(config: AiConfig, input: StudioPromptOptimizeInput): Promise<string> {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("prompt optimization: empty prompt");

    // 读不出来的参考图直接剔除；剩下的顺序不变，编号仍然对得上提交顺序
    const references = input.references ?? [];
    const images = (await Promise.all(references.map(async (image) => ({ image, dataUrl: await imageToDataUrl(image).catch(() => "") })))).filter((item) => item.dataUrl).slice(0, 4);

    const labels = images.map((_, index) => imageReferenceLabel(index)).join("、");
    const body = images.length
        ? `附带了 ${images.length} 张参考图，按顺序编号为 ${labels}；提示词里的编号就指这些图。\n\n提示词：\n${prompt}`
        : prompt;

    const messages: AiTextMessage[] = [
        { role: "system", content: input.systemPrompt || STUDIO_OPTIMIZE_SYSTEM_PROMPT },
        { role: "user", content: [{ type: "text", text: body }, ...images.map((item) => ({ type: "image_url" as const, image_url: { url: item.dataUrl } }))] },
    ];

    // 清空全局 systemPrompt，避免请求层再插/拼一条系统指令干扰优化结果（与 reverseStudioPrompt 一致）
    const requestConfig: AiConfig = { ...config, model: resolveModelForCapability(config, undefined, "text"), systemPrompt: "" };
    const { signal, cleanup } = withTimeout(input.signal, OPTIMIZE_TIMEOUT_MS);
    let raw = "";
    try {
        raw = await requestImageQuestion(requestConfig, messages, () => {}, { signal });
    } finally {
        cleanup();
    }

    const optimized = cleanOutput(raw).slice(0, STUDIO_PROMPT_MAX);
    if (!optimized) throw new Error("prompt optimization: empty result");
    return optimized;
}

const REVERSE_TIMEOUT_MS = 60_000;

export type StudioPromptReverseInput = {
    /** 要反推的那一张，单图。 */
    image: ReferenceImage;
    signal?: AbortSignal;
};

/**
 * 从一张参考图反推提示词。
 *
 * 指令正文与画布反推共用同一份全局设置（`配置 → 偏好设置 → 反推指令`，留空用界面语言的默认文案），
 * 语言约束也走同一套 system 拼装——用户在一个地方改，两条业务一起变。
 *
 * 只做单图：多图合并成一条会丢掉「哪一句指哪张」，要反推多张就分别来。
 * systemPrompt 在这里清空，避免请求层再插一条 system（见 `buildReverseSystemPrompt` 的注释）。
 */
export async function reverseStudioPrompt(config: AiConfig, input: StudioPromptReverseInput): Promise<string> {
    const dataUrl = await imageToDataUrl(input.image);
    if (!dataUrl) throw new Error("reverse prompt: unreadable image");

    const instruction = resolveReversePrompt(config, i18n.t("canvas.projectPage.reversePreset"));
    const system = buildReverseSystemPrompt(config.systemPrompt, normalizeReverseLanguage(config.reverseLanguage));
    const messages: AiTextMessage[] = [
        ...(system ? [{ role: "system" as const, content: system }] : []),
        {
            role: "user",
            content: [
                { type: "text" as const, text: instruction },
                { type: "image_url" as const, image_url: { url: dataUrl } },
            ],
        },
    ];

    const requestConfig: AiConfig = { ...config, model: resolveModelForCapability(config, undefined, "text"), systemPrompt: "" };
    const { signal, cleanup } = withTimeout(input.signal, REVERSE_TIMEOUT_MS);
    let raw = "";
    try {
        raw = await requestImageQuestion(requestConfig, messages, () => {}, { signal });
    } finally {
        cleanup();
    }

    const prompt = cleanOutput(raw).slice(0, STUDIO_PROMPT_MAX);
    if (!prompt) throw new Error("reverse prompt: empty result");
    return prompt;
}
