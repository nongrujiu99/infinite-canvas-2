import localforage from "localforage";

import { blobStorageKey } from "@/lib/content-hash";
import { fetchCloudMediaBlob } from "@/services/cloud-media-transport";
import { withLocalProxy } from "@/stores/use-config-store";

export type UploadedFile = { url: string; storageKey: string; bytes: number; mimeType: string; width?: number; height?: number; durationMs?: number };

const store = localforage.createInstance({ name: "infinite-canvas", storeName: "media_files" });
const objectUrls = new Map<string, string>();

export async function uploadMediaFile(input: string | Blob, prefix = "file"): Promise<UploadedFile> {
    let blob: Blob;
    if (typeof input === "string") {
        const response = await fetch(withLocalProxy(input));
        if (!response.ok) throw new Error(`Media fetch failed (${response.status})`);
        blob = await response.blob();
    } else {
        blob = input;
    }
    const storageKey = await blobStorageKey(prefix, blob);
    await store.setItem(storageKey, blob);
    const cachedUrl = objectUrls.get(storageKey);
    const url = cachedUrl || URL.createObjectURL(blob);
    if (!cachedUrl) objectUrls.set(storageKey, url);
    const meta = blob.type.startsWith("video/") ? await readVideoMeta(url) : blob.type.startsWith("audio/") ? await readAudioMeta(url) : {};
    return { url, storageKey, bytes: blob.size, mimeType: blob.type || "application/octet-stream", ...meta };
}

export async function resolveMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await getMediaBlob(storageKey);
    if (!blob) return fallback;
    const existing = objectUrls.get(storageKey);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function getMediaBlob(storageKey: string) {
    const local = await store.getItem<Blob>(storageKey);
    if (local) return local;
    const remote = await fetchCloudMediaBlob(storageKey);
    if (!remote) return null;
    await store.setItem(storageKey, remote);
    return remote;
}

export async function setMediaBlob(storageKey: string, blob: Blob) {
    await store.setItem(storageKey, blob);
    const previous = objectUrls.get(storageKey);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    if (previous && previous !== url) URL.revokeObjectURL(previous);
    return url;
}

export async function deleteStoredMedia(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await store.removeItem(key);
        }),
    );
}

export async function cleanupUnusedMedia(usedData: unknown, extraKeys: Iterable<string> = []) {
    const usedKeys = collectMediaStorageKeys(usedData);
    for (const key of extraKeys) if (key) usedKeys.add(key);
    const unused: string[] = [];
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unused.push(key);
    });
    await deleteStoredMedia(unused);
}

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    // 与图片那边保持一致：认所有 *StorageKey 字段，别只认名字刚好叫 storageKey 的
    for (const [field, item] of Object.entries(value as Record<string, unknown>)) {
        if (typeof item === "string" && /storageKey$/i.test(field)) {
            if (item.includes(":")) keys.add(item);
            continue;
        }
        if (Array.isArray(item)) item.forEach((child) => collectMediaStorageKeys(child, keys));
        else if (item && typeof item === "object") collectMediaStorageKeys(item, keys);
    }
    return keys;
}

function readVideoMeta(url: string) {
    return new Promise<{ width: number; height: number; durationMs?: number }>((resolve) => {
        const video = document.createElement("video");
        const done = () => resolve({ width: video.videoWidth || 1280, height: video.videoHeight || 720, durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : undefined });
        video.onloadedmetadata = done;
        video.onerror = done;
        video.src = url;
    });
}

function readAudioMeta(url: string) {
    return new Promise<{ durationMs?: number }>((resolve) => {
        const audio = document.createElement("audio");
        const done = () => resolve({ durationMs: Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : undefined });
        audio.onloadedmetadata = done;
        audio.onerror = done;
        audio.src = url;
    });
}
