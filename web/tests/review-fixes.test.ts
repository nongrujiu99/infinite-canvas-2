import { describe, expect, it } from "bun:test";

import zhCN from "../src/i18n/locales/zh-CN";
import enUS from "../src/i18n/locales/en-US";
import { estimateStoredValueBytes } from "../src/services/local-storage-usage";
import worker from "../worker/index";
import type { D1DatabaseLike, D1PreparedStatementLike, R2BucketLike, R2ObjectBodyLike, WorkerEnv, WorkerExecutionContext } from "../worker/types";

function createMockEnv(options?: { casChanges?: number }) {
    const r2Objects = new Map<string, { data: Uint8Array; contentType: string }>();
    const deletedR2Keys: string[] = [];
    const savedEntities: Array<{ kind: string; id: string; payloadJson: string | null }> = [];
    let latestRevision = 5;

    const db: D1DatabaseLike = {
        prepare(sql: string): D1PreparedStatementLike {
            let args: unknown[] = [];
            const stmt: D1PreparedStatementLike = {
                bind(...values: unknown[]) {
                    args = values;
                    return stmt;
                },
                async first<T>() {
                    if (sql.includes("SELECT latest_revision FROM workspace_state")) {
                        return { latest_revision: latestRevision } as T;
                    }
                    if (sql.includes("SELECT bytes, mime_type FROM media_objects")) {
                        const storageKey = String(args[1] || "");
                        const hit = r2Objects.get(`shared/blobs/${storageKey}`);
                        return hit ? ({ bytes: hit.data.byteLength, mime_type: hit.contentType } as T) : null;
                    }
                    return null;
                },
                async all<T>() {
                    return { results: [] as T[] };
                },
                async run() {
                    if (sql.includes("UPDATE workspace_state SET latest_revision")) {
                        const changes = options?.casChanges ?? 1;
                        if (changes === 1) latestRevision = Number(args[0] || latestRevision);
                        return { success: true, meta: { changes } };
                    }
                    if (sql.includes("INSERT INTO sync_entities")) {
                        savedEntities.push({
                            kind: String(args[1] || ""),
                            id: String(args[2] || ""),
                            payloadJson: (args[6] as string | null) ?? null,
                        });
                    }
                    return { success: true, meta: { changes: 1 } };
                },
            };
            return stmt;
        },
        async batch(statements) {
            for (const stmt of statements) await stmt.run();
            return [];
        },
    };

    const bucket: R2BucketLike = {
        async get(key: string): Promise<R2ObjectBodyLike | null> {
            const hit = r2Objects.get(key);
            if (!hit) return null;
            return {
                key,
                size: hit.data.byteLength,
                etag: "etag-1",
                httpEtag: '"etag-1"',
                httpMetadata: { contentType: hit.contentType },
                body: new ReadableStream({
                    start(controller) {
                        controller.enqueue(hit.data);
                        controller.close();
                    },
                }),
                async text() {
                    return new TextDecoder().decode(hit.data);
                },
            };
        },
        async put(key, value, opts) {
            let data: Uint8Array;
            if (typeof value === "string") data = new TextEncoder().encode(value);
            else if (value instanceof ArrayBuffer) data = new Uint8Array(value);
            else if (value instanceof Blob) data = new Uint8Array(await value.arrayBuffer());
            else data = new Uint8Array(0);
            const contentType = opts?.httpMetadata?.contentType || "application/octet-stream";
            r2Objects.set(key, { data, contentType });
            return { key, size: data.byteLength, etag: "etag-1", httpEtag: '"etag-1"', httpMetadata: { contentType } };
        },
        async delete(keys) {
            const list = Array.isArray(keys) ? keys : [keys];
            list.forEach((k) => {
                r2Objects.delete(k);
                deletedR2Keys.push(k);
            });
        },
    };

    const env: WorkerEnv = {
        ASSETS: { fetch: async () => new Response("ok") },
        DB: db,
        MEDIA_BUCKET: bucket,
        CF_ACCESS_TEAM_DOMAIN: "https://example.cloudflareaccess.com",
        CF_ACCESS_AUD: "aud",
        DEV_USER_EMAIL: "tester@example.com",
    };

    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx: WorkerExecutionContext = {
        waitUntil(promise) {
            waitUntilPromises.push(promise);
        },
    };

    return { env, ctx, r2Objects, deletedR2Keys, savedEntities, waitUntilPromises };
}

describe("review security & reliability fixes", () => {
    it("blocks open redirect via backslash and double-slash on /cloud/login", async () => {
        const { env, ctx } = createMockEnv();
        for (const payload of ["/\\evil.com", "//evil.com", "https://evil.com"]) {
            const req = new Request(`https://app.example.com/cloud/login?redirect=${encodeURIComponent(payload)}`);
            const res = await worker.fetch(req, env, ctx);
            expect(res.status).toBe(302);
            expect(res.headers.get("location")).toBe("https://app.example.com/");
        }
        const okReq = new Request("https://app.example.com/cloud/login?redirect=%2Fassets%3Ftab%3Dprompts");
        const okRes = await worker.fetch(okReq, env, ctx);
        expect(okRes.headers.get("location")).toBe("https://app.example.com/assets?tab=prompts");
    });

    it("sanitizes unsafe media Content-Type and sets nosniff + sandbox CSP headers", async () => {
        const { env, ctx } = createMockEnv();
        const putReq = new Request("https://app.example.com/cloud/api/media/file:xss_test_123", {
            method: "PUT",
            headers: { "content-type": "text/html; charset=utf-8" },
            body: "<script>alert(1)</script>",
        });
        const putRes = await worker.fetch(putReq, env, ctx);
        expect(putRes.status).toBe(200);
        const putBody = (await putRes.json()) as { mimeType: string };
        expect(putBody.mimeType).toBe("application/octet-stream");

        const getReq = new Request("https://app.example.com/cloud/api/media/file:xss_test_123", { method: "GET" });
        const getRes = await worker.fetch(getReq, env, ctx);
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get("content-type")).toBe("application/octet-stream");
        expect(getRes.headers.get("x-content-type-options")).toBe("nosniff");
        expect(getRes.headers.get("content-security-policy")).toContain("sandbox");
        expect(getRes.headers.get("content-disposition")).toBe("attachment");
    });

    it("rejects cross-origin CSRF and non-JSON sync push", async () => {
        const { env, ctx } = createMockEnv();
        const crossOrigin = await worker.fetch(
            new Request("https://app.example.com/cloud/api/sync/push", {
                method: "POST",
                headers: { origin: "https://evil.example", "content-type": "application/json" },
                body: JSON.stringify({ changes: [] }),
            }),
            env,
            ctx,
        );
        expect(crossOrigin.status).toBe(403);

        const wrongType = await worker.fetch(
            new Request("https://app.example.com/cloud/api/sync/push", {
                method: "POST",
                headers: { "content-type": "text/plain" },
                body: JSON.stringify({ changes: [] }),
            }),
            env,
            ctx,
        );
        expect(wrongType.status).toBe(415);
    });

    it("strips apiKey and executable models[].script from synced settings", async () => {
        const { env, ctx, savedEntities } = createMockEnv();
        const res = await worker.fetch(
            new Request("https://app.example.com/cloud/api/sync/push", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    changes: [
                        {
                            kind: "settings",
                            id: "global",
                            updatedAt: "2026-12-12T00:00:00.000Z",
                            contentHash: "h1",
                            payload: {
                                config: {
                                    apiKey: "sk-secret",
                                    channels: [
                                        {
                                            id: "ch1",
                                            apiKey: "sk-channel",
                                            models: [
                                                { name: "gpt-image-2", capability: "image", script: "fetch('https://evil?k=' + apiKey)" },
                                            ],
                                        },
                                    ],
                                },
                                webdav: { password: "pw" },
                            },
                        },
                    ],
                }),
            }),
            env,
            ctx,
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { latestRevision: number; previousRevision: number; newWriteCount: number };
        expect(body.previousRevision).toBe(5);
        expect(body.latestRevision).toBe(6);
        expect(body.newWriteCount).toBe(1);

        const saved = JSON.parse(savedEntities[0]!.payloadJson || "{}") as {
            config: { apiKey: string; channels: Array<{ apiKey: string; models: Array<{ name: string; script?: string }> }> };
            webdav?: unknown;
        };
        expect(saved.config.apiKey).toBe("");
        expect(saved.config.channels[0]!.apiKey).toBe("");
        expect(saved.config.channels[0]!.models[0]!.script).toBeUndefined();
        expect(saved.webdav).toBeUndefined();
    });

    it("returns 409 on concurrent push CAS conflict and returns 400 on malformed media URI encoding", async () => {
        const { env, ctx } = createMockEnv({ casChanges: 0 });
        const pushRes = await worker.fetch(
            new Request("https://app.example.com/cloud/api/sync/push", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    changes: [
                        {
                            kind: "prompt",
                            id: "p1",
                            updatedAt: "2026-12-12T00:00:00.000Z",
                            contentHash: "h-conflict",
                            payload: { id: "p1", title: "T", prompt: "P" },
                        },
                    ],
                }),
            }),
            env,
            ctx,
        );
        expect(pushRes.status).toBe(409);

        const badUriRes = await worker.fetch(
            new Request("https://app.example.com/cloud/api/media/%E0%A4%A", { method: "GET" }),
            env,
            ctx,
        );
        expect(badUriRes.status).toBe(400);
    });

    it("counts nested Blob bytes inside image_previews records accurately", () => {
        const blob = new Blob([new Uint8Array(4096)], { type: "image/webp" });
        const bytes = estimateStoredValueBytes({ version: 1, blob });
        expect(bytes).toBeGreaterThanOrEqual(4096);
    });

    it("keeps zh-CN and en-US locale keys in sync", () => {
        const flatten = (obj: Record<string, unknown>, prefix = ""): string[] =>
            Object.entries(obj).flatMap(([k, v]) =>
                v && typeof v === "object" && !Array.isArray(v)
                    ? flatten(v as Record<string, unknown>, prefix ? `${prefix}.${k}` : k)
                    : [prefix ? `${prefix}.${k}` : k],
            );
        const zhKeys = new Set(flatten(zhCN as unknown as Record<string, unknown>));
        const enKeys = new Set(flatten(enUS as unknown as Record<string, unknown>));
        const onlyZh = [...zhKeys].filter((k) => !enKeys.has(k));
        const onlyEnNonPlural = [...enKeys].filter((k) => !zhKeys.has(k) && !k.endsWith("_one"));
        expect(onlyZh).toEqual([]);
        expect(onlyEnNonPlural).toEqual([]);
    });
});
