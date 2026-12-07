import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { imageToDataUrl } from "@/services/image-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasGenerationMode } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import { optimizeStudioPrompt, STUDIO_OPTIMIZE_SYSTEM_PROMPT } from "./studio-prompt";

const REFERENCE_TOKEN = /@\[node:([^\]]+)\]/g;
const IMAGE_LABEL_PATTERN = /(?:图片|Image)\s*(\d+)/gi;
const OTHER_REF_PATTERN = /\[\[REF_(\d+)\]\]/g;

const VIDEO_SYSTEM_PROMPT = [
    "你是视频提示词优化助手。用户会给一句粗略的镜头或画面描述。",
    "你的任务：把它补成一段可以直接发给视频生成模型的完整提示词。",
    "",
    "规则：",
    "1. 使用与用户输入相同的语言：中文输入就输出中文，英文输入就输出英文，不要翻译。",
    "2. 保留用户已经写明的全部内容与约束：主体、动作、台词/文案、风格、构图、时长节奏要求，都按原样保留，不改写意思。",
    "3. 只补视频画面必需但缺失的动态信息：主体动作的起承过程、景别与运镜方式（如缓推、跟拍、平移、固定机位）、光线与材质细节、环境氛围与节奏连贯性；不要新增用户没有提到的角色、剧情反转、文字或品牌。",
    "4. 提示词里出现的「图片1」/「Image 1」指向附带的首尾帧或参考图，`[[REF_N]]` 是画布引用标记，都必须原样保留，不要替换、翻译或新增编号。",
    "5. 写成连续的一到两段散文：不要分点、不要时间轴、不要标题、不要解释、不要前后缀、不要引号、不要 Markdown 代码块。",
    "6. 长度适中：中文约 80–180 字，英文约 60–120 词，描写具体克制，不要堆砌空泛形容词。",
    "",
    "只输出提示词本身。",
].join("\n");

const TEXT_SYSTEM_PROMPT = [
    "你是表达优化助手。把用户的需求或提问改写得更清晰、具体、有条理，让大模型更容易准确执行。",
    "",
    "规则：",
    "1. 使用与用户输入相同的语言：中文输入就输出中文，英文输入就输出英文，不要翻译。",
    "2. 严格保留用户的原意、事实、数字、专有名词和全部明确要求，不得新增未经用户说明的事实或要求，不改变任务类型，不替用户做决定。",
    "3. 只修正含糊、口语化、重复和语病，必要时补上让指令更可执行的措辞（如对象、目标、输出要求）。",
    "4. 提示词里出现的「图片1」/「Image 1」以及 `[[REF_N]]` 是画布引用标记，必须原样保留，不要替换、翻译或删除。",
    "5. 只输出改写后的文本本身：不要解释、不要前后缀、不要引号、不要 Markdown 代码块。",
].join("\n");

const AUDIO_SYSTEM_PROMPT = [
    "你是口播与配音文案润色助手。用户输入的是即将交给语音合成（TTS）朗读的台词。",
    "",
    "规则：",
    "1. 使用与用户输入相同的语言：中文输入就输出中文，英文输入就输出英文，不要翻译。",
    "2. 只做轻度口播润色：修正语病、拗口表达、断句与标点停顿，让朗读更自然顺口。",
    "3. 严格保留原文的核心意思、事实、人名、品牌、数字和专有名词；不要凭空扩写新内容，也不要删减关键信息。",
    "4. `[[REF_N]]` 是画布引用标记，必须原样保留，不要修改或删除。",
    "5. 只输出可直接朗读的正文：不要加括号舞台说明、语气标注、标题、解释、引号或 Markdown 代码块。",
].join("\n");

const MODE_SYSTEM_PROMPT: Partial<Record<CanvasGenerationMode, string>> = {
    video: VIDEO_SYSTEM_PROMPT,
    text: TEXT_SYSTEM_PROMPT,
    audio: AUDIO_SYSTEM_PROMPT,
};

export type CanvasPromptReferenceInput = { nodeId: string; image: ReferenceImage };

export type CanvasPromptOptimizeInput = {
    /** 输入框原文，可能含 @[node:x] 引用。 */
    prompt: string;
    mode?: CanvasGenerationMode;
    references: CanvasPromptReferenceInput[];
    signal?: AbortSignal;
};

/**
 * 画布的提示词 / 表达优化，底层复用自由生图的 `optimizeStudioPrompt`。
 *
 * - `image`：与自由生图完全一致的通用画面提示词补全；
 * - `video`：补全动作、运镜与画面节奏；
 * - `text`：与对话工作台一致的表达清晰化润色；
 * - `audio`：不改原意、不扩写的轻度口播润色。
 *
 * 画布特有的 `@[node:id]` 引用在发送前映射为「图片N」或 `[[REF_N]]`，
 * 返回后再精确还原回原节点 token，防止芯片丢失或误把普通文本变成引用。
 */
export async function optimizeCanvasPrompt(config: AiConfig, input: CanvasPromptOptimizeInput): Promise<string> {
    const mode = input.mode ?? "image";
    // 音频模式不传参考图；其余模式剔除不可读图片并最多取前 4 张，与 optimizeStudioPrompt 顺序一致
    const readable = mode === "audio"
        ? []
        : (await Promise.all(input.references.map(async (item) => ({ ...item, dataUrl: await imageToDataUrl(item.image).catch(() => "") }))))
              .filter((item) => item.dataUrl)
              .slice(0, 4);

    const imageNodeIds = readable.map((item) => item.nodeId);
    const referencedImageIndexes = new Set<number>();
    const otherNodeIds: string[] = [];

    const normalizedPrompt = input.prompt.replace(REFERENCE_TOKEN, (_, nodeId: string) => {
        const imageIndex = imageNodeIds.indexOf(nodeId);
        if (imageIndex >= 0) {
            referencedImageIndexes.add(imageIndex);
            return imageReferenceLabel(imageIndex);
        }
        let otherIndex = otherNodeIds.indexOf(nodeId);
        if (otherIndex < 0) {
            otherIndex = otherNodeIds.length;
            otherNodeIds.push(nodeId);
        }
        return `[[REF_${otherIndex + 1}]]`;
    });

    const readyReferences: ReferenceImage[] = readable.map((item) => ({ ...item.image, dataUrl: item.dataUrl, storageKey: undefined }));
    const baseSystemPrompt = MODE_SYSTEM_PROMPT[mode];
    // 生图模式默认复用自由生图提示词；仅当正文含非图片节点占位 [[REF_N]] 时补一句原样保留约束
    const systemPrompt = baseSystemPrompt
        ?? (otherNodeIds.length
            ? `${STUDIO_OPTIMIZE_SYSTEM_PROMPT}\n\n补充规则：原文中出现的 \`[[REF_N]]\` 是画布引用标记，必须原样保留，不得修改、翻译或删除。`
            : undefined);

    let optimized = await optimizeStudioPrompt(config, {
        prompt: normalizedPrompt,
        references: readyReferences,
        systemPrompt,
        signal: input.signal,
    });

    if (referencedImageIndexes.size) {
        optimized = optimized.replace(IMAGE_LABEL_PATTERN, (match, indexText: string) => {
            const index = Number(indexText) - 1;
            const nodeId = referencedImageIndexes.has(index) ? imageNodeIds[index] : undefined;
            return nodeId ? `@[node:${nodeId}]` : match;
        });
    }

    if (otherNodeIds.length) {
        optimized = optimized.replace(OTHER_REF_PATTERN, (match, indexText: string) => {
            const nodeId = otherNodeIds[Number(indexText) - 1];
            return nodeId ? `@[node:${nodeId}]` : match;
        });
    }

    return optimized;
}
