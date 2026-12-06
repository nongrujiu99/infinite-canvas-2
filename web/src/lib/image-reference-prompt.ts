import { EDIT_INPUT_MAX } from "@/constant/studio/edit";
import type { ReferenceImage } from "@/types/image";

import i18n from "@/i18n";

export function imageReferenceLabel(index: number) {
    return i18n.t("imageReferences.label", { index: index + 1 });
}

export function buildImageReferencePromptText(prompt: string, references: ReferenceImage[]) {
    const text = prompt.trim();
    if (!references.length) return text;
    const labels = references.map((_, index) => imageReferenceLabel(index));
    return i18n.t("imageReferences.promptPrefix", { labels: labels.join(i18n.t("imageReferences.separator")), prompt: text });
}

/**
 * 删掉第 removedIndex 张参考图（0 起）后，把提示词里的「图片N」重新编号。
 *
 * 编号就是提交顺序：删掉第 2 张后，原来的「图片3」会变成第 2 张，提示词还写着
 * 「图片3」就会指空。指向被删那张的编号直接去掉——留着会指向一张不再提交的图，
 * 比留个空位更容易让人以为模型会照它办。最后一张也删掉时全部清掉。
 */
export function renumberImageReferenceLabels(text: string, removedIndex: number, remaining: number) {
    if (!text) return text;
    const labels = labelsOf(EDIT_INPUT_MAX);
    // 正文里一个编号都没有时原样返回：别为了重排去动用户的多余空格与换行
    if (!labels.some((label) => text.includes(label))) return text;
    // 编号是本地化的（中文「图片1」/ 英文「Image 1」），按下标换而不是按数字算
    const pattern = new RegExp(labels.map(escapeRegExp).join("|"), "g");
    if (remaining <= 0) return text.replace(pattern, "").replace(/[ \t]{2,}/g, " ").trim();
    return text
        .replace(pattern, (match) => {
            const index = labels.indexOf(match);
            if (index < 0) return match;
            if (index < removedIndex) return match;
            if (index === removedIndex) return "";
            return labels[index - 1];
        })
        // 标签本身可能带尾随空格；删完后剩下 " 和 图片2…" 这种前导空白，统一收掉
        .replace(/[ \t]{2,}/g, " ")
        .trim();
}

function labelsOf(count: number) {
    return Array.from({ length: count }, (_, index) => imageReferenceLabel(index));
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
