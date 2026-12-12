import { App, InputNumber, Select, Switch, Tooltip } from "antd";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { imageEditModels, supportsImageEditModel } from "@/lib/canvas/image-edit-preferences";
import { supportsTransparentBackground } from "@/lib/image-model-capabilities";
import { adaptMediaSizeToModel, imageSizePresets, mediaRatioOptionsForModel, mediaScaleOptionsForModel, parsePixelSize } from "@/lib/media-size";
import { useEcomStudioStore, type StudioEntry } from "@/stores/studio/use-ecom-studio-store";
import { modelOptionName, resolveModelChannel, selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";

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
export const ROW_PICKER = "h-6! rounded-[3px]! bg-card! px-1.5 shadow-none! text-xs";

/**
 * 比例 / 张数 / 分辨率三个字段本体，不带外层网格。
 *
 * 之所以拆成「片段」而不是带网格的组件，是因为两处用法列数不同：
 * 产品图模式是 3 列一行（模型在下面单独一块），文生图/图生图要按画布的做法
 * 四个字段一路排开，模型就是第四格。片段让两种列数共用同一份字段实现。
 */
export function SizeFields({ config, entry }: { config: AiConfig; entry: StudioEntry }) {
    const { t } = useTranslation();

    const { ratio, scale, count, model } = useEcomStudioStore((state) => state.outputByEntry[entry]);
    const setRatio = useEcomStudioStore((state) => state.setRatio);
    const setScale = useEcomStudioStore((state) => state.setScale);
    const setCount = useEcomStudioStore((state) => state.setCount);

    const activeModel = model || config.model || config.imageModel;
    const activeApiFormat = resolveModelChannel(config, activeModel).apiFormat;

    // 比例取模型能接受的档位；分辨率下拉直接给出最终会请求的像素，换比例时数字跟着变
    const ratioOptions = useMemo(() => {
        const values = mediaRatioOptionsForModel(activeModel, activeApiFormat)
            .filter((item) => item.value !== "auto")
            .map((item) => item.value as string);
        const list = values.includes(ratio) ? values : [ratio, ...values];
        return list.map((value) => ({ value, label: value }));
    }, [activeApiFormat, activeModel, ratio]);
    const scaleOptions = useMemo(() => {
        const values = mediaScaleOptionsForModel(activeModel, activeApiFormat).filter((item) => item !== "auto") as string[];
        // 历史存下来的档位在当前模型上不可用时仍然显示出来，避免下拉空着
        const list = values.includes(scale) ? values : [scale, ...values];
        return list.map((value) => ({
            value,
            // 下拉项写清像素；触发框位置只够放档位，所以另给一个短标签
            label: `${value.toUpperCase()} · ${pixelLabel(value, ratio, activeModel, activeApiFormat)}`,
            short: value.toUpperCase(),
        }));
    }, [activeApiFormat, activeModel, ratio, scale]);

    return (
        <>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.ratio")}</span>
                <Select size="small" className="w-full" value={ratio} onChange={(value) => setRatio(value, entry)} options={ratioOptions} />
            </label>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.count")}</span>
                {/* antd InputNumber 自带 90px 宽度，不加 ! 会被它压回 90px 并挤到「分辨率」上 */}
                <InputNumber size="small" className="!w-full" min={1} max={4} value={count} onChange={(value) => setCount(Number(value) || 1, entry)} />
            </label>
            <label className="min-w-0">
                <span className={FIELD_LABEL}>{t("studio.settings.resolution")}</span>
                <Tooltip title={pixelLabel(scale, ratio, activeModel, activeApiFormat)} mouseEnterDelay={0.5}>
                    <Select size="small" className="w-full" value={scale} onChange={(value) => setScale(value, entry)} options={scaleOptions} popupMatchSelectWidth={false} optionLabelProp="short" />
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
export function OutputSizeFields({ config, entry = "product" }: { config: AiConfig; entry?: StudioEntry }) {
    return (
        <div className="grid grid-cols-3 gap-1.5">
            <SizeFields config={config} entry={entry} />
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
 * 通用输出参数：比例 / 张数 / 分辨率 / 模型，四个字段一行排开。
 *
 * 排法与画布的节点设置一致——参数一条横带读完，不把模型单独放到第二行。
 * 三个数值字段按内容给宽（4.25 / 3.5 / 3.5rem）：里面只有「21:9」「2K」这种两三个字的档位，
 * 再宽只是空着。剩下的全给模型（约 290px），够放「图标 + 型号 + 渠道后缀」；
 * 按 fr 均分会把模型压到 180px 以下，型号变成 gpt-imag…，等于把「用哪个模型」藏起来。
 *
 * 透明背景放在模型框正上方的标签行右端：开关只占 16px，正好与 12px 的标签同高，
 * 既没有为它单开一列（那会把模型压窄），又在视觉上和三个输出参数排在同一带；
 * 标签行右侧本来就在「模型」二字的对立面，天然右对齐。
 * 窄屏（< sm）四列挤不下：三个短字段排一行，模型换到下一行占满整宽。
 *
 * 有参考图时模型要能改图：按图数过滤可选模型，当前的不兼容就自动换一个并说明。
 * 这件事不能在请求层兜底——那时钱已经花出去了，用户只会看到一次失败。
 */
export function OutputSettings({ config, onModelChange }: { config: AiConfig; onModelChange: (model: string) => void }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const model = useEcomStudioStore((state) => state.outputByEntry.free.model);
    const transparentBackground = useEcomStudioStore((state) => state.transparentBackground);
    const setTransparentBackground = useEcomStudioStore((state) => state.setTransparentBackground);
    const entry = useEcomStudioStore((state) => state.entry);
    const inputCount = useEcomStudioStore((state) => state.editInputs.length);
    const activeModel = model || config.model || config.imageModel;

    /*
     * 透明底只有 GPT Image 系列认这个参数：其它模型照发也不会真的剔背景，
     * 所以开关跟着模型走——不支持的模型上直接置灰，而不是让用户以为拿到了透明图。
     */
    const transparentSupported = supportsTransparentBackground(activeModel);
    const transparentNotified = useRef(false);

    // 切到不支持的模型时把开关关掉：留着 true 只会在摘要里继续写「透明底」
    useEffect(() => {
        if (transparentSupported) {
            transparentNotified.current = false;
            return;
        }
        if (!transparentBackground) return;
        setTransparentBackground(false);
        if (transparentNotified.current) return;
        transparentNotified.current = true;
        message.info(t("studio.settings.transparentOff"));
    }, [message, setTransparentBackground, t, transparentBackground, transparentSupported]);

    // 只有自由生图且有参考图时才是在改图；产品图的模型由 StudioSettings 那边管
    const requireEdit = entry === "free" && inputCount > 0;
    const editModels = useMemo(() => (requireEdit ? imageEditModels(config, "reference", inputCount) : []), [config, inputCount, requireEdit]);
    // 渠道一个能改图的模型都没有时才会出现：本身就没有生图模型不算这种情形，底部另有「没配渠道」的提示
    const hasImageModels = useMemo(() => selectableModelsByCapability(config, "image").length > 0, [config]);
    const modelCompatible = !requireEdit || editModels.includes(activeModel);

    useEffect(() => {
        // 渠道里一个能改图的都没有时不切：把模型清空只会让整页更没法用，问题留给下面那行提示
        if (!requireEdit || !editModels.length || modelCompatible) return;
        onModelChange(editModels[0]);
        // 传的是内部 id（渠道::模型），提示里要换成展示名，否则会出现 default::gpt-image-2
        message.info(t("studio.mode.modelSwitched", { model: modelOptionName(editModels[0]) }));
    }, [editModels, message, modelCompatible, onModelChange, requireEdit, t]);

    return (
        <>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-[4.5rem_3.5rem_4.5rem_minmax(0,1fr)]">
                <SizeFields config={config} entry="free" />
                <div className="col-span-3 min-w-0 sm:col-span-1">
                    {/* 行高钉死 16px：开关与旁边的标签同高，整行的基线才和比例/张数/分辨率齐平（否则模型框会被顶低 4px） */}
                    <div className="mb-1 flex h-4 items-center justify-between gap-2">
                        <span className={[FIELD_LABEL, "mb-0 leading-4"].join(" ")}>{t("studio.settings.model")}</span>
                        {/* 透明背景：与画布同一个开关语义；四个字塞不进标签行，全文进悬停提示。当前模型不支持时置灰并说明原因 */}
                        <Tooltip
                            title={transparentSupported ? t("studio.settings.transparentHint") : t("studio.settings.transparentUnsupported")}
                            mouseEnterDelay={0.4}
                        >
                            <span
                                className={[
                                    "flex h-4 shrink-0 cursor-help items-center gap-1.5 text-xs leading-4 text-muted-foreground",
                                    transparentSupported ? "" : "opacity-50",
                                ].join(" ")}
                            >
                                {t("studio.settings.transparent")}
                                <Switch size="small" disabled={!transparentSupported} checked={transparentSupported && transparentBackground} onChange={setTransparentBackground} />
                            </span>
                        </Tooltip>
                    </div>
                    <ModelPicker
                        config={config}
                        value={activeModel}
                        onChange={onModelChange}
                        capability="image"
                        fullWidth
                        className={ROW_PICKER}
                        optionFilter={requireEdit ? (item) => supportsImageEditModel(config, item, "reference", inputCount) : undefined}
                    />
                </div>
            </div>
            {requireEdit && hasImageModels && !editModels.length ? <p className="mt-1.5 text-xs leading-4 text-destructive">{t("studio.mode.noEditModel")}</p> : null}
        </>
    );
}

/** 分辨率下拉里显示最终像素：模型只认比例参数时会收敛到最接近的档位，所以这里给的是实际会请求的尺寸。 */
function pixelLabel(scale: string, ratio: string, model: string, apiFormat: AiConfig["apiFormat"]) {
    const preset = imageSizePresets[scale]?.[ratio] ?? ratio;
    const pixels = parsePixelSize(adaptMediaSizeToModel(preset, model, apiFormat));
    return pixels ? `${pixels.width} × ${pixels.height}` : preset;
}
