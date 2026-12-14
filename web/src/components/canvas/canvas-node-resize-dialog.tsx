import { useEffect, useMemo, useState } from "react";
import { Button, Modal, Segmented } from "antd";
import { Sparkles, WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { imageEditModels, preferredImageEditModel, saveImageEditModel, supportsImageEditModel, supportsSuperResolveScale } from "@/lib/canvas/image-edit-preferences";
import { MAX_UPSCALE_LONG_EDGE } from "@/lib/canvas/canvas-image-data";
import { readImageMeta } from "@/lib/image-utils";
import { computeMediaSize, inferMediaRatio, mediaRatioOptionsForModel, parsePixelSize, usesAspectRatioImageParams } from "@/lib/media-size";
import { resolveModelChannel, resolveModelScript, type AiConfig } from "@/stores/use-config-store";

export type CanvasSuperResolveMode = "fidelity" | "redraw";
export type CanvasSuperResolveStrength = "light" | "standard" | "strong";

export const SUPER_RESOLVE_STRENGTH_VALUE: Record<CanvasSuperResolveStrength, number> = {
    light: 0.25,
    standard: 0.5,
    strong: 0.8,
};

export type CanvasSuperResolvePayload = {
    model: string;
    scale: "1k" | "2k" | "4k";
    mode: CanvasSuperResolveMode;
    strength: CanvasSuperResolveStrength;
    strengthValue: number;
};

type TargetTier = { longEdge: number; scale: CanvasSuperResolvePayload["scale"]; label: string };

const TARGET_TIERS: TargetTier[] = [
    { longEdge: 1024, scale: "1k", label: "1K" },
    { longEdge: 2048, scale: "2k", label: "2K" },
    { longEdge: MAX_UPSCALE_LONG_EDGE, scale: "4k", label: "4K" },
];

const STRENGTH_OPTIONS: CanvasSuperResolveStrength[] = ["light", "standard", "strong"];

const DEFAULT_STRENGTH_BY_MODE: Record<CanvasSuperResolveMode, CanvasSuperResolveStrength> = {
    fidelity: "light",
    redraw: "standard",
};

/**
 * 画布图片放大超分对话框：提供「保真超分」与「AI 重绘放大」两个入口，并支持三档强度调节。
 * 内置生图模型按模式 + 强度映射提示词，自定义脚本模型额外透传 mode / strength 数值参数。
 */
export function CanvasNodeResizeDialog({
    dataUrl,
    config,
    open,
    onClose,
    onConfirm,
    onMissingConfig,
}: {
    dataUrl: string;
    config: AiConfig;
    open: boolean;
    onClose: () => void;
    onConfirm: (payload: CanvasSuperResolvePayload) => void;
    onMissingConfig: () => void;
}) {
    const { t } = useTranslation();
    const [mode, setMode] = useState<CanvasSuperResolveMode>("fidelity");
    const [strength, setStrength] = useState<CanvasSuperResolveStrength>("light");
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [tier, setTier] = useState<TargetTier["longEdge"] | null>(null);
    const [model, setModel] = useState(() => preferredImageEditModel(config, "superResolve"));

    const modelApiFormat = resolveModelChannel(config, model).apiFormat;
    const isCustomScriptModel = Boolean(model && resolveModelScript(config, model));
    const modelRatioOptions = useMemo(() => mediaRatioOptionsForModel(model, modelApiFormat), [model, modelApiFormat]);
    const usesTierOnlySize = usesAspectRatioImageParams(model, modelApiFormat);
    const ratio = image ? inferMediaRatio(`${image.width}x${image.height}`, "1:1", modelRatioOptions) : "auto";
    const sourceLongEdge = image ? Math.max(image.width, image.height) : 0;
    const editModels = useMemo(() => imageEditModels(config, "superResolve"), [config]);

    const activeTier = TARGET_TIERS.find((item) => item.longEdge === tier) || null;

    const aiTarget = useMemo(() => {
        if (!activeTier) return null;
        return parsePixelSize(computeMediaSize(activeTier.scale, ratio));
    }, [activeTier, ratio]);

    const tierOptions = useMemo(
        () =>
            TARGET_TIERS.map((item) => {
                const aiSize = parsePixelSize(computeMediaSize(item.scale, ratio));
                const disabled = !supportsSuperResolveScale(config, model, item.scale);
                const display = usesTierOnlySize ? item.label : `${item.label} · ${aiSize ? `${aiSize.width}×${aiSize.height}` : `${item.longEdge}px`}`;
                return { ...item, display, disabled };
            }),
        [config, model, ratio, usesTierOnlySize],
    );

    const activeTierOption = tierOptions.find((item) => item.longEdge === tier) || null;
    const canConfirm = Boolean(
        image &&
            model &&
            activeTierOption &&
            !activeTierOption.disabled &&
            supportsImageEditModel(config, model, "superResolve") &&
            supportsSuperResolveScale(config, model, activeTierOption.scale),
    );

    useEffect(() => {
        if (!open) return;
        setMode("fidelity");
        setStrength(DEFAULT_STRENGTH_BY_MODE.fidelity);
        setTier(null);
        setImage(null);
    }, [dataUrl, open]);

    useEffect(() => {
        if (!open) return;
        setModel(preferredImageEditModel(config, "superResolve"));
    }, [config, open]);

    useEffect(() => {
        if (!open) return;
        void readImageMeta(dataUrl).then(setImage);
    }, [dataUrl, open]);

    useEffect(() => {
        if (!image) return;
        const next = TARGET_TIERS.find((item) => sourceLongEdge < item.longEdge)?.longEdge || MAX_UPSCALE_LONG_EDGE;
        setTier(next);
    }, [image, sourceLongEdge]);

    const handleModeChange = (nextMode: CanvasSuperResolveMode) => {
        setMode(nextMode);
        setStrength(DEFAULT_STRENGTH_BY_MODE[nextMode]);
    };

    const handleConfirm = () => {
        if (!canConfirm || !activeTier) return;
        saveImageEditModel(model);
        onConfirm({
            model,
            scale: activeTier.scale,
            mode,
            strength,
            strengthValue: SUPER_RESOLVE_STRENGTH_VALUE[strength],
        });
    };

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={860} centered destroyOnHidden>
            <div className="space-y-5">
                <div>
                    <h2 className="text-xl font-semibold">{t("canvas.editors.resizeTitle")}</h2>
                    <p className="mt-1 text-sm opacity-60">{t("canvas.editors.resizeDescription")}</p>
                </div>

                <Segmented
                    block
                    value={mode}
                    onChange={(value) => handleModeChange(value as CanvasSuperResolveMode)}
                    options={[
                        { value: "fidelity", label: <span className="flex items-center gap-2 py-1"><Sparkles className="size-4" />{t("canvas.editors.resizeModeFidelity")}</span> },
                        { value: "redraw", label: <span className="flex items-center gap-2 py-1"><WandSparkles className="size-4" />{t("canvas.editors.resizeModeRedraw")}</span> },
                    ]}
                />

                <div className="grid gap-6 md:grid-cols-[minmax(240px,1fr)_380px]">
                    <div className="rounded-xl border p-4">
                        <div className="grid min-h-[280px] place-items-center rounded-lg bg-black/5 dark:bg-white/5">
                            <img src={dataUrl} alt="" className="max-h-[320px] max-w-full rounded-lg object-contain" draggable={false} loading="lazy" decoding="async" />
                        </div>
                        <div className="mt-3 flex items-center justify-between text-sm">
                            <span className="opacity-60">{t("canvas.editors.source")}</span>
                            <span className="font-semibold">{image ? `${image.width} x ${image.height} px` : t("canvas.editors.loading")}</span>
                        </div>
                    </div>

                    <div className="space-y-4 py-1">
                        <div className="space-y-2">
                            <div className="font-medium opacity-75">{t("canvas.editors.targetResolution")}</div>
                            <Segmented
                                block
                                value={tier ?? undefined}
                                options={tierOptions.map((item) => ({ label: item.display, value: item.longEdge, disabled: item.disabled }))}
                                onChange={(value) => setTier(Number(value))}
                            />
                            <div className="text-xs opacity-55">{t("canvas.editors.selectResolutionHint")}</div>
                        </div>

                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <span className="font-medium opacity-75">{t("canvas.editors.superResolveStrength")}</span>
                                <span className="text-xs opacity-50">{Math.round(SUPER_RESOLVE_STRENGTH_VALUE[strength] * 100)}%</span>
                            </div>
                            <Segmented
                                block
                                value={strength}
                                options={STRENGTH_OPTIONS.map((value) => ({
                                    value,
                                    label: (
                                        <span className="flex min-h-12 flex-col justify-center text-left leading-5">
                                            <span className="font-medium">{t(`canvas.editors.strength_${value}`)}</span>
                                            <span className="text-xs opacity-55">{t(`canvas.editors.strength_${value}_desc`)}</span>
                                        </span>
                                    ),
                                }))}
                                onChange={(value) => setStrength(value as CanvasSuperResolveStrength)}
                            />
                        </div>

                        <div className="space-y-2">
                            <div className="font-medium opacity-75">{t("canvas.editors.superResolveModel")}</div>
                            <ModelPicker
                                config={config}
                                value={model}
                                capability="image"
                                fullWidth
                                className="h-10 w-full rounded-lg bg-transparent"
                                optionFilter={(item) => supportsImageEditModel(config, item, "superResolve")}
                                onChange={(value) => {
                                    setModel(value);
                                    saveImageEditModel(value);
                                }}
                                onMissingConfig={onMissingConfig}
                            />
                            {!editModels.length ? <div className="text-xs text-red-500">{t("canvas.editors.noCompatibleEditModel")}</div> : null}
                            {activeTier && !supportsSuperResolveScale(config, model, activeTier.scale) ? <div className="text-xs text-amber-500">{t("canvas.editors.modelMax2K")}</div> : null}
                            <div className="rounded-lg border border-dashed px-3 py-2 text-xs opacity-60">
                                {isCustomScriptModel
                                    ? t("canvas.editors.scriptSuperResolveHint")
                                    : mode === "fidelity"
                                      ? t("canvas.editors.fidelityModeHint")
                                      : t("canvas.editors.redrawModeHint")}
                            </div>
                        </div>

                        <div className="flex h-10 items-center justify-between rounded-lg border px-3 text-sm">
                            <span className="opacity-60">{t("canvas.editors.outputSize")}</span>
                            <span className="font-semibold">
                                {usesTierOnlySize
                                    ? activeTier
                                        ? t("canvas.editors.modelTierOutput", { tier: activeTier.label })
                                        : t("canvas.editors.pendingSelection")
                                    : aiTarget
                                      ? `${aiTarget.width} x ${aiTarget.height} px`
                                      : t("canvas.editors.pendingSelection")}
                            </span>
                        </div>
                    </div>
                </div>

                <div className="flex items-center justify-between gap-4">
                    <span className="text-xs opacity-50">{t("canvas.editors.aiModeFootNote")}</span>
                    <Button type="primary" size="large" icon={mode === "fidelity" ? <Sparkles className="size-4" /> : <WandSparkles className="size-4" />} disabled={!canConfirm} onClick={handleConfirm}>
                        {mode === "fidelity" ? t("canvas.editors.startFidelitySuperResolve") : t("canvas.editors.startRedrawUpscale")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
