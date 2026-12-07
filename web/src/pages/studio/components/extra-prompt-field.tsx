import { Input, Tooltip } from "antd";
import { Info } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { ECOM_EXTRA_PROMPT_MAX, looksLikeProductEdit } from "@/lib/ecom/prompt-builder";
import { cn } from "@/lib/utils";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";

/**
 * 手写补充描述（常驻展开）。
 *
 * 内容会进 `[Operator notes]`，作用域只到场景层（道具、桌面、背景、氛围）。
 * bare 用于区块已经自带分隔线与内边距的场合，避免画出第二条线。
 */
export function ExtraPromptField({ bare = false }: { bare?: boolean }) {
    const { t } = useTranslation();
    const extraPrompt = useEcomStudioStore((state) => state.extraPrompt);
    const setExtraPrompt = useEcomStudioStore((state) => state.setExtraPrompt);

    // 提示只说一次，且不拦输入：用户写「改成红色」多半是想表达环境色，硬拦反而更迷惑
    const productEditWarning = useMemo(() => looksLikeProductEdit(extraPrompt), [extraPrompt]);

    return (
        <div className={cn(bare ? "" : "mt-2 border-t border-border/60 pt-2")}>
            <div className="mb-1 flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1 text-xs font-medium tracking-wide text-muted-foreground">
                    <span className="truncate">{t("studio.style.extra")}</span>
                    <Tooltip title={t("studio.style.extraHint")}>
                        <Info className="size-3 shrink-0 cursor-help opacity-60" />
                    </Tooltip>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                    {extraPrompt.trim() ? (
                        <button type="button" onClick={() => setExtraPrompt("")} className="text-xs text-muted-foreground transition hover:text-foreground">
                            {t("studio.style.extraClear")}
                        </button>
                    ) : null}
                    <span className={cn("text-xs tabular-nums", extraPrompt.length > ECOM_EXTRA_PROMPT_MAX * 0.9 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground/60")}>
                        {extraPrompt.length}/{ECOM_EXTRA_PROMPT_MAX}
                    </span>
                </span>
            </div>
            <Input.TextArea
                value={extraPrompt}
                onChange={(event) => setExtraPrompt(event.target.value)}
                autoSize={{ minRows: 2, maxRows: 5 }}
                maxLength={ECOM_EXTRA_PROMPT_MAX}
                placeholder={t("studio.style.extraPlaceholder")}
                className="!bg-transparent !text-xs !leading-4"
            />
            {productEditWarning ? <p className="mt-1 text-xs leading-4 text-amber-700 dark:text-amber-400">{t("studio.style.extraProductEditHint")}</p> : null}
        </div>
    );
}
