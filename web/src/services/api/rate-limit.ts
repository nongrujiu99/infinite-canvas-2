import i18n from "@/i18n";

const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

/**
 * 429 的可读化。
 *
 * 上游 body 里的 message 几乎都是英文原句（`rate limit exceeded, please retry later`、
 * `You exceeded your current quota…`），而各请求模块原本都是「body 里有 message 就用 message」，
 * 于是 429 的本地化文案永远走不到，中文界面里直接冒出一句英文。
 *
 * 但也不能一刀切换成同一句：限流等一会儿就好，配额用尽则要用户去充值 / 改套餐，是两件事。
 * 所以按关键词分开；上游本身已经给了中文的，原样保留（那种通常比我们的通用文案更有用）。
 */
export function explainRateLimit(message: string): string {
    if (message && /[\u4e00-\u9fa5]/.test(message)) return message;
    if (
        /insufficient[_\s-]?quota|quota[^.]{0,24}(?:exceed|exhaust|used|limit)|exceeded your current quota|billing|payment required|额度|配额|余额|balance/i.test(
            message,
        )
    ) {
        return apiText("quotaExhausted");
    }
    return apiText("rateLimited");
}
