import { Select, Switch, Tooltip } from "antd";
import { Info } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { findEcomAngle } from "@/constant/ecom/categories";
import { supportsImageEditModel } from "@/lib/canvas/image-edit-preferences";
import { displaySubjectBox, SUBJECT_SCALE_VALUES, subjectWidthPercent } from "@/lib/ecom/framing";
import { ANGLE_RISK_LABEL, suggestAngleChanges } from "@/lib/ecom/style-match";
import { useEcomStyle } from "@/lib/ecom/use-style";
import { cn } from "@/lib/utils";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";
import { modelOptionName, resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import type { EcomSubjectScale } from "@/types/ecom";
import { FramingCanvas } from "./framing-canvas";
import { FIELD_LABEL, ROW_PICKER, SizeFields } from "./output-settings";
import { StudioSection } from "./section";

/** 占比档位的文案键；生成栏摘要也要用，所以导出。 */
export const SCALE_LABEL_KEY: Record<EcomSubjectScale, string> = {
    auto: "studio.settings.occupancyAuto",
    small: "studio.settings.occupancySmall",
    medium: "studio.settings.occupancyMedium",
    large: "studio.settings.occupancyLarge",
};

/** 下方左列固定高度：两组（标签 16 + 间距 4 + 两排 24/4/24）+ 开关 20 + 两处 10 间距 = 184px，右侧构图舞台与之严格等高。 */
const PANEL_HEIGHT = 184;

/**
 * 产品场景输出参数（03）：
 * 顶行与自由生图同款一排四格（比例 / 张数 / 分辨率 / 模型，识别模型就近收在模型标签行右端）；
 * 下方左列固定四排 24px 按钮 + 参考图开关，右列等高构图直拖舞台。
 */
export function StudioSettings({ config, onModelChange }: { config: AiConfig; onModelChange: (model: string) => void }) {
    const { t } = useTranslation();
    const [modelPickerOpen, setModelPickerOpen] = useState(false);
    const [modelTab, setModelTab] = useState<"primary" | "secondary">("primary");

    const analysis = useEcomStudioStore((state) => state.analysis);
    const anglePolicy = useEcomStudioStore((state) => state.anglePolicy);
    const targetAngle = useEcomStudioStore((state) => state.targetAngle);
    const ratio = useEcomStudioStore((state) => state.outputByEntry.product.ratio);
    const subjectScale = useEcomStudioStore((state) => state.subjectScale);
    const subjectAnchor = useEcomStudioStore((state) => state.subjectAnchor);
    const subjectBox = useEcomStudioStore((state) => state.subjectBox);
    const productImage = useEcomStudioStore((state) => state.productImage);
    const withReferenceImage = useEcomStudioStore((state) => state.withReferenceImage);
    const model = useEcomStudioStore((state) => state.outputByEntry.product.model);
    const visionModel = useEcomStudioStore((state) => state.visionModel);
    const setAnglePolicy = useEcomStudioStore((state) => state.setAnglePolicy);
    const setTargetAngle = useEcomStudioStore((state) => state.setTargetAngle);
    const setSubjectScale = useEcomStudioStore((state) => state.setSubjectScale);
    const setSubjectBox = useEcomStudioStore((state) => state.setSubjectBox);
    const setWithReferenceImage = useEcomStudioStore((state) => state.setWithReferenceImage);
    const setVisionModel = useEcomStudioStore((state) => state.setVisionModel);

    const { style } = useEcomStyle();
    const sourceAngle = findEcomAngle(analysis?.angle);

    // 目标机位候选始终算出来：换角下拉要一直可选，不必先切模式
    const changes = useMemo(() => suggestAngleChanges({ from: analysis?.angle, categoryId: analysis?.category, style, limit: 4 }), [analysis?.angle, analysis?.category, style]);
    const allRisky = changes.length > 0 && changes.every((item) => item.risk === "high");

    const activeModel = model || config.model || config.imageModel;
    const activeVisionModel = visionModel || resolveModelForCapability(config, undefined, "text");
    const multiImageOk = supportsImageEditModel(config, activeModel, "reference", 2);

    // 切到不支持多图的模型时把开关关掉，避免界面置灰却仍显示打开状态
    useEffect(() => {
        if (!multiImageOk && withReferenceImage) setWithReferenceImage(false);
    }, [multiImageOk, setWithReferenceImage, withReferenceImage]);

    // 手拖过的框优先；没拖过就用档位换算，旧存档也能在画布上看到自己的位置
    const framingBox = useMemo(() => displaySubjectBox({ box: subjectBox, scale: subjectScale, anchor: subjectAnchor, ratio }), [subjectBox, subjectScale, subjectAnchor, ratio]);
    const framingAuto = !subjectBox && subjectScale === "auto";
    // 拖过之后档位不再精确匹配，按宽度就近高亮，避免一排按钮全是未选状态
    const activeScale = useMemo(() => {
        if (!subjectBox) return subjectScale;
        return SUBJECT_SCALE_VALUES.filter((value) => value !== "auto").find((value) => Math.abs(subjectWidthPercent(value, ratio) - subjectBox.w) <= 3) ?? null;
    }, [subjectBox, subjectScale, ratio]);
    const framingCaption = !productImage
        ? t("studio.settings.framingCanvasNoImage")
        : framingAuto
          ? t("studio.settings.framingCanvasHint")
          : t("studio.settings.framingHintValue", { ratio, percent: Math.round(framingBox.w) });
    const isChangeActive = anglePolicy === "change" && Boolean(targetAngle);
    const angleHint = !isChangeActive ? (sourceAngle ? t("studio.settings.keepAngleHint", { angle: sourceAngle.name }) : t("studio.settings.keepAngleUnknown")) : allRisky ? t("studio.settings.allRisky") : t("studio.settings.changeAngleHint");
    const angleOptions = useMemo(() => {
        const list = [...changes];
        // 参考图预填或识图刷新后，当前已选机位可能不在推荐前 4 项里；补回对应选项，避免 Select 露出英文 id
        if (isChangeActive && targetAngle && !list.some((item) => item.angle.id === targetAngle)) {
            const extra = findEcomAngle(targetAngle);
            if (extra) list.unshift({ angle: extra, cost: null, risk: "medium", reason: "" });
        }
        return list.map((item) => ({
            value: item.angle.id,
            short: (
                <span className={cn("text-xs font-medium", item.risk === "high" ? "text-amber-600 dark:text-amber-400" : "text-primary")}>
                    {t("studio.settings.changeAngle")} · {item.angle.name}
                </span>
            ),
            label: (
                <span
                    title={`${ANGLE_RISK_LABEL[item.risk]}${item.cost !== null ? ` · ${Math.round(item.cost)}°` : ""}`}
                    className={cn("text-xs", item.risk === "high" && "text-amber-600 dark:text-amber-400")}
                >
                    {item.angle.name}
                    {item.risk === "high" ? <span className="ml-1 opacity-75">· {ANGLE_RISK_LABEL.high}</span> : null}
                </span>
            ),
        }));
    }, [changes, isChangeActive, t, targetAngle]);

    const pickTarget = (id?: string) => {
        const next = (id ?? targetAngle ?? changes[0]?.angle.id) as typeof targetAngle;
        setAnglePolicy("change");
        if (next) setTargetAngle(next);
    };

    return (
        <StudioSection index="03" title={t("studio.settings.outputTitle")}>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-[4.5rem_3.5rem_4.5rem_minmax(0,1fr)]">
                <SizeFields config={config} entry="product" />
                <div className="col-span-3 min-w-0 sm:col-span-1">
                    {/* 双模型合一入口：点主框默认开「生图模型」，点右端「识图 …」直接开同一浮层的「识别模型」Tab */}
                    <div className="mb-1 flex h-4 items-center justify-between gap-2">
                        <span className={cn(FIELD_LABEL, "mb-0 shrink-0 leading-4")}>{t("studio.settings.model")}</span>
                        <Tooltip title={t("studio.settings.visionModelHint")} mouseEnterDelay={0.5}>
                            <button
                                type="button"
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={() => {
                                    setModelTab("secondary");
                                    setModelPickerOpen(true);
                                }}
                                className="min-w-0 truncate text-xs leading-4 text-muted-foreground transition hover:text-primary"
                            >
                                {t("studio.settings.visionShort")} {modelOptionName(activeVisionModel)}
                            </button>
                        </Tooltip>
                    </div>
                    <ModelPicker
                        config={config}
                        value={activeModel}
                        onChange={onModelChange}
                        capability="image"
                        fullWidth
                        className={ROW_PICKER}
                        open={modelPickerOpen}
                        onOpenChange={(nextOpen) => {
                            if (nextOpen && !modelPickerOpen) setModelTab("primary");
                            setModelPickerOpen(nextOpen);
                        }}
                        activeTab={modelTab}
                        onActiveTabChange={setModelTab}
                        secondary={{
                            primaryLabel: t("studio.settings.imageModel"),
                            label: t("studio.settings.visionModel"),
                            capability: "text",
                            value: activeVisionModel,
                            onChange: setVisionModel,
                        }}
                    />
                </div>
            </div>

            {/* 左：固定四排 24px 按钮 + 开关；右：等高构图舞台。所有行高、间距固定，切换模式不会改变高度 */}
            <div className="mt-2.5 grid gap-3 border-t border-border/60 pt-2.5 sm:grid-cols-[11.5rem_minmax(0,1fr)]">
                <div className="flex min-w-0 flex-col gap-2.5" style={{ height: PANEL_HEIGHT }}>
                    <div>
                        <GroupLabel label={t("studio.settings.angle")} hint={angleHint} />
                        <div className="flex flex-col gap-1">
                            <Choice active={!isChangeActive} onClick={() => setAnglePolicy("keep")}>
                                {t("studio.settings.keepAngle")}
                                {sourceAngle ? <span className="ml-1 opacity-60">· {sourceAngle.name}</span> : null}
                            </Choice>
                            {/* 换角与目标机位合成一行：外框与上方按钮同尺寸同配色，下拉直接选目标机位，不再撑出不定数量的标签行 */}
                            <div
                                className={cn(
                                    "flex h-6 items-center rounded-[3px] border transition",
                                    isChangeActive ? "border-primary bg-primary/10" : "border-border hover:border-foreground/30",
                                )}
                            >
                                <Select
                                    size="small"
                                    variant="borderless"
                                    className="w-full !text-xs [&_.ant-select-content]:!text-xs"
                                    value={isChangeActive ? targetAngle : undefined}
                                    placeholder={t("studio.settings.changeAngle")}
                                    onChange={(value) => pickTarget(value)}
                                    popupMatchSelectWidth={false}
                                    optionLabelProp="short"
                                    options={angleOptions}
                                />
                            </div>
                        </div>
                    </div>

                    <div>
                        <GroupLabel label={t("studio.settings.framing")} hint={framingCaption} />
                        <div className="grid grid-cols-2 gap-1">
                            {SUBJECT_SCALE_VALUES.map((value) => (
                                <Choice key={value} active={activeScale === value} onClick={() => setSubjectScale(value)}>
                                    {t(SCALE_LABEL_KEY[value])}
                                </Choice>
                            ))}
                        </div>
                    </div>

                    <div className="flex h-5 items-center justify-between gap-2">
                        <GroupLabel label={t("studio.settings.sendReference")} hint={multiImageOk ? t("studio.settings.sendReferenceHint") : t("studio.settings.sendReferenceUnsupported")} inline />
                        <Switch size="small" checked={multiImageOk && withReferenceImage} disabled={!multiImageOk} onChange={setWithReferenceImage} aria-label={t("studio.settings.sendReference")} />
                    </div>
                </div>

                <div className="flex min-w-0 items-center justify-center" style={{ height: PANEL_HEIGHT }}>
                    <div className="w-full">
                        <FramingCanvas ratio={ratio} image={productImage} box={framingBox} auto={framingAuto} onChange={setSubjectBox} maxHeight={PANEL_HEIGHT} hideFooter />
                    </div>
                </div>
            </div>
        </StudioSection>
    );
}

/** 组标题：统一 16px 行高 + 4px 下间距 + 悬停说明图标。 */
function GroupLabel({ label, hint, inline = false }: { label: string; hint: string; inline?: boolean }) {
    return (
        <div className={cn("flex h-4 items-center gap-1", !inline && "mb-1")}>
            <span className={cn(FIELD_LABEL, "mb-0 truncate leading-4")}>{label}</span>
            <Tooltip title={hint}>
                <Info className="size-3 shrink-0 cursor-help text-muted-foreground opacity-60" />
            </Tooltip>
        </div>
    );
}

/** 与顶行 Select / InputNumber 同规格的 24px 选择按钮：选中统一主题蓝描边，未选统一细框。 */
function Choice({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={cn(
                "flex h-6 min-w-0 items-center justify-center truncate rounded-[3px] border px-1.5 text-xs transition",
                active ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
            )}
        >
            {children}
        </button>
    );
}
