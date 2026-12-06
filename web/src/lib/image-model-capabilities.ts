import { modelOptionName } from "@/stores/use-config-store";

/**
 * 透明背景是模型能力，不是通用参数。
 *
 * 官方 Images API 的 `background: "transparent"` 只对 GPT Image 系列生效
 * （gpt-image-1 / 1.5 / mini / 2 / 2.5…），且输出格式必须是 png 或 webp；
 * 其它模型（nano-banana、flux、seedream…）收下这个字段也不会真的剔背景，
 * 只会白白多一个「界面说透明、拿到的是白底」的误会。
 *
 * 和改图白名单同一套按名字认能力的做法：名单追不上新模型，但这里误判的代价
 * 比改图小得多——不支持的模型只是少一个开关，不会「永远出不了图」。
 */
const TRANSPARENT_BACKGROUND_HINTS = ["gpt-image"];

/** 当前模型是否支持请求透明背景（决定开关是否可用）。 */
export function supportsTransparentBackground(model: string | undefined) {
    if (!model) return false;
    const name = modelOptionName(model).toLowerCase();
    return TRANSPARENT_BACKGROUND_HINTS.some((keyword) => name.includes(keyword));
}
