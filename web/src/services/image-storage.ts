import localforage from "localforage";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { blobStorageKey } from "@/lib/content-hash";
import { fetchCloudMediaBlob } from "@/services/cloud-media-transport";
import { withLocalProxy } from "@/stores/use-config-store";
import { createImageThumbnail } from "@/lib/image-thumbnail";
import { decodeBase64Bytes, normalizeDataUrlMime, normalizeImageMimeType } from "@/lib/image-mime";

export type UploadedImage = {
    url: string;
    storageKey?: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

const store = localforage.createInstance({ name: "infinite-canvas", storeName: "image_files" });
const previewStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_previews" });
const imageLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_generation_logs" });
const videoLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "video_generation_logs" });
const objectUrls = new Map<string, string>();
const previewUrls = new Map<string, string>();
const queuedPreviewKeys = new Set<string>();
const previewListeners = new Set<() => void>();
let previewRevision = 0;
let previewQueue: Promise<unknown> = Promise.resolve();
const IMAGE_PREVIEW_VERSION = 1;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const IMAGE_REMOTE_LOAD_TIMEOUT_MS = 10 * 60_000;
const IMAGE_DECODE_TIMEOUT_MS = 10_000;
const IMAGE_RESPONSE_ERROR = "ImageResponseError";
const IMAGE_TIMEOUT_ERROR = "ImageTimeoutError";
const IMAGE_FETCH_ERROR = "ImageFetchError";

type StoredImagePreview = { version: number; blob?: Blob };

type ImageReadOptions = { signal?: AbortSignal };

export async function uploadImage(input: string | Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    if (typeof input !== "string") return storeImage(input, options);
    if (/^data:/i.test(input)) {
        const match = input.match(/^data:([^;,]*)(?:;[^,]*)*;base64,(.+)$/is);
        if (!match) {
            // 非 base64 的 data URL（例如 URL 编码的 SVG）交给浏览器 fetch 原生解码
            return storeImage(await (await fetch(input, { signal: options?.signal })).blob(), options);
        }
        let bytes: ReturnType<typeof decodeBase64Bytes>;
        try {
            bytes = decodeBase64Bytes(match[2]);
        } catch {
            throw new Error(i18n.t("common.imageReadFailed"));
        }
        const mime = normalizeImageMimeType(match[1], match[2]);
        return storeImage(new Blob([bytes], { type: mime }), options);
    }

    let blob: Blob;
    try {
        blob = await fetchImageBlob(input, options);
    } catch (error) {
        if (options?.signal?.aborted || isNamedError(error, IMAGE_RESPONSE_ERROR) || isNamedError(error, IMAGE_TIMEOUT_ERROR) || !/^https?:\/\//i.test(input)) throw error;
        const meta = await loadImageMeta(input, options, IMAGE_REMOTE_LOAD_TIMEOUT_MS);
        if (!meta) throw error;
        return { url: input, width: meta.width, height: meta.height, bytes: 0, mimeType: "" };
    }
    return storeImage(blob, options);
}

async function storeImage(blob: Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    const storageKey = await blobStorageKey("image", blob);
    const hadExisting = Boolean(objectUrls.has(storageKey) || (await store.getItem<Blob>(storageKey).catch(() => null)));
    const tempUrl = URL.createObjectURL(blob);
    try {
        const meta = await loadImageMeta(tempUrl, options);
        if (!meta) throw new Error(i18n.t("common.imageReadFailed"));
        throwIfAborted(options?.signal);
        await store.setItem(storageKey, blob);
        throwIfAborted(options?.signal);
        const existingUrl = objectUrls.get(storageKey);
        const url = existingUrl || tempUrl;
        if (existingUrl) URL.revokeObjectURL(tempUrl);
        else objectUrls.set(storageKey, url);
        await storeImagePreview(storageKey, blob);
        return { url, storageKey, width: meta.width, height: meta.height, bytes: blob.size, mimeType: blob.type.startsWith("image/") ? blob.type : "" };
    } catch (error) {
        if (objectUrls.get(storageKey) === tempUrl) objectUrls.delete(storageKey);
        URL.revokeObjectURL(tempUrl);
        if (!hadExisting) await store.removeItem(storageKey).catch(() => undefined);
        throw error;
    }
}

async function fetchImageBlob(url: string, options?: ImageReadOptions) {
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    if (options?.signal?.aborted) abort();
    else options?.signal?.addEventListener("abort", abort, { once: true });
    const timer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, IMAGE_DOWNLOAD_TIMEOUT_MS);
    try {
        const response = await fetch(withLocalProxy(url), { signal: controller.signal });
        if (!response.ok) throw namedError(IMAGE_RESPONSE_ERROR);
        return await response.blob();
    } catch (error) {
        if (timedOut) throw namedError(IMAGE_TIMEOUT_ERROR);
        if (options?.signal?.aborted) throw abortReason(options.signal);
        throw describeImageFetchError(url, error);
    } finally {
        window.clearTimeout(timer);
        options?.signal?.removeEventListener("abort", abort);
    }
}

/**
 * fetch 抛 TypeError（浏览器里就是 `Failed to fetch`）时换成能读懂的原因。
 * 最常见的是 `blob:` 地址过期——页面刷新后上一轮生成的 object URL 全部作废，
 * 而历史附件 / 历史结果图里存的正是这种地址。别把这个英文原生错误直接弹给用户。
 */
function describeImageFetchError(url: string, error: unknown) {
    if (!(error instanceof TypeError)) return error;
    const detail = error.message || "Failed to fetch";
    const failure = new Error(
        url.startsWith("blob:")
            ? i18n.t("common.imageUrlExpired")
            : i18n.t("common.imageFetchFailed", { detail }),
    );
    failure.name = IMAGE_FETCH_ERROR;
    return failure;
}

function loadImageMeta(url: string, options?: ImageReadOptions, timeoutMs = IMAGE_DECODE_TIMEOUT_MS) {
    return new Promise<{ width: number; height: number } | null>((resolve, reject) => {
        if (options?.signal?.aborted) return reject(abortReason(options.signal));
        const image = new Image();
        let settled = false;
        const finish = (value: { width: number; height: number } | null) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            options?.signal?.removeEventListener("abort", abort);
            image.onload = null;
            image.onerror = null;
            resolve(value);
        };
        const abort = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            image.onload = null;
            image.onerror = null;
            reject(abortReason(options!.signal!));
        };
        const timer = window.setTimeout(() => finish(null), timeoutMs);
        options?.signal?.addEventListener("abort", abort, { once: true });
        image.onload = () => finish(image.naturalWidth && image.naturalHeight ? { width: image.naturalWidth, height: image.naturalHeight } : null);
        image.onerror = () => finish(null);
        image.src = url;
    });
}

function namedError(name: string) {
    const error = new Error(i18n.t("common.imageReadFailed"));
    error.name = name;
    return error;
}

function isNamedError(error: unknown, name: string) {
    return error instanceof Error && error.name === name;
}

function abortReason(signal: AbortSignal) {
    return signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw abortReason(signal);
}

export async function resolveImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await getImageBlob(storageKey);
    if (!blob) return fallback;
    const existing = objectUrls.get(storageKey);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

/**
 * 同步读取内存里已缓存的图片地址。
 *
 * 组件首帧用它初始化 src：缓存命中时直接拿到可用地址，不必先渲染一帧已经失效的
 * dataUrl（会话级 blob: 地址）再等异步 resolve 回填，从而消掉缩略图闪烁。
 */
export function peekImageUrl(storageKey?: string) {
    return storageKey ? objectUrls.get(storageKey) : undefined;
}

/**
 * 图片加载失败时的自愈：绕过可能已失效的内存缓存，从 IndexedDB 重新造一个 blob 地址。
 *
 * resolveImageUrl 命中缓存时不会校验地址是否已被 revoke，一旦缓存里留着失效地址，
 * 组件会一直显示「图片已失效」占位，只有刷新（清空内存）才能恢复。这里强制新建地址
 * 并刷新缓存；刷新后地址字符串必与旧的不同，rc-image 才会重置错误态重新加载。
 * 不主动 revoke 旧地址，避免把仍在同一张图上显示的其他组件一起闪断。
 */
export async function rebuildImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const blob = await getImageBlob(storageKey);
    if (!blob) return fallback;
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function getImageBlob(storageKey: string) {
    const local = await store.getItem<Blob>(storageKey);
    if (local) return local;
    const remote = await fetchCloudMediaBlob(storageKey);
    if (!remote) return null;
    await store.setItem(storageKey, remote);
    void storeImagePreview(storageKey, remote);
    return remote;
}

// 缩略图按图片的 storageKey 另存一份 WebP，只放在本地 IndexedDB 里，不写进节点数据，也不参与导出和 WebDAV 同步。
export function previewUrlFor(storageKey?: string) {
    return storageKey ? previewUrls.get(storageKey) : undefined;
}

// 缩略图在后台补，生成完成后再让用到它的界面重渲染一次。
export function subscribeImagePreviews(listener: () => void) {
    previewListeners.add(listener);
    return () => {
        previewListeners.delete(listener);
    };
}

export function getImagePreviewRevision() {
    return previewRevision;
}

export async function ensureImagePreview(storageKey?: string) {
    if (!storageKey) return undefined;
    const cached = previewUrls.get(storageKey);
    if (cached) return cached;
    const stored = await previewStore.getItem<StoredImagePreview>(storageKey).catch(() => null);
    if (stored?.version === IMAGE_PREVIEW_VERSION) return stored.blob ? cacheImagePreview(storageKey, stored.blob) : undefined;
    queueImagePreview(storageKey);
    return undefined;
}

// 缩略图生成排成一队，避免一次打开大量图片时同时解码。
function queueImagePreview(storageKey: string) {
    if (queuedPreviewKeys.has(storageKey)) return;
    queuedPreviewKeys.add(storageKey);
    previewQueue = previewQueue
        .then(async () => {
            const original = await getImageBlob(storageKey);
            if (original) await storeImagePreview(storageKey, original);
        })
        .catch(() => undefined)
        .finally(() => {
            queuedPreviewKeys.delete(storageKey);
        });
}

async function storeImagePreview(storageKey: string, original: Blob) {
    const preview = await createImageThumbnail(original).catch(() => undefined);
    await previewStore.setItem<StoredImagePreview>(storageKey, { version: IMAGE_PREVIEW_VERSION, blob: preview }).catch(() => undefined);
    return preview ? cacheImagePreview(storageKey, preview) : undefined;
}

function cacheImagePreview(storageKey: string, preview: Blob) {
    const previous = previewUrls.get(storageKey);
    const url = URL.createObjectURL(preview);
    previewUrls.set(storageKey, url);
    if (previous && previous !== url) URL.revokeObjectURL(previous);
    previewRevision += 1;
    previewListeners.forEach((listener) => listener());
    return url;
}

export function clearImagePreviewCache() {
    previewUrls.forEach((url) => URL.revokeObjectURL(url));
    previewUrls.clear();
    queuedPreviewKeys.clear();
    previewRevision += 1;
    previewListeners.forEach((listener) => listener());
}

async function deleteImagePreview(storageKey: string) {
    const url = previewUrls.get(storageKey);
    if (url) URL.revokeObjectURL(url);
    previewUrls.delete(storageKey);
    await previewStore.removeItem(storageKey).catch(() => undefined);
}

export async function setImageBlob(storageKey: string, blob: Blob) {
    await store.setItem(storageKey, blob);
    await deleteImagePreview(storageKey);
    await storeImagePreview(storageKey, blob);
    const previous = objectUrls.get(storageKey);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    if (previous && previous !== url) URL.revokeObjectURL(previous);
    return url;
}

export async function imageToDataUrl(image: { url?: string; dataUrl?: string; storageKey?: string }, options?: ImageReadOptions) {
    // storageKey 是图片本体（IndexedDB blob）的稳定引用；dataUrl / url 多半是会话级 blob: 地址，
    // 页面一刷新就作废，内存缓存里也可能残留被 revoke 的地址。传给模型前一律以原图 blob 为准，
    // 直接读 blob 转 dataURL，不经过任何 blob: 地址，从根上消除「本地地址已失效」。
    if (image.storageKey) {
        const blob = await getImageBlob(image.storageKey);
        if (blob) return normalizeDataUrlMime(await blobToDataUrl(blob));
    }
    const url = image.dataUrl || image.url || "";
    if (!url) return url;
    // 历史数据里可能存着 data:application/octet-stream;base64,…（Blob 的 type 丢失导致），
    // 这类 data URL 会被 Gemini 拒收，统一按文件头纠正成真实图片类型。
    if (url.startsWith("data:")) return normalizeDataUrlMime(url);
    return normalizeDataUrlMime(await blobToDataUrl(await fetchImageBlob(url, options)));
}

export async function deleteStoredImages(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await deleteImagePreview(key);
            await store.removeItem(key);
        }),
    );
}

export async function cleanupUnusedImages(usedData: unknown, extraKeys: Iterable<string> = []) {
    const usedKeys = collectImageStorageKeys(usedData);
    // 外部已知的引用（比如还没 hydration 完的提示词库）单独传进来，不依赖 usedData 的结构
    for (const key of extraKeys) if (key) usedKeys.add(key);
    await Promise.all([
        imageLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
        }),
        videoLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
        }),
    ]);
    const unused: string[] = [];
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unused.push(key);
    });
    const orphanPreviews: string[] = [];
    await previewStore.iterate((_value, key) => {
        if (!usedKeys.has(key)) orphanPreviews.push(key);
    });
    await Promise.all([deleteStoredImages(unused), ...orphanPreviews.map(deleteImagePreview)]);
}

/**
 * 把一份图片 blob 复制成新的 storageKey。
 *
 * 用于「这张图被别的长期资产引用」的场景（提示词库封面、素材封面）：
 * 画布节点后续的编辑、放大、版本回退都会往节点原来的 storageKey 覆盖写，
 * 共用同一个 key 的话，封面会跟着变——用户看到的就是「缩略图过段时间变成了别的图」。
 */
export async function cloneStoredImage(storageKey: string) {
    if (storageKey.includes(":sha256-")) return storageKey;
    const blob = await getImageBlob(storageKey);
    if (!blob) return undefined;
    const nextKey = await blobStorageKey("image", blob);
    await store.setItem(nextKey, blob);
    await storeImagePreview(nextKey, blob);
    return nextKey;
}

export function collectImageStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    for (const [field, item] of Object.entries(value as Record<string, unknown>)) {
        // 除了 storageKey，封面这类派生字段（coverStorageKey）也指向 image_files 里的 blob，
        // 漏掉它们，回收器就会把仍然在用的图片当孤儿删掉
        if (typeof item === "string" && /storageKey$/i.test(field)) {
            if (item.startsWith("image:")) keys.add(item);
            continue;
        }
        if (Array.isArray(item)) item.forEach((child) => collectImageStorageKeys(child, keys));
        else if (item && typeof item === "object") collectImageStorageKeys(item, keys);
    }
    return keys;
}

function blobToDataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error(i18n.t("common.imageReadFailed")));
        reader.readAsDataURL(blob);
    });
}
