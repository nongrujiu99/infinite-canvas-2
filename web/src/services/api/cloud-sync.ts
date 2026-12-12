import { fetchWithTimeoutAndRetry } from "@/services/cloud-media-transport";

export const SYNC_METADATA_TIMEOUT_MS = 15_000;

export type SyncEntityKind = "canvas_project" | "asset" | "prompt" | "ecom_style" | "settings";

export type CloudSessionResponse =
    | { authenticated: false }
    | { authenticated: true; email: string; workspaceId: string };

export type SyncChangePayload = {
    kind: SyncEntityKind;
    id: string;
    baseRevision?: number;
    updatedAt: string;
    deletedAt?: string | null;
    contentHash: string;
    payload?: unknown;
};

export type SyncRemoteEntity = {
    kind: SyncEntityKind;
    id: string;
    revision: number;
    updatedAt: string;
    deletedAt: string | null;
    contentHash: string;
    updatedBy: string | null;
    payload: unknown;
};

export type SyncPullResult = {
    latestRevision: number;
    cursor: number;
    hasMore: boolean;
    entities: SyncRemoteEntity[];
};

export type SyncPushResult = {
    latestRevision: number;
    previousRevision?: number;
    newWriteCount?: number;
    accepted: Array<{ kind: SyncEntityKind; id: string; revision: number }>;
    conflicts: Array<{ kind: SyncEntityKind; id: string; serverEntity: SyncRemoteEntity }>;
};

export type CloudUsageEntityStat = {
    kind: SyncEntityKind;
    activeCount: number;
    deletedCount: number;
    inlineBytes: number;
    r2PayloadCount: number;
};

export type CloudUsageMediaStat = {
    category: "image" | "video" | "audio" | "other";
    count: number;
    bytes: number;
};

export type CloudUsageResponse = {
    workspaceId: string;
    latestRevision: number;
    updatedAt: string | null;
    lastUpdatedBy: string | null;
    totalBytes: number;
    inlineBytes: number;
    mediaBytes: number;
    mediaCount: number;
    entityCount: number;
    deletedEntityCount: number;
    r2PayloadCount: number;
    maxMediaBytes: number;
    entities: CloudUsageEntityStat[];
    media: CloudUsageMediaStat[];
};

export async function fetchCloudSession(): Promise<CloudSessionResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SYNC_METADATA_TIMEOUT_MS);
    try {
        const response = await fetch("/api/session", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
        });
        if (!response.ok) return { authenticated: false };
        const contentType = response.headers.get("content-type") || "";
        if (!contentType.includes("application/json")) return { authenticated: false };
        return (await response.json()) as CloudSessionResponse;
    } catch {
        return { authenticated: false };
    } finally {
        clearTimeout(timer);
    }
}

export async function checkCloudMediaKeys(keys: string[]): Promise<{ existing: string[]; missing: string[] }> {
    if (!keys.length) return { existing: [], missing: [] };
    const response = await fetchWithTimeoutAndRetry(
        "/cloud/api/media/check",
        {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ keys }),
        },
        SYNC_METADATA_TIMEOUT_MS,
    );
    if (!response.ok) throw new Error(`Media check failed (${response.status})`);
    return (await response.json()) as { existing: string[]; missing: string[] };
}

export async function pullCloudChanges(since: number): Promise<SyncPullResult> {
    const response = await fetchWithTimeoutAndRetry(
        `/cloud/api/sync/pull?since=${encodeURIComponent(String(since))}`,
        { method: "GET" },
        SYNC_METADATA_TIMEOUT_MS,
    );
    if (!response.ok) throw new Error(`Sync pull failed (${response.status})`);
    return (await response.json()) as SyncPullResult;
}

export async function pushCloudChanges(changes: SyncChangePayload[]): Promise<SyncPushResult> {
    const response = await fetchWithTimeoutAndRetry(
        "/cloud/api/sync/push",
        {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ changes }),
        },
        SYNC_METADATA_TIMEOUT_MS,
    );
    if (response.status === 409) {
        const conflictError = new Error("SYNC_CONFLICT_RETRY");
        conflictError.name = "CloudSyncConflictError";
        throw conflictError;
    }
    if (!response.ok) throw new Error(`Sync push failed (${response.status})`);
    return (await response.json()) as SyncPushResult;
}

export async function fetchCloudUsage(): Promise<CloudUsageResponse> {
    const response = await fetchWithTimeoutAndRetry("/cloud/api/usage", { method: "GET" }, SYNC_METADATA_TIMEOUT_MS);
    if (!response.ok) throw new Error(`Cloud usage failed (${response.status})`);
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) throw new Error("Cloud usage endpoint unavailable");
    return (await response.json()) as CloudUsageResponse;
}

export function startCloudLogin() {
    if (typeof window === "undefined") return;
    const redirect = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.location.href = `/cloud/login?redirect=${encodeURIComponent(redirect || "/")}`;
}

export function startCloudLogout() {
    if (typeof window === "undefined") return;
    window.location.href = "/cloud/logout";
}
