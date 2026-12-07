import { FULL_TRIM, trimImageContent, type TrimRect } from "@/lib/ecom/image-trim";
import { parseAspectRatio } from "@/lib/ecom/framing";
import type { EcomSubjectBox } from "@/types/ecom";

/**
 * 把产品按「画面构图」框摆进一张成片尺寸的白底画布。
 *
 * 为什么要有这一步：提示词里写「占宽 62%、中心距左 40%」对模型只是弱约束，
 * 它常常照着自己的审美重新构图。把布局先画进输入图，模型看到的就已经是最终位置，
 * 只剩「换背景」这件事要做，位置与大小基本能咬住。
 */

/** 合成画布的长边上限：够模型看清产品，又不会让请求体过大。 */
const MAX_EDGE = 2048;

function framePixelSize(ratio: string, target?: { width: number; height: number } | null) {
    if (target?.width && target?.height) {
        const longest = Math.max(target.width, target.height);
        const scale = Math.min(1, MAX_EDGE / longest);
        return { width: Math.max(8, Math.round(target.width * scale)), height: Math.max(8, Math.round(target.height * scale)) };
    }
    const aspect = parseAspectRatio(ratio);
    return aspect >= 1 ? { width: MAX_EDGE, height: Math.max(8, Math.round(MAX_EDGE / aspect)) } : { width: Math.max(8, Math.round(MAX_EDGE * aspect)), height: MAX_EDGE };
}

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        if (/^https?:\/\//i.test(src)) image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("image load failed"));
        image.src = src;
    });
}

export type FramedComposeInput = {
    /** 产品图（原始主图，带白边也行）。 */
    source: string;
    /** 画布上拖出来的框，百分比制。 */
    box: EcomSubjectBox;
    /** 输出比例，如 "3:4"。 */
    ratio: string;
    /** 输出像素尺寸；给得出就按它合成，位置与成片一格一格对得上。 */
    size?: { width: number; height: number } | null;
    /** 自己量过的边界，省一次重复分析。 */
    trim?: TrimRect | null;
};

/**
 * 检测源图是否为透明抠图 PNG（边框像素中透明占比 > 25%）。
 * 只有真抠图才能自动产出干净的编辑 mask；白底/实拍图不生成 mask，避免留下硬白边。
 */
function hasTransparentBackground(image: HTMLImageElement): boolean {
    const scale = Math.min(1, 96 / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return false;
    context.drawImage(image, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    let total = 0;
    let clear = 0;
    const check = (x: number, y: number) => {
        total += 1;
        if (data[(y * width + x) * 4 + 3] < 24) clear += 1;
    };
    for (let x = 0; x < width; x += 2) {
        check(x, 0);
        check(x, height - 1);
    }
    for (let y = 0; y < height; y += 2) {
        check(0, y);
        check(width - 1, y);
    }
    return total > 0 && clear / total > 0.25;
}

/**
 * 为透明抠图生成与合成画布同像素尺寸的 OpenAI 编辑 mask PNG：
 * 产品主体区域不透明（锁定位置与尺寸），周围场景区域完全透明（由模型重绘）。
 * 轮廓微缩 2px，让环境光和接触阴影能自然包裹产品边缘，避免生硬贴纸感。
 */
function buildSubjectMaskDataUrl(
    image: HTMLImageElement,
    crop: TrimRect,
    frame: { width: number; height: number },
    rect: { left: number; top: number; width: number; height: number },
): string | undefined {
    const canvas = document.createElement("canvas");
    canvas.width = frame.width;
    canvas.height = frame.height;
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    const inset = Math.min(3, Math.max(1, Math.round(Math.min(rect.width, rect.height) * 0.008)));
    context.drawImage(
        image,
        crop.left * image.naturalWidth,
        crop.top * image.naturalHeight,
        crop.width * image.naturalWidth,
        crop.height * image.naturalHeight,
        rect.left + inset,
        rect.top + inset,
        Math.max(4, rect.width - inset * 2),
        Math.max(4, rect.height - inset * 2),
    );
    context.globalCompositeOperation = "source-in";
    context.fillStyle = "#000000";
    context.fillRect(0, 0, frame.width, frame.height);
    return canvas.toDataURL("image/png");
}

/** 产品在合成画布里的精确百分比边界，给 `[Framing]` 提供四边留白，避免模型只凭中心点把产品拉回居中。 */
export type FramedPixelRect = { left: number; top: number; width: number; height: number };

/**
 * 合成结果是一张「成片比例 + 产品已在正确位置」的白底图；
 * 若原图本身是透明抠图 PNG，同时返回同尺寸编辑 mask 并以无损 PNG 输出合成图，保证 /images/edits 格式完全对齐。
 * 失败（跨域、解码异常、画布不可用）时返回 null，调用方退回原始产品图，不影响出图。
 */
export async function composeFramedProduct({
    source,
    box,
    ratio,
    size,
    trim,
}: FramedComposeInput): Promise<{ dataUrl: string; maskDataUrl?: string; trim: TrimRect | null; frameRect: FramedPixelRect } | null> {
    try {
        const image = await loadImage(source);
        if (!image.naturalWidth || !image.naturalHeight) return null;

        const crop = trim ?? (await trimImageContent(source)) ?? FULL_TRIM;
        const frame = framePixelSize(ratio, size);
        const canvas = document.createElement("canvas");
        canvas.width = frame.width;
        canvas.height = frame.height;
        const context = canvas.getContext("2d");
        if (!context) return null;

        // 白底：模型把它当「待填充的空白」，比透明背景稳
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, frame.width, frame.height);

        const cropWidth = crop.width * image.naturalWidth;
        const cropHeight = crop.height * image.naturalHeight;
        let targetWidth = Math.max(8, (box.w / 100) * frame.width);
        // 高度按产品本体比例推，绝不为了填满去拉伸
        let targetHeight = Math.max(8, (targetWidth * cropHeight) / cropWidth);

        // 兜底：旧存档或换比例前的框可能放不下，按高度上限等比收回，位置保持在中心
        const maxHeight = frame.height * 0.96;
        if (targetHeight > maxHeight) {
            const k = maxHeight / targetHeight;
            targetWidth *= k;
            targetHeight *= k;
        }

        const centerX = (box.cx / 100) * frame.width;
        const centerY = (box.cy / 100) * frame.height;
        // 产品必须整件落在画面里：宁可整体平移，也不切角
        const left = clamp(centerX - targetWidth / 2, 0, Math.max(0, frame.width - targetWidth));
        const top = clamp(centerY - targetHeight / 2, 0, Math.max(0, frame.height - targetHeight));

        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(image, crop.left * image.naturalWidth, crop.top * image.naturalHeight, cropWidth, cropHeight, left, top, targetWidth, targetHeight);

        const maskDataUrl = hasTransparentBackground(image)
            ? buildSubjectMaskDataUrl(image, crop, frame, { left, top, width: targetWidth, height: targetHeight })
            : undefined;
        const frameRect: FramedPixelRect = {
            left: Math.round((left / frame.width) * 100),
            top: Math.round((top / frame.height) * 100),
            width: Math.round((targetWidth / frame.width) * 100),
            height: Math.round((targetHeight / frame.height) * 100),
        };
        // 带 mask 走 /images/edits 时主图必须是同尺寸 PNG，否则部分 OpenAI 兼容端点会忽略或拒收 mask
        const dataUrl = maskDataUrl ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.94);

        return { dataUrl, maskDataUrl, trim: trim ?? crop, frameRect };
    } catch {
        return null;
    }
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}
