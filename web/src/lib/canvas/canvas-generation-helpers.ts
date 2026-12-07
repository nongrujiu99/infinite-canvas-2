import { defaultConfig, resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import i18n from "@/i18n";
import { supportsTransparentBackground } from "@/lib/image-model-capabilities";
import { inferMediaScale } from "@/lib/media-size";
import { ensureImagePreview, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { resolveMediaUrl } from "@/services/file-storage";
import { imageMetadata, referenceUrl } from "@/lib/canvas/canvas-node-factory";
import type { NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasGenerationSettings, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

export function imageExtension(dataUrl: string) {
    return dataUrl.match(/^data:image[/]([^;]+)/)?.[1] || dataUrl.match(/image[/]([^;]+)/)?.[1] || "png";
}

export function audioExtension(mimeType?: string) {
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

export function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

export async function resolveMetadataReferences(metadata: CanvasNodeMetadata) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            const dataUrl = url.startsWith("image:") ? await resolveImageUrl(url, "") : url;
            return dataUrl ? { id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: url.startsWith("image:") ? url : undefined } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

export async function hydrateCanvasImages(nodes: CanvasNodeData[]) {
    return Promise.all(
        nodes.map(async (node) => {
            const metadata = node.metadata;
            const content = metadata?.content;
            if ((node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) && metadata?.storageKey) return { ...node, metadata: { ...metadata, content: await resolveMediaUrl(metadata.storageKey, content) } };
            if (node.type !== CanvasNodeType.Image || !metadata || !content) return node;
            const images = await Promise.all(
                (metadata.images || []).map(async (image) => {
                    if (!image.content) return image;
                    void ensureImagePreview(image.storageKey);
                    return { ...image, content: await resolveImageUrl(image.storageKey, image.content) };
                }),
            );
            // 版本历史里存的是当时的 blob URL，刷新后会失效，得按 storageKey 重新解析
            const editHistory = metadata.editHistory?.length
                ? await Promise.all(
                      metadata.editHistory.map(async (version) => {
                          if (!version.storageKey) return version;
                          void ensureImagePreview(version.storageKey);
                          return { ...version, content: await resolveImageUrl(version.storageKey, version.content) };
                      }),
                  )
                : metadata.editHistory;
            if (metadata.storageKey) {
                void ensureImagePreview(metadata.storageKey);
                return { ...node, metadata: { ...metadata, content: await resolveImageUrl(metadata.storageKey, content), images, editHistory } };
            }
            if (!content.startsWith("data:image/")) return node;
            // 单张图读不出来不能把整张画布带崩（例如 SVG data URL 解码失败），降级为直接用原串渲染
            const uploaded = await uploadImage(content).catch(() => null);
            return uploaded
                ? { ...node, metadata: { ...metadata, ...imageMetadata(uploaded), images, editHistory } }
                : { ...node, metadata: { ...metadata, images, editHistory } };
        }),
    );
}

export function getGenerationCount(count: string) {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

export function getCanvasImageGenerationCount(count: string | number | undefined) {
    return Math.max(1, Math.min(4, Math.floor(Math.abs(Number(count)) || 1)));
}

export function getInputSummary(inputs: NodeGenerationInput[]) {
    const resources = [...new Map(inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).map((input) => [input.nodeId, input])).values()];
    return {
        textCount: resources.filter((input) => input.type === "text").length,
        imageCount: resources.filter((input) => input.type === "image").length,
        videoCount: resources.filter((input) => input.type === "video").length,
        audioCount: resources.filter((input) => input.type === "audio").length,
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasGenerationMode): AiConfig {
    const settings = getNodeGenerationSettings(node, mode);
    const model = resolveModelForCapability(config, settings.model, mode);
    const size = settings.size || (mode === "image" ? defaultConfig.size : config.size || defaultConfig.size);
    const imageScale = mode === "image" ? inferMediaScale(size) : "auto";
    const background = mode === "image" && !supportsTransparentBackground(model) ? "" : settings.background ?? config.background ?? defaultConfig.background;
    return {
        ...config,
        model,
        reasoningEffort: "auto",
        quality: mode === "image" ? imageScale : settings.quality || config.quality || defaultConfig.quality,
        size,
        background,
        videoSeconds: settings.seconds || config.videoSeconds || defaultConfig.videoSeconds,
        vquality: settings.vquality || config.vquality || defaultConfig.vquality,
        videoGenerateAudio: settings.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: mode === "video" ? "false" : settings.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        videoMode: settings.videoMode || config.videoMode || defaultConfig.videoMode,
        audioVoice: settings.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        audioFormat: settings.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: settings.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: settings.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        count: String(mode === "image" ? getCanvasImageGenerationCount(settings.count || config.canvasImageCount || config.count) : settings.count || config.count || defaultConfig.count),
    };
}

export function getNodeGenerationSettings(node: CanvasNodeData | undefined, mode: CanvasGenerationMode): CanvasGenerationSettings {
    if (!node?.metadata) return {};
    const stored = node.metadata.generationSettings?.[mode];
    if (stored) return stored;
    const metadata = node.metadata;
    return {
        model: metadata.model,
        reasoningEffort: metadata.reasoningEffort,
        quality: metadata.quality,
        size: metadata.size,
        background: metadata.background,
        count: metadata.count,
        textCount: metadata.textCount,
        seconds: metadata.seconds,
        vquality: metadata.vquality,
        generateAudio: metadata.generateAudio,
        watermark: metadata.watermark,
        videoMode: metadata.videoMode,
        audioVoice: metadata.audioVoice,
        audioFormat: metadata.audioFormat,
        audioSpeed: metadata.audioSpeed,
        audioInstructions: metadata.audioInstructions,
    };
}

export function hasResumableVideoTask(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Video && Boolean(node.metadata?.videoTaskId) && !node.metadata?.content;
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[]) {
    return nodes.map((node) =>
        node.metadata?.status === "loading"
            ? hasResumableVideoTask(node)
                ? node
                : {
                      ...node,
                      metadata: {
                          ...node.metadata,
                          status: "error" as const,
                          errorDetails: i18n.t("canvas.generation.interrupted"),
                          images: node.metadata.images?.map((image) => (image.status === "loading" ? { ...image, status: "error" as const, errorDetails: i18n.t("canvas.generation.interrupted") } : image)),
                          texts: node.metadata.texts?.map((text) => (text.status === "loading" ? { ...text, status: "error" as const, errorDetails: i18n.t("canvas.generation.interrupted") } : text)),
                      },
                  }
            : node,
    );
}

export function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === i18n.t("common.requestCanceled") || error.name === "AbortError");
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === CanvasNodeType.Config) return node;
        connections.filter((connection) => connection.toNodeId === id).forEach((connection) => queue.push(connection.fromNodeId));
    }
    return null;
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null) {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
        },
    ];
}

export function isAudioFile(file: File) {
    return file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name);
}

/** 生图实际使用的提示词。 */
export function resolveNodePrompt(node: CanvasNodeData | undefined) {
    return node?.metadata?.composerContent || node?.metadata?.prompt || "";
}

export function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal = params.horizontalAngle === 0 ? i18n.t("canvas.generation.front") : params.horizontalAngle > 0 ? i18n.t("canvas.generation.rotateRight", { angle: params.horizontalAngle }) : i18n.t("canvas.generation.rotateLeft", { angle: Math.abs(params.horizontalAngle) });
    const pitch = params.pitchAngle === 0 ? i18n.t("canvas.generation.level") : params.pitchAngle > 0 ? i18n.t("canvas.generation.topDown", { angle: params.pitchAngle }) : i18n.t("canvas.generation.lowAngle", { angle: Math.abs(params.pitchAngle) });
    return i18n.t("canvas.generation.angleLabel", { horizontal, pitch, distance: params.cameraDistance.toFixed(1), lens: i18n.t(params.wideAngle ? "canvas.editors.wide" : "canvas.editors.standard") });
}

export function buildAnglePrompt(params: CanvasImageAngleParams) {
    return i18n.t("canvas.generation.anglePrompt", { angle: buildAngleLabel(params) });
}
