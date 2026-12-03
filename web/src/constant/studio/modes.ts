import type { StudioMode } from "@/stores/studio/use-ecom-studio-store";

/**
 * 三种出图方式及其展示顺序。
 *
 * 单独放在常量里，是因为竖栏、窄屏分段、结果卡标签、生成条摘要都要用同一份顺序与文案键；
 * 分散在各组件里最容易出现「竖栏三个、标签两个」这类不对齐。
 */
export const STUDIO_MODES: StudioMode[] = ["product", "text", "edit"];

/** 模式名文案键；结果卡与摘要按模式取，不写死中文。 */
export const STUDIO_MODE_LABEL_KEY: Record<StudioMode, string> = {
    product: "studio.mode.product",
    text: "studio.mode.text",
    edit: "studio.mode.edit",
};
