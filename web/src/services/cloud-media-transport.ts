export const MAX_MEDIA_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MEDIA_TRANSFER_CONCURRENCY = 3;
export const MEDIA_TRANSFER_TIMEOUT_MS = 120_000;
export const SYNC_MAX_RETRIES = 2;

const RETRY_DELAYS_MS = [1_000, 2_500];

let cloudMediaEnabled = false;
let activeTransfers = 0;
const transferWaiters: Array<() => void> = [];
const inflightDownloads = new Map<string, Promise<Blob | null>>();
let unauthorizedHandler: (() => void) | null = null;

export function setCloudMediaEnabled(enabled: boolean) {
    cloudMediaEnabled = enabled;
}

export function isCloudMediaEnabled() {
    return cloudMediaEnabled;
}

export function onCloudUnauthorized(handler: (() => void) | null) {
    unauthorizedHandler = handler;
}

export function cloudMediaUrl(storageKey: string) {
    return `/cloud/api/media/${encodeURIComponent(storageKey)}`;
}

async function withConcurrencySlot<T>(task: () => Promise<T>): Promise<T> {
    if (activeTransfers >= MEDIA_TRANSFER_CONCURRENCY) {
        await new Promise<void>((resolve) => transferWaiters.push(resolve));
    }
    activeTransfers += 1;
    try {
        return await task();
    } finally {
        activeTransfers -= 1;
        const next = transferWaiters.shift();
        if (next) next();
    }
}

function sleep(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number) {
    return status === 408 || status === 429 || status >= 500;
}

export async function fetchWithTimeoutAndRetry(
    input: string,
    init: RequestInit,
    timeoutMs: number,
    maxRetries = SYNC_MAX_RETRIES,
): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error("Request timed out")), timeoutMs);
        try {
            const response = await fetch(input, {
                ...init,
                credentials: "same-origin",
                redirect: "manual",
                signal: controller.signal,
            });
            clearTimeout(timer);

            if (response.type === "opaqueredirect" || response.status === 401 || response.status === 302) {
                cloudMediaEnabled = false;
                unauthorizedHandler?.();
                const authError = new Error("CLOUD_AUTH_EXPIRED");
                authError.name = "CloudAuthError";
                throw authError;
            }

            if (!response.ok && isRetryableStatus(response.status) && attempt < maxRetries) {
                await sleep(RETRY_DELAYS_MS[attempt] ?? 2_500);
                continue;
            }
            return response;
        } catch (error) {
            clearTimeout(timer);
            lastError = error;
            if (error instanceof Error && error.name === "CloudAuthError") throw error;
            if (attempt < maxRetries) {
                await sleep(RETRY_DELAYS_MS[attempt] ?? 2_500);
                continue;
            }
        }
    }
    throw lastError instanceof Error ? lastError : new Error("Network request failed");
}

export async function fetchCloudMediaBlob(storageKey: string): Promise<Blob | null> {
    if (!cloudMediaEnabled || typeof window === "undefined" || !storageKey) return null;
    const existing = inflightDownloads.get(storageKey);
    if (existing) return existing;

    const promise = withConcurrencySlot(async () => {
        try {
            const response = await fetchWithTimeoutAndRetry(
                cloudMediaUrl(storageKey),
                { method: "GET" },
                MEDIA_TRANSFER_TIMEOUT_MS,
            );
            if (response.status === 404 || !response.ok) return null;
            return await response.blob();
        } catch {
            return null;
        } finally {
            inflightDownloads.delete(storageKey);
        }
    });

    inflightDownloads.set(storageKey, promise);
    return promise;
}

export async function uploadCloudMediaBlob(storageKey: string, blob: Blob): Promise<"uploaded" | "oversized"> {
    if (blob.size > MAX_MEDIA_UPLOAD_BYTES) return "oversized";
    return await withConcurrencySlot<"uploaded" | "oversized">(async () => {
        const response = await fetchWithTimeoutAndRetry(
            cloudMediaUrl(storageKey),
            {
                method: "PUT",
                headers: {
                    "content-type": blob.type || "application/octet-stream",
                },
                body: blob,
            },
            MEDIA_TRANSFER_TIMEOUT_MS,
        );
        if (response.status === 413) return "oversized";
        if (!response.ok) {
            throw new Error(`Upload media failed (${response.status})`);
        }
        return "uploaded";
    });
}
