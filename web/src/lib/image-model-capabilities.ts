import { modelOptionName } from "@/stores/use-config-store";

/**
 * 透明背景是模型能力，不是通用参数。
 *
 * 当前支持的系列：
 * - GPT Image 系列（gpt-image-1 / 1.5 / mini / 2 / 2.5…）：OpenAI Images API 的 `background: "transparent"`；
 * - Nano Banana 3 系列（gemini-nano-banana-3 / nano-banana-3…）：中转走 `background: "transparent"`，
 *   Gemini/Vertex 原生走 `imageConfig.background: "TRANSPARENT"`。
 * 其它模型（旧版 nano-banana、flux、seedream…）收下这个字段也不会真的剔背景，
 * 只会白白多一个「界面说透明、拿到的是白底」的误会。
 */
const TRANSPARENT_BACKGROUND_HINTS = ["gpt-image", "nano-banana-3"];

/** 当前模型是否支持请求透明背景（决定开关是否可用）。 */
export function supportsTransparentBackground(model: string | undefined) {
    if (!model) return false;
    const name = modelOptionName(model).toLowerCase();
    return TRANSPARENT_BACKGROUND_HINTS.some((keyword) => name.includes(keyword));
}
