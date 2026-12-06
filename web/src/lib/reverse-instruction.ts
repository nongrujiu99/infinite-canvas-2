/**
 * 反推指令的全局层。
 *
 * 反推有两条业务链路——画布「图片 → 文本节点」与图像工作台「参考图 → 提示词框」——
 * 它们共用同一份默认指令与同一套语言约束，所以抽到这里，避免两处各写一份、日后漂移。
 *
 * 指令正文本身不放在常量里：默认值取 i18n（`canvas.projectPage.reversePreset`），
 * 这样英文界面拿到的就是英文指令。用户改过就用用户的，留空即回落。
 *
 * 语言约束单独成句、进 system，不和用户可编辑的正文混在一起：
 * 用户改指令时不该被语言条款绊住，语言由「配置 → 偏好设置 → 反推输出语言」统一管。
 */

export type ReverseLanguage = "auto" | "zh" | "en";

const LANGUAGE_CLAUSE: Record<ReverseLanguage, string> = {
    auto: "",
    zh: "输出语言：简体中文。即使图片里出现英文或其他语言的文字，提示词正文也用中文写。",
    en: "Output language: English. Write the prompt body in English even if the image contains Chinese text.",
};

export const REVERSE_LANGUAGE_OPTIONS: ReverseLanguage[] = ["auto", "zh", "en"];

export function normalizeReverseLanguage(value: unknown): ReverseLanguage {
    return value === "zh" || value === "en" ? value : "auto";
}

/** 自定义指令优先；留空回落到调用方给的默认文案（取自当前界面语言）。 */
export function resolveReversePrompt(config: { reversePrompt?: string } | undefined, fallback: string) {
    return (config?.reversePrompt || "").trim() || fallback;
}

/**
 * 反推请求的 system 段：全局系统提示词 + 语言约束合成一条。
 *
 * 必须合成一条而不是并排两条：部分 OpenAI 兼容端点只取第一条 system，
 * 分成两条时语言约束会静默失效，排查起来还以为是模型不听话。
 */
export function buildReverseSystemPrompt(systemPrompt: string, language: ReverseLanguage) {
    return [systemPrompt.trim(), LANGUAGE_CLAUSE[normalizeReverseLanguage(language)]].filter(Boolean).join("\n\n");
}
