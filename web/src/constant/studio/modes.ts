import type { StudioEntry, StudioMode } from "@/stores/studio/use-ecom-studio-store";

/**
 * 两个入口及其展示顺序。
 *
 * 文生图与图生图合成一个「自由生图」：它们的提示词、输出参数、结果墙完全共用，
 * 差别只在有没有参考图，而这一点由槽位本身表达，不需要用户先选一次模式。
 * 单独放在常量里，是因为竖栏与窄屏分段要用同一份顺序与文案键。
 */
export const STUDIO_ENTRIES: StudioEntry[] = ["product", "free"];

/** 入口名文案键。 */
export const STUDIO_ENTRY_LABEL_KEY: Record<StudioEntry, string> = {
    product: "studio.mode.product",
    free: "studio.mode.free",
};

/**
 * 生成路径的文案键。
 *
 * 与入口不是一回事：入口只有两个，路径有三个（产品图 / 文生 / 图生）。
 * 结果卡、素材标签按路径取，这样「同一张图是怎么来的」始终说得清。
 */
export const STUDIO_MODE_LABEL_KEY: Record<StudioMode, string> = {
    product: "studio.mode.product",
    text: "studio.mode.text",
    edit: "studio.mode.edit",
};
