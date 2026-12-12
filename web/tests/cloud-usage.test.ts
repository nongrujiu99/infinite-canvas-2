import { expect, test } from "bun:test";

import worker from "../worker/index";
import type { WorkerEnv } from "../worker/types";

function createMockEnv(): WorkerEnv {
    return {
        ASSETS: { fetch: async () => new Response("ok") },
        CF_ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com",
        CF_ACCESS_AUD: "aud-test",
        DEV_USER_EMAIL: "tester@example.com",
        MEDIA_BUCKET: {
            get: async () => null,
            put: async (key) => ({ key, size: 0, etag: "e", httpEtag: "e" }),
            delete: async () => undefined,
        },
        DB: {
            batch: async () => [],
            prepare(query: string) {
                return {
                    bind() {
                        return this;
                    },
                    async first<T>() {
                        if (query.includes("FROM workspace_state")) {
                            return { latest_revision: 12, updated_at: "2026-12-12T07:00:00.000Z" } as T;
                        }
                        if (query.includes("SELECT updated_by")) {
                            return { updated_by: "tester@example.com" } as T;
                        }
                        return null;
                    },
                    async all<T>() {
                        if (query.includes("FROM sync_entities")) {
                            return {
                                results: [
                                    { kind: "canvas_project", active_count: 3, deleted_count: 1, inline_bytes: 12000, r2_payload_count: 1 },
                                    { kind: "prompt", active_count: 5, deleted_count: 0, inline_bytes: 4000, r2_payload_count: 0 },
                                ] as T[],
                            };
                        }
                        if (query.includes("FROM media_objects")) {
                            return {
                                results: [
                                    { category: "image", file_count: 8, total_bytes: 2_400_000 },
                                    { category: "video", file_count: 1, total_bytes: 5_000_000 },
                                ] as T[],
                            };
                        }
                        return { results: [] as T[] };
                    },
                    async run() {
                        return { success: true };
                    },
                };
            },
        },
    };
}

test("GET /cloud/api/usage returns aggregated D1 entity counts, R2 media bytes, and workspace metadata", async () => {
    const env = createMockEnv();
    const response = await worker.fetch(new Request("https://nodeter.com/cloud/api/usage"), env, {
        waitUntil: () => undefined,
    });
    expect(response.status).toBe(200);
    const data = (await response.json()) as Record<string, unknown>;
    expect(data.workspaceId).toBe("shared");
    expect(data.latestRevision).toBe(12);
    expect(data.lastUpdatedBy).toBe("tester@example.com");
    expect(data.inlineBytes).toBe(16000);
    expect(data.mediaBytes).toBe(7_400_000);
    expect(data.totalBytes).toBe(7_416_000);
    expect(data.entityCount).toBe(8);
    expect(data.deletedEntityCount).toBe(1);
    expect(data.r2PayloadCount).toBe(1);
    expect(data.mediaCount).toBe(9);
});
