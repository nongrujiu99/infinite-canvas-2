import { App, Button, Spin, Tooltip } from "antd";
import { AlertTriangle, Sparkles, Square } from "lucide-react";
import { nanoid } from "nanoid";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { findEcomAngle } from "@/constant/ecom/categories";
import { STUDIO_ENTRY_LABEL_KEY } from "@/constant/studio/modes";
import { PageHeader } from "@/components/layout/page-header";
import { supportsImageEditModel } from "@/lib/canvas/image-edit-preferences";
import { composeFramedProduct } from "@/lib/ecom/frame-compose";
import { describeSubjectBox, displaySubjectBox } from "@/lib/ecom/framing";
import { buildEcomPrompt, normalizeExtraPrompt } from "@/lib/ecom/prompt-builder";
import { paletteOf, pickPaletteForProduct } from "@/lib/ecom/style-match";
import { useEcomStyle } from "@/lib/ecom/use-style";
import { imageHasAlphaChannel } from "@/lib/image-mime";
import { adaptMediaSizeToModel, imageSizePresets, inferMediaRatio, inferMediaScale, parsePixelSize } from "@/lib/media-size";
import { cn } from "@/lib/utils";
import { digestAngleOf } from "@/services/api/ecom";
import { ECOM_ENDPOINT_LABEL, requestEcomImage, type EcomImageOutput } from "@/services/api/ecom-image";
import { uploadImage } from "@/services/image-storage";
import {
    beginStudioGenerate,
    cancelStudioGenerate,
    digestsOf,
    finishStudioGenerate,
    useEcomStudioStore,
    useStudioMode,
    type StudioResult,
} from "@/stores/studio/use-ecom-studio-store";
import { isModelChannelConfigured, modelOptionName, resolveModelChannel, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import { EditInputs } from "./components/edit-inputs";
import { ExtraPromptField } from "./components/extra-prompt-field";
import { ModeRail, ModeSegment } from "./components/mode-rail";
import { OutputSettings } from "./components/output-settings";
import { ProductUploader } from "./components/product-uploader";
import { PromptField } from "./components/prompt-field";
import { ReferenceSlot } from "./components/reference-slot";
import { ResultGrid } from "./components/result-grid";
import { StudioSection } from "./components/section";
import { StudioSettings } from "./components/studio-settings";
import { StyleGrid, styleCoveredFields } from "./components/style-grid";
import { VisualManager } from "./components/visual-manager";

export default function EcomStudioPage() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const config = useEffectiveConfig();
    const [managerOpen, setManagerOpen] = useState(false);

    const productImage = useEcomStudioStore((state) => state.productImage);
    // 入口只有两个；生成路径由「入口 + 有没有参考图」派生，图数一变自动跟着变
    const entry = useEcomStudioStore((state) => state.entry);
    const setEntry = useEcomStudioStore((state) => state.setEntry);
    const mode = useStudioMode();
    const analysis = useEcomStudioStore((state) => state.analysis);
    const paletteIndex = useEcomStudioStore((state) => state.paletteIndex);
    const anglePolicy = useEcomStudioStore((state) => state.anglePolicy);
    const targetAngle = useEcomStudioStore((state) => state.targetAngle);
    const references = useEcomStudioStore((state) => state.references);
    const output = useEcomStudioStore((state) => state.outputByEntry[state.entry]);
    const { ratio, scale, count, model } = output;
    const subjectScale = useEcomStudioStore((state) => state.subjectScale);
    const subjectAnchor = useEcomStudioStore((state) => state.subjectAnchor);
    const subjectBox = useEcomStudioStore((state) => state.subjectBox);
    const withReferenceImage = useEcomStudioStore((state) => state.withReferenceImage);
    const showRiser = useEcomStudioStore((state) => state.showRiser);
    const transparentBackground = useEcomStudioStore((state) => state.transparentBackground);
    const extraPrompt = useEcomStudioStore((state) => state.extraPrompt);
    const promptDraft = useEcomStudioStore((state) => state.prompt);
    const editInputs = useEcomStudioStore((state) => state.editInputs);
    const runs = useEcomStudioStore((state) => state.runs);
    const currentRun = runs[entry];
    const generating = currentRun.generating;
    const visibleGenerateError = currentRun.error;
    const setTargetAngle = useEcomStudioStore((state) => state.setTargetAngle);
    const deliverResult = useEcomStudioStore((state) => state.deliverResult);
    const beginRun = useEcomStudioStore((state) => state.beginRun);
    const endRun = useEcomStudioStore((state) => state.endRun);
    const setRunError = useEcomStudioStore((state) => state.setRunError);
    const setRunNotice = useEcomStudioStore((state) => state.setRunNotice);
    const setRunEndpoint = useEcomStudioStore((state) => state.setRunEndpoint);

    const digests = useMemo(() => digestsOf(references), [references]);
    // 视觉配方是画面唯一的来源：没选过用默认配方，选中的被删掉也会回退默认
    const { style } = useEcomStyle();

    // 参考图给出机位时预填目标机位，但不强行改策略
    const referenceAngleId = useMemo(() => digestAngleOf(digests)?.id, [digests]);
    useEffect(() => {
        if (referenceAngleId && !useEcomStudioStore.getState().targetAngle) setTargetAngle(referenceAngleId);
    }, [referenceAngleId, setTargetAngle]);

    const coveredFields = useMemo(() => styleCoveredFields(digests), [digests]);

    const activeModel = model || config.model || config.imageModel;
    const activeApiFormat = resolveModelChannel(config, activeModel).apiFormat;
    // 凭据挂在渠道上，不是顶层字段：按模型反查渠道才是准确判断
    const channelReady = isModelChannelConfigured(config, activeModel);
    const isProduct = entry === "product";
    const promptText = promptDraft.trim();
    // 产品图看产品图 + 配方；自由生图只看提示词——参考图是可选的，没有就是纯文生图
    const ready = isProduct ? Boolean(productImage && style && channelReady) : Boolean(promptText && channelReady);

    const handleModelChange = useCallback(
        (nextModel: string, target: "product" | "free") => {
            const store = useEcomStudioStore.getState();
            const current = store.outputByEntry[target];
            const nextApiFormat = resolveModelChannel(config, nextModel).apiFormat;
            const rawSize = imageSizePresets[current.scale]?.[current.ratio] ?? current.ratio;
            const adapted = adaptMediaSizeToModel(rawSize, nextModel, nextApiFormat);
            const nextRatio = inferMediaRatio(adapted, current.ratio);
            const nextScale = inferMediaScale(adapted);
            store.setModel(nextModel, target);
            if (nextRatio !== "auto" && nextRatio !== current.ratio) store.setRatio(nextRatio, target);
            if (nextScale !== "auto" && nextScale !== current.scale) store.setScale(nextScale, target);
        },
        [config],
    );

    const buildRequestConfig = useCallback((): AiConfig => {
        const rawSize = imageSizePresets[scale]?.[ratio] ?? imageSizePresets["2k"]["1:1"];
        const requestSize = adaptMediaSizeToModel(rawSize, activeModel, activeApiFormat);
        /*
         * 透明背景只随文生图/图生图发出：产品图模式的背景由视觉配方写死在提示词里，
         * 再让接口去掉背景，等于让模型一边画布景一边抠掉它。产品图模式保持空值，
         * 请求与加这个开关之前逐字一致。
         */
        const background = !isProduct && transparentBackground ? "transparent" : "";
        // 同步把 scale 写入 quality：避免全局默认 quality: "high" 覆盖工作台选的 1K/2K 档位
        return { ...config, model: activeModel, size: requestSize, quality: scale, count: String(count), background };
    }, [activeApiFormat, activeModel, config, count, isProduct, ratio, scale, transparentBackground]);

    /**
     * 用户动过构图才有值。默认「自动 + 居中」时为 null：
     * 既不往提示词里加 [Framing]，也不合成画布，出图与加这功能之前逐字一致。
     */
    const activeFraming = useMemo(
        () => (subjectBox || subjectScale !== "auto" ? displaySubjectBox({ box: subjectBox, scale: subjectScale, anchor: subjectAnchor, ratio }) : null),
        [ratio, subjectAnchor, subjectBox, subjectScale],
    );

    const handleGenerate = useCallback(async () => {
        // 产品图要产品图 + 配方；自由生图要提示词，参考图可有可无
        const productSubject = isProduct && productImage && style ? { image: productImage, style } : null;
        if (isProduct && !productSubject) {
            message.warning(t("studio.generate.missingInput"));
            return;
        }
        if (!productSubject && !promptText) {
            message.warning(t("studio.generate.missingPrompt"));
            return;
        }
        if (!channelReady) {
            message.warning(t("studio.generate.missingChannel"));
            return;
        }

        // 冻结本次生成的入口与参数快照：途中切换到另一入口并发起另一批生成时互不干扰
        const runEntry = entry;
        const runRatio = ratio;
        const runScale = scale;
        const runIsProduct = isProduct;
        const runTransparent = transparentBackground;
        const controller = beginStudioGenerate(runEntry);
        beginRun(runEntry, { count, ratio: runRatio });
        try {
            const requestConfig = buildRequestConfig();
            // 未选具体目标机位时不进入换角重建，避免用原角度或默认角度白白破坏保真度
            const effectiveAnglePolicy = anglePolicy === "change" && targetAngle ? "change" : "keep";
            /*
             * 构图动过且处于「保持原角度」时，先把产品按框合成进成片画布，再照这张图生成。
             * 换角模式下产品需要按新视角三维重建，绝不能锁定旧角度像素做原位换背景，
             * 改为提交原图并走 [Framing] 的非锁定构图引导。
             */
            const composed =
                productSubject && activeFraming && effectiveAnglePolicy === "keep"
                    ? await composeFramedProduct({ source: productSubject.image.dataUrl, box: activeFraming, ratio: runRatio, size: parsePixelSize(requestConfig.size) })
                    : null;
            const framingLocked = Boolean(composed);

            // 只有模型支持多图、且确实有拆解完成的参考图时才随请求提交；避免切到不支持多图模型时仍硬发参考图
            const multiImageOk = supportsImageEditModel(config, activeModel, "reference", 2);
            const referenceImages: ReferenceImage[] = productSubject && withReferenceImage && multiImageOk ? references.filter((item) => item.status === "done").map((item) => item.image) : [];

            /*
             * 产品图走配方拼提示词；文生图把用户写的那段原样发出去，
             * 不追加 [Product lock] / [Framing] 之类的电商段落——那些都以「有一张产品图」为前提。
             */
            const prompt = productSubject
                ? buildEcomPrompt({
                      analysis: analysis ?? { category: "other", subject: "the product" },
                      style: productSubject.style,
                      angle: (effectiveAnglePolicy === "change" ? targetAngle : undefined) ?? analysis?.angle ?? "three-quarter",
                      palette: paletteIndex < 0 ? pickPaletteForProduct(productSubject.style, analysis?.mainColor) : paletteOf(productSubject.style, paletteIndex),
                      digests,
                      anglePolicy: effectiveAnglePolicy,
                      withReferenceImage: referenceImages.length > 0,
                      referenceImageCount: referenceImages.length,
                      showRiser,
                      // 留空时与旧版提示词逐字一致，等于这个功能不存在
                      extraPrompt,
                      // 构图默认「自动 + 居中」，此时不产生 [Framing]，同样逐字一致
                      frameRatio: runRatio,
                      subjectScale,
                      subjectAnchor,
                      subjectBox: composed ? activeFraming : activeFraming ?? subjectBox,
                      framingLocked,
                      frameRect: composed?.frameRect ?? null,
                  })
                : promptText;

            // 合成画布必须摘掉原图 storageKey：imageToDataUrl 优先读 storageKey，留着会把原始未构图产品图发出去
            const submit: ReferenceImage[] = productSubject
                ? [
                      composed
                          ? {
                                ...productSubject.image,
                                name: composed.maskDataUrl ? "framed-product.png" : "framed-product.jpg",
                                type: composed.maskDataUrl ? "image/png" : "image/jpeg",
                                dataUrl: composed.dataUrl,
                                storageKey: undefined,
                            }
                          : productSubject.image,
                      ...referenceImages,
                  ]
                : editInputs;

            // 结果卡片的身份信息：产品图记配方与机位，自由生图按有没有参考图记提示词首句或输入张数
            const snapshot: Pick<StudioResult, "mode" | "label" | "styleId" | "anglePolicy" | "extraPrompt"> = productSubject
                ? { mode: "product", label: productSubject.style.name, styleId: productSubject.style.id, anglePolicy: effectiveAnglePolicy, extraPrompt: normalizeExtraPrompt(extraPrompt) || undefined }
                : mode === "edit"
                  ? { mode: "edit", label: t("studio.result.labelEdit", { count: editInputs.length }) }
                  : { mode: "text", label: promptLabel(promptText) };

            /*
             * 每出一张就落库，而不是等整批结束：
             * 串行多张（Gemini 等）时用户能逐张看到结果，中途按停止也不会把已经出的图一起丢掉。
             *
             * 顺手核对透明底：模型声明支持不等于渠道真给 alpha。请求了 transparent 却拿回
             * 无 alpha 的 PNG 时记一笔，整批结束后补一句提示——不能一边显示「透明底」一边给白底。
             */
            let opaqueTransparentResults = 0;
            const stamp = async (image: EcomImageOutput) => {
                const uploaded = await uploadImage(image.dataUrl);
                /*
                 * 核对透明底时看落库后的 blob，而不是 `image.dataUrl`：
                 * 中转站在响应里给的是 http 地址（不是 base64 data URL），本地没有字节可读。
                 */
                if (!runIsProduct && runTransparent && (await imageHasAlphaChannel(uploaded.url)) === false) opaqueTransparentResults += 1;
                deliverResult(runEntry, {
                    id: nanoid(),
                    dataUrl: uploaded.url,
                    storageKey: uploaded.storageKey,
                    width: uploaded.width,
                    height: uploaded.height,
                    bytes: uploaded.bytes,
                    mimeType: uploaded.mimeType,
                    prompt,
                    ...snapshot,
                    ratio: runRatio,
                    requestSize: requestConfig.size || imageSizePresets[runScale]?.[runRatio] || "",
                    createdAt: new Date().toISOString(),
                });
            };

            // 透明底产品图 + 保角 + 无额外提交参考图时，透传构图 mask 给 gpt-image 精确锁位
            const framingMask: ReferenceImage | undefined =
                productSubject && effectiveAnglePolicy === "keep" && !referenceImages.length && composed?.maskDataUrl
                    ? { id: "framing-mask", name: "framing-mask.png", type: "image/png", dataUrl: composed.maskDataUrl }
                    : undefined;

            // 中转站按模型声明兼容端点，这里按模型自动挑能用的那条，不假设一定是 images/edits
            const { images, endpoint, failed, canceled } = await requestEcomImage(requestConfig, prompt, submit, { signal: controller.signal, onImage: stamp, mask: framingMask });
            setRunEndpoint(runEntry, ECOM_ENDPOINT_LABEL[endpoint]);
            if (!images.length) throw new Error(t("studio.generate.emptyResult"));
            /*
             * 两条交付提示都落在结果区常驻，而不是弹一下就没的 toast：
             * 少几张、透明底没兑现，都是用户回头核对结果时才看得见的事。
             */
            const notices: string[] = [];
            // 要了 N 张只出了 M 张：结果照常保留，但要明确告诉用户少的是哪几张
            if (failed > 0) notices.push(t("studio.generate.partial", { count: failed }));
            if (opaqueTransparentResults > 0) notices.push(t("studio.generate.transparentMissing"));
            if (notices.length) setRunNotice(runEntry, notices.join(" "));
            if (canceled) message.info(t("studio.generate.canceledKept", { count: images.length }));
        } catch (error) {
            const aborted = controller.signal.aborted;
            const text = aborted ? t("studio.generate.canceled") : error instanceof Error ? error.message : t("studio.generate.failed");
            setRunError(runEntry, text);
            if (!aborted) message.error(text);
        } finally {
            finishStudioGenerate(runEntry, controller);
            endRun(runEntry);
        }
    }, [
        activeFraming,
        activeModel,
        analysis,
        anglePolicy,
        beginRun,
        buildRequestConfig,
        channelReady,
        config,
        count,
        deliverResult,
        digests,
        editInputs,
        endRun,
        entry,
        extraPrompt,
        isProduct,
        message,
        mode,
        paletteIndex,
        productImage,
        promptText,
        ratio,
        references,
        scale,
        setRunEndpoint,
        setRunError,
        setRunNotice,
        showRiser,
        style,
        subjectAnchor,
        subjectBox,
        subjectScale,
        t,
        targetAngle,
        transparentBackground,
        withReferenceImage,
    ]);

    const handleCancel = useCallback(() => {
        cancelStudioGenerate(entry);
    }, [entry]);

    const angleLabel = anglePolicy === "change" && targetAngle ? findEcomAngle(targetAngle)?.name : undefined;
    // 构图动过才写进摘要，默认「自动」时摘要与以前一样
    const framingLabel = activeFraming ? t("studio.settings.occupancyRecap", { value: describeSubjectBox(activeFraming) }) : "";
    /*
     * 摘要按模式拼：配方、机位、构图都是产品图专有，文生图/图生图只留输出参数。
     * 抄同一句会给文生图显示「保角 · 配方名」，看起来像参数串台。
     */
    const recapSpecs = isProduct
        ? [ratio, scale.toUpperCase(), `×${count}`, framingLabel].filter(Boolean).join(" · ")
        : [ratio, scale.toUpperCase(), `×${count}`, transparentBackground ? t("studio.settings.transparentRecap") : ""].filter(Boolean).join(" · ");
    const recapLead = isProduct ? style?.name ?? "" : t(STUDIO_ENTRY_LABEL_KEY[entry]);
    const recapSub = isProduct ? angleLabel ?? t("studio.settings.keepAngle") : "";
    const recap = [recapLead, recapSub, recapSpecs].filter(Boolean).join(" · ");
    // 补充描述只属于产品图模式；切到另外两种时不要把上一模式写的内容带进摘要
    const extraText = isProduct ? normalizeExtraPrompt(extraPrompt) : "";
    const recapTitle = extraText ? `${recap}\n${t("studio.style.extra")}：${extraText}` : recap;

    /**
     * 中转站的「价差 / 供应」拒绝跟提示词无关，原文只说去令牌管理改，用户在应用里看不出还能做什么。
     * 带参考图时先走 /images/edits，同一个模型在编辑端点上常常落在另一条供应上，所以最容易撞这条限制，
     * 这里补一句当场就能验证的动作，不用先去后台查配置。
     */
    const supplyHint = useMemo(() => {
        if (!visibleGenerateError || !/价差|供应|price\s*(?:range|difference)|supply/i.test(visibleGenerateError)) return "";
        const hasRef = isProduct ? withReferenceImage && references.some((item) => item.status === "done") : editInputs.length > 0;
        return hasRef ? t("studio.generate.supplyPriceHintWithRef") : t("studio.generate.supplyPriceHint");
    }, [editInputs.length, isProduct, references, t, visibleGenerateError, withReferenceImage]);

    const runningEntries = useMemo(() => ({ product: runs.product.generating, free: runs.free.generating }), [runs.free.generating, runs.product.generating]);

    /*
     * 渠道状态胶囊：xl 以下留在页头右上角；xl 以上同一信息收进竖栏底部，
     * 所以页头这一份只在窄屏渲染，不是重复展示。
     */
    const channelChip = (
        <Tooltip title={channelReady ? t("studio.settings.model") : t("studio.noChannelHint")}>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground">
                <span className={cn("size-1.5 rounded-full", channelReady ? "bg-emerald-500" : "bg-amber-500")} />
                <span className="max-w-[9rem] truncate">{modelOptionName(activeModel)}</span>
            </span>
        </Tooltip>
    );

    return (
        // 外壳内容区是 overflow-hidden（画布要全屏铺满），页面自己不提供滚动就会被裁掉。
        // 小屏整页滚动，大屏各栏自己滚动：三栏并排后结果区不再被挤到屏幕外。
        <div className="flex h-full flex-col overflow-hidden">
            <div className="min-h-0 flex-1 overflow-y-auto lg:overflow-hidden">
                <div className="mx-auto flex w-full max-w-7xl flex-col px-4 pt-4 pb-3 sm:px-6 lg:h-full lg:min-h-0 lg:pb-4">
                    {/*
                     * xl 以上标题与模式入口都在左侧竖栏里，这一行整块不渲染；
                     * xl 以下竖栏放不下（会把结果墙压到 300px 出头），标题回到顶部、模式变成一条横向分段。
                     */}
                    <PageHeader title={t("navigation.image")} description={t("studio.subtitle")} className="mb-3 shrink-0 xl:hidden" actions={channelChip} />
                    <ModeSegment entry={entry} onSelect={setEntry} runningEntries={runningEntries} className="mb-3 shrink-0 sm:max-w-[14rem] xl:hidden" />

                    {/*
                     * 三栏：模式竖栏（xl 以上）｜控制区（自己滚动，生成条常驻底部）｜结果墙。
                     * 控制区在产品图模式下内部再分两列（产品图+配方 / 参考图+设置），
                     * 两列等高、竖线贯穿到底；另外两种模式单列，只放输入与输出参数。
                     */}
                    <div className="grid min-h-0 gap-3 lg:flex-1 lg:grid-cols-[minmax(0,34rem)_minmax(0,1fr)] xl:grid-cols-[8.5rem_minmax(0,32rem)_minmax(0,1fr)]">
                        <ModeRail
                            entry={entry}
                            onSelect={setEntry}
                            runningEntries={runningEntries}
                            channelReady={channelReady}
                            modelName={modelOptionName(activeModel)}
                            subtitle={t("studio.subtitle")}
                            className="hidden xl:flex"
                        />

                        <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
                            <div className="min-h-0 flex-1 overflow-y-auto">
                                {isProduct ? (
                                    <div className="flex flex-col divide-y divide-border">
                                        {/* 01 传图并排：左产品图（必填），右参考图（可选） */}
                                        <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                                            <ProductUploader config={config} />
                                            <ReferenceSlot config={config} />
                                        </div>
                                        {/* 02 视觉配方（整宽 4 列）+ 手写补充 */}
                                        <div>
                                            <StyleGrid categoryId={analysis?.category} coveredFields={coveredFields} onOpenManager={() => setManagerOpen(true)} />
                                            <div className="border-t border-border/60 px-3.5 py-2.5 sm:px-4">
                                                <ExtraPromptField bare />
                                            </div>
                                        </div>
                                        {/* 03 输出参数（一排四格 + 原位弹出机位/构图浮层） */}
                                        <StudioSettings config={config} onModelChange={(value) => handleModelChange(value, "product")} />
                                    </div>
                                ) : (
                                    /*
                                     * 自由生图：参考图可选，0 张就是纯文生图，1–4 张就是图生图。
                                     * 两者共用同一段提示词草稿与输出参数，所以不再分成两个入口；
                                     * 要让模型改哪张、改什么，由槽位与提示词两处直接表达。
                                     */
                                    <div className="flex flex-col divide-y divide-border">
                                        <StudioSection index="01" title={t(STUDIO_ENTRY_LABEL_KEY[entry])}>
                                            <div className="space-y-2.5">
                                                <EditInputs />
                                                <PromptField />
                                            </div>
                                        </StudioSection>
                                        <StudioSection index="02" title={t("studio.settings.outputTitle")}>
                                            <OutputSettings config={config} onModelChange={(value) => handleModelChange(value, "free")} />
                                        </StudioSection>
                                    </div>
                                )}
                            </div>

                            <div className="shrink-0 border-t border-border px-3.5 py-2.5 sm:px-4">
                                {!channelReady ? (
                                    <p className="mb-2 flex items-start gap-1.5 rounded-lg border border-border bg-muted/60 px-2 py-1.5 text-xs leading-5 text-muted-foreground">
                                        <AlertTriangle className="mt-0.5 size-3 shrink-0 text-amber-500" />
                                        <span>
                                            <span className="font-medium text-foreground">{t("studio.noChannel")}</span> · {t("studio.noChannelHintShort")}
                                        </span>
                                    </p>
                                ) : null}

                                <div className="mb-2 flex items-center justify-between gap-2 text-xs" title={recapTitle}>
                                    <span className="min-w-0 truncate text-muted-foreground">
                                        {recapLead ? <span className="font-medium text-foreground/85">{recapLead}</span> : null}
                                        {recapSub ? <span className="ml-1.5 text-muted-foreground">· {recapSub}</span> : null}
                                        {extraText ? <span className="ml-1.5 text-muted-foreground/80">· {t("studio.generate.extraIncluded")}</span> : null}
                                        {isProduct && !productImage ? <span className="ml-1.5 text-amber-600/90 dark:text-amber-400/90">· {t("studio.generate.pickProduct")}</span> : null}
                                    </span>
                                    <span className="shrink-0 tabular-nums text-muted-foreground/80">{recapSpecs}</span>
                                </div>

                                <div className="flex items-center gap-2">
                                    <Button
                                        type="primary"
                                        size="large"
                                        className="!h-9 flex-1 !text-sm font-medium disabled:!border-transparent disabled:!bg-muted disabled:!text-muted-foreground"
                                        disabled={!ready || generating}
                                        icon={generating ? <Spin size="small" /> : <Sparkles className="size-3.5" />}
                                        onClick={() => void handleGenerate()}
                                    >
                                        {generating ? t("studio.generate.running") : isProduct ? t("studio.generate.action") : t("studio.generate.actionImage")}
                                    </Button>
                                    {generating ? (
                                        <Tooltip title={t("studio.generate.cancel")}>
                                            <Button size="large" className="!h-9 !w-9 !p-0" icon={<Square className="size-3" />} onClick={handleCancel} />
                                        </Tooltip>
                                    ) : null}
                                </div>

                                {visibleGenerateError ? (
                                    <div className="mt-2 rounded-lg bg-destructive/8 px-2 py-1">
                                        <p className="flex items-start gap-1.5 text-xs leading-4 text-destructive">
                                            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                                            <span className="min-w-0 line-clamp-3">{visibleGenerateError}</span>
                                        </p>
                                        {supplyHint ? <p className="mt-0.5 pl-4 text-xs leading-4 text-muted-foreground">{supplyHint}</p> : null}
                                    </div>
                                ) : null}
                            </div>
                        </div>

                        {/* 结果区：与左侧栏、控制区一致的线框板块 */}
                        <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
                            <ResultGrid />
                        </div>
                    </div>

                    <VisualManager open={managerOpen} onClose={() => setManagerOpen(false)} config={config} />
                </div>
            </div>
        </div>
    );
}

/**
 * 文生图结果卡的标题：提示词通常是一整段，卡片只用开头足够区分的部分。
 * 去掉换行与连续空格，避免标题被第一个换行截成半句；完整原文仍在结果的 prompt 里。
 */
function promptLabel(prompt: string) {
    const flat = prompt.replace(/\s+/g, " ").trim();
    return flat.length > 28 ? `${flat.slice(0, 28)}…` : flat;
}
