export type SyncEntityKind = "canvas_project" | "asset" | "prompt" | "ecom_style" | "settings";

export interface D1PreparedStatementLike {
    bind(...values: unknown[]): D1PreparedStatementLike;
    first<T = Record<string, unknown>>(): Promise<T | null>;
    all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
    run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseLike {
    prepare(query: string): D1PreparedStatementLike;
    batch(statements: D1PreparedStatementLike[]): Promise<unknown[]>;
}

export interface R2ObjectLike {
    key: string;
    size: number;
    etag: string;
    httpEtag: string;
    httpMetadata?: { contentType?: string };
}

export interface R2ObjectBodyLike extends R2ObjectLike {
    body: ReadableStream;
    text(): Promise<string>;
}

export interface R2BucketLike {
    get(key: string): Promise<R2ObjectBodyLike | null>;
    put(
        key: string,
        value: ReadableStream | ArrayBuffer | string | Blob | null,
        options?: { httpMetadata?: { contentType?: string } },
    ): Promise<R2ObjectLike>;
    delete(keys: string | string[]): Promise<void>;
}

export interface WorkerEnv {
    ASSETS: { fetch(request: Request): Promise<Response> };
    DB: D1DatabaseLike;
    MEDIA_BUCKET: R2BucketLike;
    CF_ACCESS_TEAM_DOMAIN: string;
    CF_ACCESS_AUD: string;
    ANALYTICS_GA4_ID?: string;
    ANALYTICS_BAIDU_ID?: string;
    DEV_USER_EMAIL?: string;
}

export interface WorkerExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
}

export interface SyncChangeInput {
    kind: SyncEntityKind;
    id: string;
    baseRevision?: number;
    updatedAt: string;
    deletedAt?: string | null;
    contentHash: string;
    payload?: unknown;
}

export interface SyncEntityRecord {
    kind: SyncEntityKind;
    id: string;
    revision: number;
    updatedAt: string;
    deletedAt: string | null;
    contentHash: string;
    updatedBy: string | null;
    payload: unknown;
}
