import { BookMarked, ChevronDown, Image as ImageIcon, LoaderCircle, MessageSquare, Music2, Play, Square, Unplug, Video, Wand2 } from "lucide-react";
import { Button, Dropdown, Input, InputNumber, message, Modal, Popover, Segmented, Select, Slider, Switch } from "antd";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { ModelPicker } from "@/components/model-picker";
import { defaultConfig, resolveModelChannel, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig, type ReasoningEffort } from "@/stores/use-config-store";
import { optimizeCanvasPrompt } from "@/services/api/canvas-prompt";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasGenerationMode, CanvasGenerationSettings, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { getCanvasImageGenerationCount, getNodeGenerationSettings } from "@/lib/canvas/canvas-generation-helpers";
import { adaptMediaSizeToModel, adaptVideoSecondsToModel, computeMediaSize, computeVideoSize, inferMediaRatio, inferMediaScale, inferVideoRatio, mediaRatioOptionsForModel, mediaScaleOptionsForModel, parseVideoResolution, readMediaDimensions, videoRatioOptions, videoSecondsSpecForModel } from "@/lib/media-size";
import { audioFormatOptions, audioVoiceOptions } from "@/lib/audio-generation";
import { CanvasConfigComposer } from "./canvas-config-composer";
import { PromptLibraryModal } from "./prompt-library-modal";
import type { NodeGenerationInput } from "./canvas-node-generation";
import { imageEditModels, supportsImageEditModel } from "@/lib/canvas/image-edit-preferences";
import { supportsTransparentBackground } from "@/lib/image-model-capabilities";

type CanvasConfigNodePanelProps = {
 node: CanvasNodeData;
 isRunning: boolean;
 inputSummary: { textCount: number; imageCount: number; videoCount: number; audioCount: number };
 nodes: CanvasNodeData[];
 inputs: NodeGenerationInput[];
 connectedNodes: CanvasNodeData[];
 invalidSourceIds?: string[];
 onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
 onModeChange: (nodeId: string, mode: CanvasGenerationMode) => void;
 onGenerate: (nodeId: string) => void;
 onStop: (nodeId: string) => void;
 onDisconnectReference: (fromNodeId: string, toNodeId: string) => void;
 onStartReferenceSelection: (nodeId: string) => void;
};

export function CanvasConfigNodePanel({ node, nodes, inputs, connectedNodes, invalidSourceIds = [], isRunning, inputSummary, onConfigChange, onModeChange, onGenerate, onStop, onDisconnectReference, onStartReferenceSelection }: CanvasConfigNodePanelProps) {
 const { t } = useTranslation();
 const globalConfig = useEffectiveConfig();
 const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
 const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
 const [promptExpanded, setPromptExpanded] = useState(false);
 const [libraryOpen, setLibraryOpen] = useState(false);
 const [optimizing, setOptimizing] = useState(false);
 const theme = canvasThemes[useThemeStore((state) => state.theme)];
 const mode = node.metadata?.generationMode || "image";
 const canOptimize = mode === "image";
 const settings = getNodeGenerationSettings(node, mode);
 const config = buildNodeConfig(globalConfig, node, mode);
 const requiresImageEditModel = mode === "image" && inputSummary.imageCount > 0;
 const compatibleImageModels = useMemo(() => requiresImageEditModel ? imageEditModels(config, "reference", inputSummary.imageCount) : [], [config, inputSummary.imageCount, requiresImageEditModel]);
 const hasModeInput = mode === "text"
 ? inputSummary.textCount > 0
 : mode === "image"
 ? inputSummary.textCount > 0 || inputSummary.imageCount > 0
 : mode === "audio"
 ? inputSummary.textCount > 0 || inputSummary.audioCount > 0
 : Boolean(inputSummary.textCount || inputSummary.imageCount || inputSummary.videoCount || inputSummary.audioCount);
 const composerContent = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
 const optimizedPrompt = node.metadata?.optimizedPrompt ?? "";
 const optimizeLevel = node.metadata?.promptOptimizeLevel ?? "light";
 // 优化结果单独一块，不覆盖用户输入；优化区为空时生图用输入区原文
 const hasComposerContent = Boolean((optimizedPrompt.trim() || composerContent).trim());
 const optimizedStale = Boolean(optimizedPrompt.trim()) && node.metadata?.optimizedSource !== composerContent;
 const modelCompatible = !requiresImageEditModel || compatibleImageModels.includes(config.model);
 const canGenerate = (hasComposerContent || hasModeInput) && modelCompatible;
 const updateSettings = useCallback((patch: Partial<CanvasGenerationSettings>) =>
 onConfigChange(node.id, { generationSettings: { ...node.metadata?.generationSettings, [mode]: { ...settings, ...patch } } }), [mode, node.id, node.metadata?.generationSettings, onConfigChange, settings]);
 const changeModel = useCallback((model: string) => {
 const apiFormat = resolveModelChannel(config, model).apiFormat;
 updateSettings(mode === "image" ? { model, size: adaptMediaSizeToModel(config.size, model, apiFormat) } : mode === "video" ? { model, seconds: adaptVideoSecondsToModel(config.videoSeconds, model) } : { model });
 }, [config, mode, updateSettings]);
 useEffect(() => {
 if (requiresImageEditModel && compatibleImageModels.length && !modelCompatible) changeModel(compatibleImageModels[0]);
 }, [changeModel, compatibleImageModels, modelCompatible, requiresImageEditModel]);
 const imageReferences = useMemo(
 () => inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).flatMap((input) => (input.type === "image" && input.image ? [{ nodeId: input.nodeId, image: input.image }] : [])),
 [inputs],
 );
 const textNotes = useMemo(
 () => inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).flatMap((input) => (input.text ? [{ nodeId: input.nodeId, text: input.text }] : [])),
 [inputs],
 );
 const optimizePrompt = useCallback(async () => {
 const source = composerContent;
 if (!source.trim()) {
 message.warning(t("canvas.composer.optimizeEmpty"));
 return;
 }
 if (!isAiConfigReady(globalConfig, resolveModelForCapability(globalConfig, undefined, "text"))) {
 openConfigDialog(true);
 return;
 }
 setOptimizing(true);
 try {
 const result = await optimizeCanvasPrompt(globalConfig, { prompt: source, references: imageReferences, texts: textNotes, level: optimizeLevel });
 onConfigChange(node.id, { optimizedPrompt: result.prompt, optimizedSource: source });
 message.success({
 duration: 10,
 content: (
 <span className="inline-flex items-center gap-3">
 {t("canvas.composer.optimizeDone")}
 <Button type="link" size="small" className="!h-auto !p-0 !text-xs" onClick={() => onConfigChange(node.id, { optimizedPrompt: "" })}>{t("canvas.composer.optimizeUndo")}</Button>
 </span>
 ),
 });
 } catch {
 message.error(t("canvas.composer.optimizeFailed"));
 } finally {
 setOptimizing(false);
 }
 }, [composerContent, globalConfig, imageReferences, textNotes, isAiConfigReady, node.id, optimizeLevel, onConfigChange, openConfigDialog, t]);
 // 从提示词库插入：直接改写输入区内容，不新建文本节点，也不需要连线
 const pickLibraryPrompt = useCallback((text: string) => {
  const base = (node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim();
  onConfigChange(node.id, { composerContent: base ? `${base}\n${text}` : text });
  setLibraryOpen(false);
 }, [node.id, node.metadata?.composerContent, node.metadata?.prompt, onConfigChange]);
 const summary = inputSummaryText(mode, inputSummary, t, invalidSourceIds.length);
 // 提示里直接给一个「断开」：缩略图上那个 × 只有 12px，还要先想到去悬停，用户找不到
 const disconnectInvalid = useCallback(() => {
  invalidSourceIds.forEach((sourceId) => onDisconnectReference(sourceId, node.id));
 }, [invalidSourceIds, node.id, onDisconnectReference]);
 return (
 <div className="flex h-full w-full cursor-move flex-col overflow-hidden px-4 pb-4 pt-8 text-sm" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
 <div className="mb-2 shrink-0 cursor-default" onMouseDown={(event) => event.stopPropagation()}>
 <Segmented
 size="small"
 block
 disabled={isRunning}
 className="canvas-config-mode"
 value={mode}
 onChange={(value) => onModeChange(node.id, value as CanvasGenerationMode)}
 options={[
 {
 value: "image",
 label: (
 <span className="inline-flex items-center gap-2">
 <ImageIcon className="size-3.5" />
 {t("canvas.configNode.image")}
 </span>
 ),
 },
 {
 value: "video",
 label: (
 <span className="inline-flex items-center gap-2">
 <Video className="size-3.5" />
 {t("canvas.configNode.video")}
 </span>
 ),
 },
 {
 value: "audio",
 label: (
 <span className="inline-flex items-center gap-2">
 <Music2 className="size-3.5" />
 {t("canvas.configNode.audio")}
 </span>
 ),
 },
 {
 value: "text",
 label: (
 <span className="inline-flex items-center gap-2">
 <MessageSquare className="size-3.5" />
 {t("canvas.configNode.text")}
 </span>
 ),
 },
 ]}
 />
 </div>

 <div className="mb-2 flex h-5 shrink-0 items-center justify-between gap-2 px-0.5 text-xs" style={{ color: theme.node.muted }}>
 <span className="min-w-0 truncate">{summary}</span>
 <button type="button" className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 opacity-60 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10" title={t("canvas.promptLibrary.title")} onMouseDown={(event) => event.stopPropagation()} onClick={() => setLibraryOpen(true)}>
 <BookMarked className="size-3.5" />
 <span>{t("canvas.promptLibrary.title")}</span>
 </button>
 </div>

 <div className="mb-3 min-h-24 flex-1 cursor-default" onMouseDown={(event) => event.stopPropagation()}>
 <CanvasConfigComposer
 embedded
 nodeId={node.id}
 nodes={nodes}
 value={node.metadata?.composerContent ?? node.metadata?.prompt ?? ""}
 inputs={inputs}
 connectedNodes={connectedNodes}
 onChange={(composerContent) => onConfigChange(node.id, { composerContent })}
 onDisconnectReference={onDisconnectReference}
 onStartReferenceSelection={onStartReferenceSelection}
 onReorderReferences={(inputOrder) => onConfigChange(node.id, { inputOrder })}
 invalidSourceIds={invalidSourceIds}
 onExpand={() => setPromptExpanded(true)}
 />
 </div>

 {optimizedPrompt.trim() ? (
 <div className="mb-3 shrink-0 cursor-default" onMouseDown={(event) => event.stopPropagation()}>
 <div className="mb-1 flex h-6 items-center justify-between gap-2">
 <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs font-medium" style={{ color: theme.node.muted }}>
 <Wand2 className="size-3 shrink-0" />
 {t("canvas.composer.optimizedTitle")}
 <span className="truncate opacity-60">{optimizedStale ? t("canvas.composer.optimizedStale") : t("canvas.composer.optimizedHint")}</span>
 </span>
 <Button size="small" type="text" className="!h-6 !w-auto !min-w-0 !shrink-0 !px-1.5 !text-xs opacity-60 hover:opacity-100" onClick={() => onConfigChange(node.id, { optimizedPrompt: "" })}>{t("canvas.composer.optimizedClear")}</Button>
 </div>
 <Input.TextArea value={optimizedPrompt} onChange={(event) => onConfigChange(node.id, { optimizedPrompt: event.target.value })} autoSize={{ minRows: 3, maxRows: 7 }} className="!text-xs !leading-5" style={{ background: theme.node.fill, color: theme.node.text }} />
 </div>
 ) : null}

 {invalidSourceIds.length ? (
 <div className="mb-2 flex shrink-0 cursor-default items-start gap-1.5 text-xs leading-4 text-red-500" onMouseDown={(event) => event.stopPropagation()}>
 <Unplug className="mt-0.5 size-3 shrink-0" />
 <span className="min-w-0 flex-1">{t("canvas.configNode.invalidConnections", { count: invalidSourceIds.length })}</span>
 <button type="button" className="shrink-0 cursor-pointer underline decoration-dotted underline-offset-2 transition-opacity hover:opacity-70" onClick={disconnectInvalid}>{t("canvas.configNode.disconnectInvalid")}</button>
 </div>
 ) : null}
 {requiresImageEditModel && !compatibleImageModels.length ? <div className="mb-2 shrink-0 text-xs leading-4 text-red-500">{t("canvas.editors.noCompatibleEditModel")}</div> : null}

 <div className="canvas-generation-settings shrink-0 cursor-default rounded-xl px-2.5 py-2" style={{ background: theme.node.fill }}>
 <CompactGenerationSettings mode={mode} config={config} settings={settings} onChange={updateSettings} />
 </div>

 <div className={`mt-3 grid min-w-0 shrink-0 cursor-default items-center gap-2 ${canOptimize ? "grid-cols-[minmax(0,1fr)_auto_auto]" : "grid-cols-[minmax(0,1fr)_auto]"}`} onMouseDown={(event) => event.stopPropagation()}>
 <ModelPicker className="canvas-compact-control h-9 min-w-0 overflow-hidden" config={config} value={config.model} onChange={changeModel} capability={mode} optionFilter={requiresImageEditModel ? (item) => supportsImageEditModel(config, item, "reference", inputSummary.imageCount) : undefined} onMissingConfig={() => openConfigDialog(true)} fullWidth contained />
 {canOptimize ? (
 <span className="inline-flex shrink-0">
 <Button
 size="small"
 className="!h-9 !w-auto !cursor-pointer !rounded-lg !rounded-r-none !px-2.5"
 icon={<Wand2 className="size-4" />}
 loading={optimizing}
 disabled={isRunning || optimizing || !hasComposerContent}
 onMouseDown={(event) => event.stopPropagation()}
 onClick={optimizePrompt}
 title={t("canvas.composer.optimize")}
 >
 <span className="whitespace-nowrap">{t("canvas.composer.optimizeButton")}</span>
 </Button>
 <Dropdown
 trigger={["click"]}
 disabled={isRunning || optimizing}
 menu={{
 items: [{ key: "light", label: t("canvas.composer.level.light") }, { key: "full", label: t("canvas.composer.level.full") }],
 selectedKeys: [optimizeLevel],
 onClick: ({ key }) => onConfigChange(node.id, { promptOptimizeLevel: key as "light" | "full" }),
 }}
 >
 <Button size="small" className="!h-9 !w-auto !cursor-pointer !rounded-lg !rounded-l-none !border-l-0 !px-1.5" onMouseDown={(event) => event.stopPropagation()} title={t(`canvas.composer.level.${optimizeLevel}`)}>
 <ChevronDown className="size-3.5" />
 </Button>
 </Dropdown>
 </span>
 ) : null}
 <Button
 type="primary"
 size="small"
 className="!h-9 !w-auto !shrink-0 !cursor-pointer !rounded-lg !px-3 !font-semibold"
 danger={isRunning}
 disabled={!isRunning && !canGenerate}
 onMouseDown={(event) => event.stopPropagation()}
 onClick={() => (isRunning ? onStop(node.id) : onGenerate(node.id))}
 >
 <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
 {isRunning ? (
 <>
 <LoaderCircle className="size-4 animate-spin" />
 <Square className="size-3.5 fill-current" />
 <span>{t("canvas.configNode.stop")}</span>
 </>
 ) : (
 <>
 <Play className="size-4" />
 <span>{t("canvas.configNode.generate")}</span>
 </>
 )}
 </span>
 </Button>
 </div>
 <PromptLibraryModal open={libraryOpen} onPick={pickLibraryPrompt} onClose={() => setLibraryOpen(false)} />
 <Modal title={t("canvas.promptPanel.editorTitle")} open={promptExpanded} centered width={780} footer={null} onCancel={() => setPromptExpanded(false)} destroyOnHidden>
 <CanvasConfigComposer
 expanded
 nodeId={node.id}
 nodes={nodes}
 value={node.metadata?.composerContent ?? node.metadata?.prompt ?? ""}
 inputs={inputs}
 connectedNodes={connectedNodes}
 onChange={(composerContent) => onConfigChange(node.id, { composerContent })}
 onDisconnectReference={onDisconnectReference}
 onStartReferenceSelection={(nodeId) => { setPromptExpanded(false); onStartReferenceSelection(nodeId); }}
 onReorderReferences={(inputOrder) => onConfigChange(node.id, { inputOrder })}
 invalidSourceIds={invalidSourceIds}
 onOptimize={canOptimize ? optimizePrompt : undefined}
 optimizing={optimizing}
 />
 {canOptimize ? (
 <div className="mt-3 flex items-center gap-2 text-xs">
 <span style={{ color: theme.node.muted }}>{t("canvas.composer.levelTitle")}</span>
 <Segmented size="small" value={optimizeLevel} onChange={(value) => onConfigChange(node.id, { promptOptimizeLevel: value as "light" | "full" })} options={[{ value: "light", label: t("canvas.composer.level.light") }, { value: "full", label: t("canvas.composer.level.full") }]} />
 </div>
 ) : null}
 {optimizedPrompt.trim() ? (
 <div className="mt-3">
 <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
 <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: theme.node.muted }}>
 <Wand2 className="size-3.5" />
 {t("canvas.composer.optimizedTitle")}
 <span className="opacity-60">{optimizedStale ? t("canvas.composer.optimizedStale") : t("canvas.composer.optimizedHint")}</span>
 </span>
 <Button size="small" type="text" className="!h-7 !w-auto !px-2 !text-xs opacity-70 hover:opacity-100" onClick={() => onConfigChange(node.id, { optimizedPrompt: "" })}>{t("canvas.composer.optimizedClear")}</Button>
 </div>
 <Input.TextArea value={optimizedPrompt} onChange={(event) => onConfigChange(node.id, { optimizedPrompt: event.target.value })} autoSize={{ minRows: 6, maxRows: 16 }} className="!text-xs !leading-5" style={{ background: theme.node.fill, color: theme.node.text }} />
 </div>
 ) : null}
 </Modal>
 </div>
 );
}

function CompactGenerationSettings({ mode, config, settings, onChange }: { mode: CanvasGenerationMode; config: AiConfig; settings: CanvasGenerationSettings; onChange: (patch: Partial<CanvasGenerationSettings>) => void }) {
 const { t } = useTranslation();
 const fieldClass = "canvas-compact-control w-full";
 if (mode === "image") {
 const scale = inferMediaScale(config.size || "auto");
 const ratio = inferMediaRatio(config.size || "auto");
 const apiFormat = resolveModelChannel(config, config.model).apiFormat;
 // 透明底只有 GPT Image 系列认这个参数，其余模型置灰并说明
 const transparentSupported = supportsTransparentBackground(config.model);
 const ratioOptions = mediaRatioOptionsForModel(config.model, apiFormat);
 const scaleOptions = mediaScaleOptionsForModel(config.model, apiFormat);
 const dimensions = readMediaDimensions(config.size || "auto", scale, ratio);
 const pixelSize = `${dimensions.width} × ${dimensions.height} px`;
 const imageCount = getCanvasImageGenerationCount(config.count);
 const applySize = (nextScale: string, nextRatio: string) => onChange({ size: computeMediaSize(nextScale, nextRatio) });
 return <div className="grid min-w-0 grid-cols-6 items-end gap-2">
 <CompactField label={t("settingsPanels.image.aspectRatio")}><Select size="small" className={fieldClass} value={ratio} options={ratioOptions.map((item) => ({ value: item.value, label: item.value === "auto" ? t("settingsPanels.common.auto") : item.value }))} onChange={(value) => applySize(scale, value)} /></CompactField>
 <CompactField label={t("settingsPanels.image.resolution")}><Select size="small" className={fieldClass} value={scale} options={scaleOptions.map((value) => ({ value, label: value === "auto" ? t("settingsPanels.common.auto") : value.toUpperCase() }))} onChange={(value) => applySize(value, ratio === "auto" ? "1:1" : ratio)} /></CompactField>
 <CompactField label={t("settingsPanels.image.pixels")}><div className="canvas-parameter-value" title={pixelSize}>{pixelSize}</div></CompactField>
 <CompactField label={t("settingsPanels.image.count")}><Select size="small" className={fieldClass} value={imageCount} options={[1, 2, 3, 4].map((value) => ({ value, label: String(value) }))} onChange={(count) => onChange({ count })} /></CompactField>
 <CompactField label={t("settingsPanels.image.quality")}><Select size="small" className={fieldClass} value={config.quality || "auto"} options={["auto", "high", "medium", "low"].map((value) => ({ value, label: t(`settingsPanels.common.${value}`) }))} onChange={(quality) => onChange({ quality })} /></CompactField>
 <CompactField label={t("settingsPanels.image.transparent")}><div className="flex h-6 items-center" title={transparentSupported ? t("settingsPanels.image.transparentHint") : t("settingsPanels.image.transparentUnsupported")}><Switch size="small" disabled={!transparentSupported} checked={transparentSupported && config.background === "transparent"} onChange={(checked) => onChange({ background: checked ? "transparent" : "" })} /></div></CompactField>
 </div>;
 }
 if (mode === "video") {
 const resolution = parseVideoResolution(config.vquality);
 const ratio = inferVideoRatio(config.size || "auto");
 const secondsSpec = videoSecondsSpecForModel(config.model);
 const seconds = Number(adaptVideoSecondsToModel(config.videoSeconds, config.model));
 const secondsMarks = secondsSpec.values ? Object.fromEntries(secondsSpec.values.map((value) => [value, `${value}s`])) : { [secondsSpec.min]: `${secondsSpec.min}s`, [secondsSpec.max]: `${secondsSpec.max}s` };
 const applySize = (nextResolution: string, nextRatio: string) => onChange({ vquality: nextResolution, size: computeVideoSize(nextResolution, nextRatio) });
 return <div className="grid min-w-0 grid-cols-5 items-end gap-2">
 <CompactField label={t("settingsPanels.video.ratio")}><Select size="small" className={fieldClass} value={ratio} options={videoRatioOptions.map((item) => ({ value: item.value, label: item.value === "auto" ? t("settingsPanels.common.auto") : item.value }))} onChange={(value) => applySize(resolution, value)} /></CompactField>
 <CompactField label={t("settingsPanels.video.quality")}><Select size="small" className={fieldClass} value={resolution} options={["480", "720", "1080"].map((value) => ({ value, label: `${value}p` }))} onChange={(value) => applySize(value, ratio)} /></CompactField>
 <CompactField label={t("settingsPanels.video.seconds")}>
 <Popover trigger="click" placement="bottom" overlayClassName="canvas-seconds-popover" content={<div className="w-60 px-1 pb-1 pt-3" onMouseDown={(event) => event.stopPropagation()}><Slider min={secondsSpec.min} max={secondsSpec.max} step={secondsSpec.step} marks={secondsMarks} value={seconds} tooltip={{ formatter: (value) => `${value}s` }} onChange={(value) => onChange({ seconds: String(value) })} /></div>}>
 <button type="button" className="canvas-parameter-trigger" onMouseDown={(event) => event.stopPropagation()}><span>{seconds}s</span><span className="text-xs opacity-45">{secondsSpec.min}–{secondsSpec.max}s</span></button>
 </Popover>
 </CompactField>
 <CompactField label={t("settingsPanels.video.mode")}><Select size="small" className={fieldClass} value={config.videoMode || "frames"} options={["frames", "reference"].map((value) => ({ value, label: t(`settingsPanels.video.modes.${value}`) }))} onChange={(videoMode) => onChange({ videoMode })} /></CompactField>
 <CompactField label={t("settingsPanels.video.generateAudio")}><Select size="small" className={fieldClass} value={config.videoGenerateAudio || "false"} options={[{ value: "true", label: t("common.on") }, { value: "false", label: t("common.off") }]} onChange={(generateAudio) => onChange({ generateAudio })} /></CompactField>
 </div>;
 }
 if (mode === "audio") return <div className="flex items-end gap-2">
 <CompactField label={t("settingsPanels.audio.voice")}><Select size="small" className={fieldClass} value={config.audioVoice || "alloy"} options={audioVoiceOptions} onChange={(audioVoice) => onChange({ audioVoice })} /></CompactField>
 <CompactField label={t("settingsPanels.audio.format")}><Select size="small" className={fieldClass} value={config.audioFormat || "mp3"} options={audioFormatOptions} onChange={(audioFormat) => onChange({ audioFormat })} /></CompactField>
 <CompactField label={t("settingsPanels.audio.speed")}><InputNumber size="small" className={fieldClass} min={0.25} max={4} step={0.05} value={Number(config.audioSpeed) || 1} onChange={(value) => onChange({ audioSpeed: String(value || 1) })} /></CompactField>
 <CompactField className="flex-[2]" label={t("settingsPanels.audio.instructions")}><Input size="small" value={config.audioInstructions || ""} placeholder={t("settingsPanels.audio.instructionsPlaceholder")} onChange={(event) => onChange({ audioInstructions: event.target.value })} /></CompactField>
 </div>;
 return <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-end gap-2">
 <CompactField label={t("settingsPanels.text.reasoning")}><Segmented size="small" block className="canvas-config-mode canvas-reasoning-mode" value={config.reasoningEffort || "auto"} options={["auto", "low", "medium", "high", "xhigh"].map((value) => ({ value, label: t(`settingsPanels.common.${value}`) }))} onChange={(reasoningEffort) => onChange({ reasoningEffort: reasoningEffort as ReasoningEffort })} aria-label={t("settingsPanels.text.reasoning")} /></CompactField>
 <CompactField label={t("settingsPanels.text.count")}><InputNumber size="small" className={fieldClass} min={1} max={15} value={settings.textCount || 1} onChange={(value) => onChange({ textCount: Number(value) || 1 })} /></CompactField>
 </div>;
}

function CompactField({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
 return <label className={`min-w-0 ${className || "flex-1"}`}><span className="mb-1 block truncate whitespace-nowrap text-xs leading-4 opacity-60" title={label}>{label}</span>{children}</label>;
}

function buildNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasGenerationMode): AiConfig {
 const settings = getNodeGenerationSettings(node, mode);
 return {
 ...globalConfig,
 model: resolveModelForCapability(globalConfig, settings.model, mode),
 reasoningEffort: settings.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
 quality: settings.quality || (mode === "image" ? defaultConfig.quality : globalConfig.quality || defaultConfig.quality),
 size: settings.size || (mode === "image" ? defaultConfig.size : globalConfig.size || defaultConfig.size),
 background: settings.background ?? globalConfig.background ?? defaultConfig.background,
 videoSeconds: adaptVideoSecondsToModel(settings.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds, resolveModelForCapability(globalConfig, settings.model, mode)),
 vquality: settings.vquality || globalConfig.vquality || defaultConfig.vquality,
 videoGenerateAudio: settings.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
 videoWatermark: "false",
 videoMode: settings.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
 audioVoice: settings.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
 audioFormat: settings.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
 audioSpeed: settings.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
 audioInstructions: settings.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
 count: String(mode === "image" ? getCanvasImageGenerationCount(settings.count || globalConfig.canvasImageCount || globalConfig.count) : settings.count || globalConfig.count || defaultConfig.count),
 };
}

function inputSummaryText(mode: CanvasGenerationMode, summary: CanvasConfigNodePanelProps["inputSummary"], t: TFunction, invalidCount = 0) {
 const values = [
  summary.textCount ? t("canvas.configNode.textSummary", { count: summary.textCount }) : "",
  mode !== "audio" && summary.imageCount ? t("canvas.configNode.imageSummary", { count: summary.imageCount }) : "",
  mode === "video" && summary.videoCount ? t("canvas.configNode.videoSummary", { count: summary.videoCount }) : "",
  (mode === "video" || mode === "audio") && summary.audioCount ? t("canvas.configNode.audioSummary", { count: summary.audioCount }) : "",
 ].filter(Boolean);
 if (values.length) return values.join(" · ");
 // 挂着线却说「等待连接素材」是自相矛盾的：这里说清楚「有输入，但用不了」
 return invalidCount ? t("canvas.configNode.invalidOnly", { count: invalidCount }) : t("canvas.configNode.waitingInput");
}
