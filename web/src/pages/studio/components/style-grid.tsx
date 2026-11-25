import { Switch, Tooltip } from "antd";
import { AlertTriangle, Check } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { EcomCategoryId } from "@/constant/ecom/categories";
import type { EcomStyleField } from "@/constant/ecom/styles";
import { sortStylesByCategory } from "@/lib/ecom/style-match";
import { useEcomStyle } from "@/lib/ecom/use-style";
import { cn } from "@/lib/utils";
import { useActiveEcomStyles } from "@/stores/studio/use-ecom-style-store";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";
import { CopyPromptButton } from "./copy-prompt-button";
import { SectionManageButton, StudioSection } from "./section";

/** 参考图能覆盖的字段，与 prompt 区块一一对应。 */
const COVERABLE: EcomStyleField[] = ["scene", "lighting", "composition", "palettes"];

/**
 * 视觉配方。
 *
 * 平台与场景移除后，这里是画面唯一的来源：一套配方自带场景、光、构图、配色与关键词。
 * 没选过时由 useEcomStyle 解析出默认配方，所以界面高亮的始终是「实际会用的那套」，
 * 而不是「用户点过的那套」——两者在配方被删掉后会不一致。
 */
export function StyleGrid({ categoryId, coveredFields, onOpenManager }: { categoryId?: EcomCategoryId; coveredFields: EcomStyleField[]; onOpenManager: () => void }) {
    const { t } = useTranslation();
    const styles = useActiveEcomStyles();
    const { style: effective } = useEcomStyle();
    const paletteIndex = useEcomStudioStore((state) => state.paletteIndex);
    const showRiser = useEcomStudioStore((state) => state.showRiser);
    const selectStyle = useEcomStudioStore((state) => state.selectStyle);
    const setPaletteIndex = useEcomStudioStore((state) => state.setPaletteIndex);
    const setShowRiser = useEcomStudioStore((state) => state.setShowRiser);

    const sorted = useMemo(() => sortStylesByCategory(styles, categoryId), [categoryId, styles]);
    const current = effective;
    const covered = coveredFields.filter((field) => COVERABLE.includes(field));
    // 配方是整包，复制出来就是「它到底把画面定成了什么样」
    const recipeSections = current
        ? [
              { key: "scene", label: t("studio.recipe.scene"), text: current.scene },
              { key: "light", label: t("studio.recipe.light"), text: current.lighting },
              { key: "composition", label: t("studio.recipe.composition"), text: current.composition },
              { key: "keywords", label: t("studio.recipe.keywords"), text: current.keywords.join(", ") },
          ]
        : [];

    return (
        <StudioSection
            index="02"
            title={t("studio.style.titleCustom")}
            collapsible
            collapseKey="recipe"
            actions={
                <>
                    <CopyPromptButton sections={recipeSections} />
                    <SectionManageButton hint={t("studio.style.manageHint")} onClick={onOpenManager} />
                </>
            }
        >
            <p className="mb-1.5 text-xs leading-5 text-muted-foreground">{t("studio.style.customHint")}</p>

            {/*
             * 只留名字标签，不出缩略图：配方多到十几套时，一格格图把面板撑成一条长滚动，
             * 而面板只有 254px 宽，缩略图里也看不清差别。名字 + 下方配色条已经够选，
             * 想确认具体内容就点标题行的复制按钮看原文。
             */}
            <div className="flex flex-wrap gap-1.5">
                {sorted.map((style) => {
                    const active = style.id === current?.id;
                    return (
                        <Tooltip key={style.id} title={style.tags.join(" · ")} mouseEnterDelay={0.4}>
                            <button
                                type="button"
                                onClick={() => selectStyle(style.id)}
                                aria-pressed={active}
                                className={cn(
                                    "flex max-w-full items-center gap-1 rounded-lg border px-2 py-1 text-xs transition",
                                    active
                                        ? "border-primary bg-primary/10 font-medium text-primary"
                                        : "border-border text-foreground/85 hover:border-foreground/30 hover:text-foreground",
                                )}
                            >
                                {active ? <Check className="size-3 shrink-0" strokeWidth={3} /> : null}
                                <span className="truncate">{style.name}</span>
                            </button>
                        </Tooltip>
                    );
                })}
            </div>

            {current ? (
                <>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-muted-foreground">{t("studio.style.palette")}</span>
                        <button
                            type="button"
                            onClick={() => setPaletteIndex(-1)}
                            className={cn("rounded-lg border px-2 py-1 text-xs transition", paletteIndex < 0 ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground")}
                        >
                            {t("studio.style.paletteAuto")}
                        </button>
                        {current.palettes.map((palette, index) => (
                            <Tooltip key={palette.name} title={palette.name}>
                                <button type="button" aria-label={palette.name} onClick={() => setPaletteIndex(index)} className={cn("flex h-6 overflow-hidden rounded-lg border transition", paletteIndex === index ? "border-primary ring-1 ring-primary/60" : "border-border/80")}>
                                    <span className="w-3.5" style={{ background: palette.main }} />
                                    <span className="w-2.5" style={{ background: palette.sub }} />
                                    <span className="w-2.5" style={{ background: palette.accent }} />
                                </button>
                            </Tooltip>
                        ))}
                    </div>

                    <div className="mt-2 flex items-center gap-2 border-t border-border/60 pt-2">
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{current.tags.join(" · ")}</span>
                        <Tooltip title={showRiser ? t("studio.settings.riserOnHint") : t("studio.settings.riserOffHint")}>
                            <label className="flex shrink-0 cursor-pointer items-center gap-1.5">
                                <span className="text-xs text-muted-foreground">{t("studio.settings.riser")}</span>
                                <Switch size="small" checked={showRiser} onChange={setShowRiser} aria-label={t("studio.settings.riser")} />
                            </label>
                        </Tooltip>
                    </div>

                    {/*
                     * 提示独占一行。之前它和标签、开关挤在同一行，而这个区块只有 254px 宽：
                     * 一整句警告是 shrink-0，压得左侧标签的 flex-1 缩到 0，整行还溢出面板。
                     * 换行后标签与开关都回到自己的位置，警告也才读得完整。
                     */}
                    {!showRiser && current.requiresRiser ? (
                        <p className="mt-1.5 flex items-start gap-1.5 text-xs leading-5 text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                            <span>{t("studio.settings.riserRequiredByStyle")}</span>
                        </p>
                    ) : null}

                    {covered.length ? <p className="mt-1.5 text-xs leading-5 text-amber-700/90 dark:text-amber-400/90">{t("studio.style.overriddenByReference", { fields: covered.map((field) => t(`studio.style.field.${field}`)).join("、") })}</p> : null}

                    {/* 配方原文的整段内容走标题行的复制按钮，底部不再常驻入口 */}
                </>
            ) : null}
        </StudioSection>
    );
}

export function styleCoveredFields(digests: { mode: string }[]): EcomStyleField[] {
    const fields = new Set<EcomStyleField>();
    for (const digest of digests) {
        if (digest.mode === "style") ["scene", "lighting", "composition", "palettes"].forEach((field) => fields.add(field as EcomStyleField));
        if (digest.mode === "scene") ["scene", "lighting"].forEach((field) => fields.add(field as EcomStyleField));
        if (digest.mode === "layout") fields.add("composition");
        if (digest.mode === "color") fields.add("palettes");
    }
    return Array.from(fields);
}
