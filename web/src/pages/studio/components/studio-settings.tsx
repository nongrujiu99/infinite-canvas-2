import { Popover, Switch, Tooltip } from "antd";
import { ChevronDown } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { findEcomAngle } from "@/constant/ecom/categories";
import { supportsImageEditModel } from "@/lib/canvas/image-edit-preferences";
import { describeSubjectBox, displaySubjectBox, SUBJECT_SCALE_VALUES, subjectWidthPercent } from "@/lib/ecom/framing";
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

/**
 * 产品图输出参数（03）：与自由生图同款一排四格（比例 / 张数 / 分辨率 / 模型），
 * 识别模型就近收在模型标签行右端，机位与画面构图收在标题行右端原位悬浮弹出，
 * 调参时面板高度恒定不抖动。
 */
export function StudioSettings({ config, onModelChange }: { config: AiConfig; onModelChange: (model: string) => void }) {
    const { t } = useTranslation();
    const [angleOpen, setAngleOpen] = useState(false);
    const [framingOpen, setFramingOpen] = useState(false);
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

    const changes = useMemo(() => (anglePolicy === "change" ? suggestAngleChanges({ from: analysis?.angle, categoryId: analysis?.category, style, limit: 4 }) : []), [analysis?.angle, analysis?.category, anglePolicy, style]);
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
    const framingHint = framingAuto ? "" : t("studio.settings.framingHintValue", { ratio, percent: Math.round(framingBox.w) });

    const angleLabel = anglePolicy === "change" && targetAngle ? findEcomAngle(targetAngle)?.name ?? t("studio.settings.changeAngle") : t("studio.settings.keepAngle");
    const angleCustom = anglePolicy === "change" || withReferenceImage;
    const framingCapsuleLabel = framingAuto
        ? `${t("studio.settings.framingShort")} ${t("studio.settings.framingAutoTag")}`
        : `${t("studio.settings.framingShort")} ${describeSubjectBox(framingBox)}`;

    const anglePopoverContent = (
        <div className="w-[17rem] space-y-2.5">
            <div>
                <span className={FIELD_LABEL}>{t("studio.settings.angle")}</span>
                <div className="flex rounded-lg border border-border/80 bg-muted/40 p-0.5">
                    <Segment active={anglePolicy === "keep"} neutral onClick={() => setAnglePolicy("keep")}>
                        {t("studio.settings.keepAngle")}
                    </Segment>
                    <Segment
                        active={anglePolicy === "change"}
                        onClick={() => {
                            setAnglePolicy("change");
                            // 切到换角时若尚未选目标机位，自动默认第一项推荐角度，避免处于「换角但未选角度」的半空状态
                            if (!targetAngle) {
                                const first = suggestAngleChanges({ from: analysis?.angle, categoryId: analysis?.category, style, limit: 1 })[0]?.angle.id;
                                if (first) setTargetAngle(first);
                            }
                        }}
                    >
                        {t("studio.settings.changeAngle")}
                    </Segment>
                </div>
                {anglePolicy === "keep" ? (
                    <p className="mt-1.5 text-xs leading-4 text-muted-foreground">{sourceAngle ? t("studio.settings.keepAngleHint", { angle: sourceAngle.name }) : t("studio.settings.keepAngleUnknown")}</p>
                ) : (
                    <div className="mt-1.5 space-y-1">
                        <div className="flex flex-wrap gap-1">
                            {changes.map((item) => (
                                <Tooltip key={item.angle.id} title={`${ANGLE_RISK_LABEL[item.risk]}${item.cost !== null ? ` · ${Math.round(item.cost)}°` : ""}`}>
                                    <button
                                        type="button"
                                        onClick={() => setTargetAngle(item.angle.id)}
                                        className={cn(
                                            "rounded-lg border px-1.5 py-0.5 text-xs whitespace-nowrap transition",
                                            targetAngle === item.angle.id
                                                ? "border-primary bg-primary/10 text-primary"
                                                : item.risk === "high"
                                                  ? "border-amber-500/40 text-amber-700 hover:border-amber-500/70 dark:text-amber-400"
                                                  : "border-border/80 text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                                        )}
                                    >
                                        {item.angle.name}
                                    </button>
                                </Tooltip>
                            ))}
                        </div>
                        <p className={cn("text-xs leading-4", allRisky ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{allRisky ? t("studio.settings.allRisky") : t("studio.settings.changeAngleHint")}</p>
                    </div>
                )}
            </div>

            <Tooltip title={multiImageOk ? t("studio.settings.sendReferenceHint") : t("studio.settings.sendReferenceUnsupported")}>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 px-2 py-1.5">
                    <Switch size="small" checked={multiImageOk && withReferenceImage} disabled={!multiImageOk} onChange={setWithReferenceImage} />
                    <span className="min-w-0 flex-1">
                        <span className="block text-xs text-foreground/85">{t("studio.settings.sendReference")}</span>
                        <span className="block truncate text-xs text-muted-foreground">{multiImageOk ? t("studio.settings.sendReferenceShort") : t("studio.settings.sendReferenceUnsupportedShort")}</span>
                    </span>
                </label>
            </Tooltip>
        </div>
    );

    const framingPopoverContent = (
        <div className="w-[15.5rem] space-y-2">
            <div className="flex items-center justify-between gap-2">
                <span className={cn(FIELD_LABEL, "mb-0")}>{t("studio.settings.framing")}</span>
                {framingAuto ? null : (
                    <button type="button" onClick={() => setSubjectScale("auto")} className="shrink-0 rounded-lg px-1.5 py-0.5 text-xs text-muted-foreground transition hover:bg-muted hover:text-foreground">
                        {t("studio.settings.framingReset")}
                    </button>
                )}
            </div>
            <FramingCanvas ratio={ratio} image={productImage} box={framingBox} auto={framingAuto} onChange={setSubjectBox} />
            <div className="flex rounded-lg border border-border/80 bg-muted/40 p-0.5">
                {SUBJECT_SCALE_VALUES.map((value) => (
                    <Segment key={value} active={activeScale === value} neutral={value === "auto"} onClick={() => setSubjectScale(value)}>
                        {t(SCALE_LABEL_KEY[value])}
                    </Segment>
                ))}
            </div>
            {framingHint ? <p className="text-xs leading-4 text-muted-foreground">{framingHint}</p> : null}
        </div>
    );

    return (
        <StudioSection
            index="03"
            title={t("studio.settings.outputTitle")}
            actions={
                <div className="flex items-center gap-1.5">
                    <Popover trigger="click" placement="topRight" open={angleOpen} onOpenChange={setAngleOpen} content={anglePopoverContent}>
                        <button
                            type="button"
                            className={cn(
                                "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs transition",
                                angleOpen || angleCustom
                                    ? "border-primary/60 bg-primary/10 font-medium text-primary"
                                    : "border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                            )}
                        >
                            <span>{angleLabel}</span>
                            <ChevronDown className={cn("size-3 opacity-70 transition-transform", angleOpen && "rotate-180")} />
                        </button>
                    </Popover>

                    <Popover trigger="click" placement="topRight" open={framingOpen} onOpenChange={setFramingOpen} content={framingPopoverContent}>
                        <button
                            type="button"
                            className={cn(
                                "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs tabular-nums transition",
                                framingOpen || !framingAuto
                                    ? "border-primary/60 bg-primary/10 font-medium text-primary"
                                    : "border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                            )}
                        >
                            <span>{framingCapsuleLabel}</span>
                            <ChevronDown className={cn("size-3 opacity-70 transition-transform", framingOpen && "rotate-180")} />
                        </button>
                    </Popover>
                </div>
            }
        >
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
        </StudioSection>
    );
}

function Segment({ active, neutral = false, onClick, children }: { active: boolean; neutral?: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={cn(
                "flex-1 rounded-lg px-2 py-1 text-xs whitespace-nowrap transition-colors",
                active
                    ? neutral
                        ? "bg-background font-medium text-foreground shadow-sm"
                        : "bg-primary text-primary-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
            )}
        >
            {children}
        </button>
    );
}
