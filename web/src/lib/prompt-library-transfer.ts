import { saveAs } from "file-saver";

import { blobStorageKey } from "@/lib/content-hash";
import { createZip, readZip } from "@/lib/zip";
import { getImageBlob, setImageBlob, uploadImage } from "@/services/image-storage";
import type { SavedPrompt } from "@/stores/use-prompt-library-store";

export type PromptLibraryExportAsset = {
    storageKey: string;
    path: string;
    mimeType: string;
    bytes: number;
};

export type PromptLibraryExportItem = {
    id?: string;
    title: string;
    prompt: string;
    category: string;
    tags: string[];
    coverUrl?: string;
    coverStorageKey?: string;
    createdAt?: string;
    updatedAt?: string;
};

export type PromptLibraryExportFile = {
    app: "infinite-canvas";
    kind: "prompt-library";
    version: 1;
    exportedAt: string;
    prompts: PromptLibraryExportItem[];
    files: PromptLibraryExportAsset[];
};

export type ImportedPromptDraft = {
    id?: string;
    title: string;
    prompt: string;
    category: string;
    tags: string[];
    coverUrl: string;
    coverStorageKey?: string;
    createdAt?: string;
    updatedAt?: string;
};

/**
 * 将提示词库与关联封面图片打包为单个 ZIP 导出。
 * 同一张图按 storageKey 去重只打包一次；找不到原图时跳过该图但保留提示词文本。
 */
export async function buildPromptLibraryExportZip(prompts: SavedPrompt[]): Promise<Blob> {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const assets: PromptLibraryExportAsset[] = [];
    const packedKeys = new Set<string>();

    const packBlob = (storageKey: string, blob: Blob) => {
        if (packedKeys.has(storageKey)) return;
        packedKeys.add(storageKey);
        const path = `images/${safeFileName(storageKey)}.${imageExtension(blob.type)}`;
        assets.push({ storageKey, path, mimeType: blob.type || "image/png", bytes: blob.size });
        zipFiles.push({ name: path, data: blob });
    };

    const exportedPrompts: PromptLibraryExportItem[] = await Promise.all(
        prompts.map(async (item) => {
            let coverStorageKey = item.coverStorageKey || undefined;
            let coverUrl = item.coverUrl || "";

            if (coverStorageKey) {
                const blob = await getImageBlob(coverStorageKey).catch(() => null);
                if (blob) {
                    packBlob(coverStorageKey, blob);
                    // 导入时会按 coverStorageKey 还原本地图片，不写会话级 blob: 地址
                    coverUrl = "";
                } else if (coverUrl.startsWith("blob:")) {
                    coverUrl = "";
                }
            } else if (coverUrl) {
                const blob = await fetchCoverBlob(coverUrl);
                if (blob) {
                    coverStorageKey = await blobStorageKey("image", blob);
                    packBlob(coverStorageKey, blob);
                    coverUrl = "";
                } else if (coverUrl.startsWith("blob:")) {
                    coverUrl = "";
                }
            }

            return {
                id: item.id,
                title: item.title,
                prompt: item.prompt,
                category: item.category || "",
                tags: Array.isArray(item.tags) ? item.tags : [],
                ...(coverStorageKey ? { coverStorageKey } : {}),
                ...(coverUrl ? { coverUrl } : {}),
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
            };
        }),
    );

    const payload: PromptLibraryExportFile = {
        app: "infinite-canvas",
        kind: "prompt-library",
        version: 1,
        exportedAt: new Date().toISOString(),
        prompts: exportedPrompts,
        files: assets,
    };

    return createZip([{ name: "prompts.json", data: JSON.stringify(payload, null, 2) }, ...zipFiles]);
}

export async function exportPromptLibrary(prompts: SavedPrompt[], fileName = "prompt-library") {
    const zip = await buildPromptLibraryExportZip(prompts);
    const date = new Date().toISOString().slice(0, 10);
    saveAs(zip, `${safeFileName(fileName)}-${date}.zip`);
}

/**
 * 从导出的 ZIP（含封面图片）或纯 JSON 解析提示词，并将图片恢复到本地 IndexedDB。
 */
export async function parsePromptLibraryImportFile(file: Blob & { name?: string }): Promise<ImportedPromptDraft[]> {
    const isJson = file.type === "application/json" || Boolean(file.name && /\.json$/i.test(file.name));
    if (isJson) {
        return normalizeImportedItems(parseJsonPrompts(await file.text()), new Map());
    }

    const zip = await readZip(file);
    const manifest = zip.get("prompts.json");
    if (!manifest) throw new Error("missing prompts.json");

    const parsed = JSON.parse(await manifest.text()) as Partial<PromptLibraryExportFile>;
    if (!Array.isArray(parsed.prompts)) throw new Error("invalid prompts.json");

    const restoredUrls = new Map<string, string>();
    const files = Array.isArray(parsed.files) ? parsed.files : [];
    await Promise.all(
        files.map(async (asset) => {
            if (!asset?.storageKey || !asset?.path || !asset.storageKey.startsWith("image:")) return;
            const blob = zip.get(asset.path);
            if (!blob) return;
            const typedBlob = blob.type ? blob : blob.slice(0, blob.size, asset.mimeType || "image/png");
            const url = await setImageBlob(asset.storageKey, typedBlob);
            restoredUrls.set(asset.storageKey, url);
        }),
    );

    return normalizeImportedItems(parsed.prompts, restoredUrls);
}

function parseJsonPrompts(text: string): PromptLibraryExportItem[] {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) return parsed as PromptLibraryExportItem[];
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { prompts?: unknown }).prompts)) {
        return (parsed as { prompts: PromptLibraryExportItem[] }).prompts;
    }
    throw new Error("invalid prompts json");
}

async function normalizeImportedItems(items: unknown[], restoredUrls: Map<string, string>): Promise<ImportedPromptDraft[]> {
    const results: ImportedPromptDraft[] = [];
    for (const raw of items) {
        if (!raw || typeof raw !== "object") continue;
        const record = raw as Record<string, unknown>;
        const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
        if (!prompt) continue;
        const title = typeof record.title === "string" && record.title.trim() ? record.title.trim() : prompt.slice(0, 28);
        const category = typeof record.category === "string" ? record.category.trim() : "";
        const tags = Array.isArray(record.tags)
            ? Array.from(new Set(record.tags.filter((tag): tag is string => typeof tag === "string").map((tag) => tag.trim()).filter(Boolean)))
            : [];
        const rawKey = typeof record.coverStorageKey === "string" && record.coverStorageKey.startsWith("image:") ? record.coverStorageKey : undefined;
        let coverStorageKey = rawKey && restoredUrls.has(rawKey) ? rawKey : undefined;
        let coverUrl = coverStorageKey ? restoredUrls.get(coverStorageKey) || "" : typeof record.coverUrl === "string" ? record.coverUrl.trim() : "";

        // 兼容在 JSON 里直接塞 data:image/... 的封面：顺手落到本地 IndexedDB
        if (!coverStorageKey && coverUrl.startsWith("data:image/")) {
            const uploaded = await uploadImage(coverUrl).catch(() => null);
            if (uploaded?.storageKey) {
                coverStorageKey = uploaded.storageKey;
                coverUrl = uploaded.url;
            }
        } else if (coverUrl.startsWith("blob:") && !coverStorageKey) {
            coverUrl = "";
        }

        results.push({
            id: typeof record.id === "string" && record.id.trim() ? record.id.trim() : undefined,
            title,
            prompt,
            category,
            tags,
            coverUrl,
            ...(coverStorageKey ? { coverStorageKey } : {}),
            createdAt: typeof record.createdAt === "string" ? record.createdAt : undefined,
            updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : undefined,
        });
    }
    return results;
}

async function fetchCoverBlob(url: string): Promise<Blob | null> {
    if (!url || (!url.startsWith("data:") && !url.startsWith("blob:") && !/^https?:\/\//i.test(url))) return null;
    try {
        const response = await fetch(url);
        if (!response.ok) return null;
        const blob = await response.blob();
        return blob.size > 0 ? blob : null;
    } catch {
        return null;
    }
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function imageExtension(mimeType: string) {
    if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("svg")) return "svg";
    return "png";
}
