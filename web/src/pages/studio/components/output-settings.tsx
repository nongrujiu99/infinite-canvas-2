import { InputNumber, Select, Tooltip } from "antd";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { adaptMediaSizeToModel, imageSizePresets, mediaRatioOptionsForModel, mediaScaleOptionsForModel, parsePixelSize } from "@/lib/media-size";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";
import type { AiConfig } from "@/stores/use-config-store";

/** 字段标签与下拉的统一样式；生成设置与输出参数共用，避免两个文件各写一套。 */
export const FIELD_LABEL = "mb-1 block text-xs font-medium tracking-wide text-muted-foreground";
export const PICKER = "h-7 w-full rounded-lg bg-transparent px-1.5 text-xs";

/**
 * 比例 / 张数 / 分辨率。
 *
 * 三项并排一行：分辨率原来独占整行，但它的值（2K）只有两个字，占一行 48px
 * 只为放下一串像素数字不值。触发框只显示档位，像素留给下拉项与悬浮提示，
 * 三列各约 80px 也放得下 1:1 与 2K。
 *
 * 单独拆出来，是因为文生图/图生图没有机位与构图，只要这三项 + 模型；
 * 产品图模式则把它们插在机位与构图之间，顺序与拆分前逐字一致。
 */
export function OutputSizeFields({ config }: { config: AiConfig }) {
    const { t } = useTranslation();

    const ratio = useEcomStudioStore((state) => state.ratio);
    const scale = useEcomStudioStore((state) => state.scale);
    const count = useEcomStudioStore((state) => state.count);
    const model = useEcomStudioStore((state) => state.model);
    const setRatio = useEcomStudioStore((state) => state.setRatio);
    const setScale = useEcomStudioStore((state) => state.setScale);
    const setCount = useEcomStudioStore((state) => state.setCount);

    const activeModel = model || config.model || config.imageModel;

    // 比例取模型能接受的档位；分辨率下拉直接给出最终会请求的像素，换比例时数字跟着变
    const ratioOptions = useMemo(
        () =>
            mediaRatioOptionsForModel(activeModel, config.apiFormat)
                .filter((item) => item.value !== "auto")
                .map((item) => ({ value: item.value, label: item.value })),
        [activeModel, config.apiFormat],
    );
    const scaleOptions = useMemo(() => {
        const values = mediaScaleOptionsForModel(activeModel, config.apiFormat).filter((item) => item !== "auto") as string[];
        // 历史存下来的档位在当前模型上不可用时仍然显示出来，避免下拉空着
        const list = values.includes(scale) ? values : [scale, ...values];
        return list.map((value) => ({
            value,
            // 下拉项写清像素；触发框位置只够放档位，所以另给一个短标签
            label: `${value.toUpperCase()} · ${pixelLabel(value, ratio, activeModel, config.apiFormat)}`,
            short: value.toUpperCase(),
        }));
    }, [activeModel, config.apiFormat, ratio, scale]);

    return (
        <div className="grid grid-cols-3 gap-1.5">
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.ratio")}</span>
                <Select size="small" className="w-full" value={ratio} onChange={setRatio} options={ratioOptions} />
            </label>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.count")}</span>
                <InputNumber size="small" className="w-full" min={1} max={4} value={count} onChange={(value) => setCount(Number(value) || 1)} />
            </label>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.resolution")}</span>
                <Tooltip title={pixelLabel(scale, ratio, activeModel, config.apiFormat)} mouseEnterDelay={0.5}>
                    <Select size="small" className="w-full" value={scale} onChange={setScale} options={scaleOptions} popupMatchSelectWidth={false} optionLabelProp="short" />
                </Tooltip>
            </label>
        </div>
    );
}

/**
 * 模型下拉。
 *
 * `action` 是标签行右侧的附加操作：产品图模式放「高级」（展开识别模型与
 * 同时提交参考图），文生图/图生图没有这两项，不传即可。
 */
export function OutputModelField({
    config,
    value,
    onChange,
    action,
}: {
    config: AiConfig;
    value: string;
    onChange: (model: string) => void;
    action?: ReactNode;
}) {
    const { t } = useTranslation();

    return (
        <div>
            {/* 窄列里模型名和「高级」抢同一行会把模型名截成 gpt-ima…，所以「高级」只占标签行，模型独占整行 */}
            <div className="mb-1 flex items-center justify-between gap-2">
                <span className={[FIELD_LABEL, "mb-0"].join(" ")}>{t("studio.settings.model")}</span>
                {action}
            </div>
            <ModelPicker config={config} value={value} onChange={onChange} capability="image" fullWidth className={PICKER} />
        </div>
    );
}

/** 通用输出参数：比例 / 张数 / 分辨率 + 模型。文生图与图生图的右侧就用这一块。 */
export function OutputSettings({ config, onModelChange }: { config: AiConfig; onModelChange: (model: string) => void }) {
    const model = useEcomStudioStore((state) => state.model);
    const activeModel = model || config.model || config.imageModel;

    return (
        <div className="space-y-2.5">
            <OutputSizeFields config={config} />
            <OutputModelField config={config} value={activeModel} onChange={onModelChange} />
        </div>
    );
}

/** 分辨率下拉里显示最终像素：模型只认比例参数时会收敛到最接近的档位，所以这里给的是实际会请求的尺寸。 */
function pixelLabel(scale: string, ratio: string, model: string, apiFormat: AiConfig["apiFormat"]) {
    const preset = imageSizePresets[scale]?.[ratio] ?? ratio;
    const pixels = parsePixelSize(adaptMediaSizeToModel(preset, model, apiFormat));
    return pixels ? `${pixels.width} × ${pixels.height}` : preset;
}
