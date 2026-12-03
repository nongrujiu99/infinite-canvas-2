import { InputNumber, Select, Switch, Tooltip } from "antd";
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
 * 与 antd 小号控件（Select / InputNumber）同一规格的模型选择器：
 * 24px 高、3px 圆角、实心卡片底、无阴影。
 *
 * 模型选择器自带 `data-[size=default]:h-8`（32px），那是画布那套工具条的尺寸；
 * 和 24px 的 antd 控件同排时它会高出一截，四个框顶不齐、底也顶不齐。
 * 变体选择器的优先级高于普通工具类，所以这里必须带 `!`。
 */
const ROW_PICKER = "h-6! rounded-[3px]! bg-card! px-1.5 shadow-none! text-xs";

/**
 * 比例 / 张数 / 分辨率三个字段本体，不带外层网格。
 *
 * 之所以拆成「片段」而不是带网格的组件，是因为两处用法列数不同：
 * 产品图模式是 3 列一行（模型在下面单独一块），文生图/图生图要按画布的做法
 * 四个字段一路排开，模型就是第四格。片段让两种列数共用同一份字段实现。
 */
function SizeFields({ config }: { config: AiConfig }) {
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
        <>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.ratio")}</span>
                <Select size="small" className="w-full" value={ratio} onChange={setRatio} options={ratioOptions} />
            </label>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.count")}</span>
                {/* antd InputNumber 自带 90px 宽度，不加 ! 会被它压回 90px 并挤到「分辨率」上 */}
                <InputNumber size="small" className="!w-full" min={1} max={4} value={count} onChange={(value) => setCount(Number(value) || 1)} />
            </label>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.resolution")}</span>
                <Tooltip title={pixelLabel(scale, ratio, activeModel, config.apiFormat)} mouseEnterDelay={0.5}>
                    <Select size="small" className="w-full" value={scale} onChange={setScale} options={scaleOptions} popupMatchSelectWidth={false} optionLabelProp="short" />
                </Tooltip>
            </label>
        </>
    );
}

/**
 * 比例 / 张数 / 分辨率，三列一行。
 *
 * 单独拆出来，是因为产品图模式把它们插在机位与构图之间，顺序与拆分前逐字一致，
 * 模型仍由 StudioSettings 在下面单独给一块（那里标签行还要放「高级」）。
 */
export function OutputSizeFields({ config }: { config: AiConfig }) {
    return (
        <div className="grid grid-cols-3 gap-1.5">
            <SizeFields config={config} />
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

/**
 * 通用输出参数：比例 / 张数 / 分辨率 / 透明 / 模型，五个字段一行排开。
 *
 * 排法与画布的节点设置一致——参数一条横带读完，不把模型单独放到第二行；
 * 透明背景也放在这一带的最右段（画布同样把它放在参数行末尾），而不是另起一行。
 * 三个数值字段按内容给宽（4.25 / 3.5 / 3.5rem）：里面只有「21:9」「2K」这种两三个字的档位，
 * 再宽只是空着。剩下的全给模型（约 224px），够放「图标 + 型号 + 渠道后缀」；
 * 按 fr 均分会把模型压到 180px 以下，型号变成 gpt-imag…，等于把「用哪个模型」藏起来。
 * 窄屏（< sm）五列挤不下：四个短字段排一行，模型换到下一行占满整宽。
 */
export function OutputSettings({ config, onModelChange }: { config: AiConfig; onModelChange: (model: string) => void }) {
    const { t } = useTranslation();
    const model = useEcomStudioStore((state) => state.model);
    const transparentBackground = useEcomStudioStore((state) => state.transparentBackground);
    const setTransparentBackground = useEcomStudioStore((state) => state.setTransparentBackground);
    const activeModel = model || config.model || config.imageModel;

    return (
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-[4.5rem_3.5rem_4.5rem_auto_minmax(0,1fr)]">
            <SizeFields config={config} />
            {/* 透明背景：与画布同一个开关语义，标签列放不下四个字，全文进悬停提示 */}
            <div className="min-w-0 pr-1">
                <Tooltip title={t("studio.settings.transparentHint")} mouseEnterDelay={0.4}>
                    <span className={`${FIELD_LABEL} cursor-help`}>{t("studio.settings.transparent")}</span>
                </Tooltip>
                <span className="flex h-6 items-center">
                    <Switch size="small" checked={transparentBackground} onChange={setTransparentBackground} />
                </span>
            </div>
            <div className="col-span-4 min-w-0 sm:col-span-1">
                <span className={FIELD_LABEL}>{t("studio.settings.model")}</span>
                <ModelPicker config={config} value={activeModel} onChange={onModelChange} capability="image" fullWidth className={ROW_PICKER} />
            </div>
        </div>
    );
}

/** 分辨率下拉里显示最终像素：模型只认比例参数时会收敛到最接近的档位，所以这里给的是实际会请求的尺寸。 */
function pixelLabel(scale: string, ratio: string, model: string, apiFormat: AiConfig["apiFormat"]) {
    const preset = imageSizePresets[scale]?.[ratio] ?? ratio;
    const pixels = parsePixelSize(adaptMediaSizeToModel(preset, model, apiFormat));
    return pixels ? `${pixels.width} × ${pixels.height}` : preset;
}
