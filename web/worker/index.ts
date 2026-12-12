import { verifyAccessUser } from "./auth";
import type {
    D1PreparedStatementLike,
    SyncChangeInput,
    SyncEntityKind,
    SyncEntityRecord,
    WorkerEnv,
    WorkerExecutionContext,
} from "./types";

const WORKSPACE_ID = "shared";
const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
const INLINE_JSON_THRESHOLD_BYTES = 512 * 1024;
const D1_IN_CLAUSE_BATCH = 80;
const PULL_PAGE_LIMIT = 200;
const VALID_STORAGE_KEY = /^(?:image|file|video|audio):[A-Za-z0-9_-]{6,128}$/;
const ALLOWED_KINDS = new Set<SyncEntityKind>(["canvas_project", "asset", "prompt", "ecom_style", "settings"]);

let localSchemaPromise: Promise<void> | null = null;

type SyncEntityRow = {
    kind: SyncEntityKind;
    id: string;
    revision: number;
    updated_at: string;
    deleted_at: string | null;
    payload_json: string | null;
    payload_r2_key: string | null;
    content_hash: string;
    updated_by: string | null;
};

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            ...extraHeaders,
        },
    });
}

function sanitizeAnalyticsId(raw: string | undefined) {
    return (raw || "").replace(/[^A-Za-z0-9-]/g, "");
}

function safeRedirectPath(raw: string | null) {
    if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
    return raw;
}

function stripCredentialsFromSettings(payload: unknown): unknown {
    if (!payload || typeof payload !== "object") return payload;
    const record = { ...(payload as Record<string, unknown>) };
    if (record.config && typeof record.config === "object") {
        const config: Record<string, unknown> = { ...(record.config as Record<string, unknown>), apiKey: "" };
        if (Array.isArray(config.channels)) {
            config.channels = config.channels.map((channel: unknown) =>
                channel && typeof channel === "object" ? { ...(channel as Record<string, unknown>), apiKey: "" } : channel,
            );
        }
        record.config = config;
    }
    delete record.webdav;
    return record;
}

async function ensureLocalSchema(request: Request, env: WorkerEnv) {
    if (request.headers.get("cf-ray")) return;
    if (!localSchemaPromise) {
        localSchemaPromise = env.DB.batch([
            env.DB.prepare(
                "CREATE TABLE IF NOT EXISTS workspace_state (workspace_id TEXT PRIMARY KEY, latest_revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)",
            ),
            env.DB.prepare(
                "CREATE TABLE IF NOT EXISTS sync_entities (workspace_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, payload_json TEXT, payload_r2_key TEXT, content_hash TEXT NOT NULL, updated_by TEXT, PRIMARY KEY (workspace_id, kind, id))",
            ),
            env.DB.prepare(
                "CREATE INDEX IF NOT EXISTS idx_sync_entities_revision ON sync_entities (workspace_id, revision)",
            ),
            env.DB.prepare(
                "CREATE TABLE IF NOT EXISTS media_objects (workspace_id TEXT NOT NULL, storage_key TEXT NOT NULL, r2_key TEXT NOT NULL, mime_type TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL, last_referenced_at TEXT NOT NULL, uploaded_by TEXT, PRIMARY KEY (workspace_id, storage_key))",
            ),
            env.DB.prepare(
                "INSERT OR IGNORE INTO workspace_state (workspace_id, latest_revision, updated_at) VALUES ('shared', 0, datetime('now'))",
            ),
        ])
            .then(() => undefined)
            .catch((error) => {
                localSchemaPromise = null;
                throw error;
            });
    }
    await localSchemaPromise;
}

async function hydrateEntityRow(env: WorkerEnv, row: SyncEntityRow): Promise<SyncEntityRecord> {
    let payload: unknown = null;
    if (!row.deleted_at) {
        if (row.payload_r2_key) {
            const obj = await env.MEDIA_BUCKET.get(row.payload_r2_key);
            payload = obj ? JSON.parse(await obj.text()) : null;
        } else if (row.payload_json) {
            payload = JSON.parse(row.payload_json);
        }
    }
    return {
        kind: row.kind,
        id: row.id,
        revision: Number(row.revision),
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at,
        contentHash: row.content_hash,
        updatedBy: row.updated_by,
        payload,
    };
}

async function handleMediaCheck(request: Request, env: WorkerEnv) {
    const body = (await request.json().catch(() => null)) as { keys?: unknown } | null;
    const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
    const keys = Array.from(
        new Set(rawKeys.filter((item): item is string => typeof item === "string" && VALID_STORAGE_KEY.test(item))),
    );
    if (!keys.length) return jsonResponse({ existing: [], missing: [] });

    const existingSet = new Set<string>();
    const now = new Date().toISOString();
    const touchStatements: D1PreparedStatementLike[] = [];

    for (let i = 0; i < keys.length; i += D1_IN_CLAUSE_BATCH) {
        const chunk = keys.slice(i, i + D1_IN_CLAUSE_BATCH);
        const placeholders = chunk.map(() => "?").join(", ");
        const rows = await env.DB.prepare(
            `SELECT storage_key FROM media_objects WHERE workspace_id = ? AND storage_key IN (${placeholders})`,
        )
            .bind(WORKSPACE_ID, ...chunk)
            .all<{ storage_key: string }>();
        for (const row of rows.results) existingSet.add(row.storage_key);
    }

    const existing = Array.from(existingSet);
    for (let i = 0; i < existing.length; i += D1_IN_CLAUSE_BATCH) {
        const chunk = existing.slice(i, i + D1_IN_CLAUSE_BATCH);
        const placeholders = chunk.map(() => "?").join(", ");
        touchStatements.push(
            env.DB.prepare(
                `UPDATE media_objects SET last_referenced_at = ? WHERE workspace_id = ? AND storage_key IN (${placeholders})`,
            ).bind(now, WORKSPACE_ID, ...chunk),
        );
    }
    if (touchStatements.length) await env.DB.batch(touchStatements);

    return jsonResponse({
        existing,
        missing: keys.filter((key) => !existingSet.has(key)),
    });
}

async function handleMediaPut(request: Request, env: WorkerEnv, storageKey: string, userEmail: string) {
    if (!VALID_STORAGE_KEY.test(storageKey)) {
        return jsonResponse({ error: "Invalid storageKey" }, 400);
    }
    const declaredLength = Number(request.headers.get("content-length") || "0");
    if (declaredLength > MAX_MEDIA_BYTES) {
        return jsonResponse({ error: "Media file exceeds 50 MB limit", maxBytes: MAX_MEDIA_BYTES }, 413);
    }
    if (!request.body) {
        return jsonResponse({ error: "Empty request body" }, 400);
    }

    const mimeType = request.headers.get("content-type") || "application/octet-stream";
    const r2Key = `${WORKSPACE_ID}/blobs/${storageKey}`;
    const putResult = await env.MEDIA_BUCKET.put(r2Key, request.body, {
        httpMetadata: { contentType: mimeType },
    });

    if (putResult.size > MAX_MEDIA_BYTES) {
        await env.MEDIA_BUCKET.delete(r2Key);
        return jsonResponse({ error: "Media file exceeds 50 MB limit", maxBytes: MAX_MEDIA_BYTES }, 413);
    }

    const now = new Date().toISOString();
    await env.DB.prepare(
        `INSERT INTO media_objects (workspace_id, storage_key, r2_key, mime_type, bytes, created_at, last_referenced_at, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, storage_key) DO UPDATE SET
           mime_type = excluded.mime_type,
           bytes = excluded.bytes,
           last_referenced_at = excluded.last_referenced_at,
           uploaded_by = excluded.uploaded_by`,
    )
        .bind(WORKSPACE_ID, storageKey, r2Key, mimeType, putResult.size, now, now, userEmail)
        .run();

    return jsonResponse({ storageKey, bytes: putResult.size, mimeType });
}

async function handleMediaGet(env: WorkerEnv, storageKey: string) {
    if (!VALID_STORAGE_KEY.test(storageKey)) {
        return jsonResponse({ error: "Invalid storageKey" }, 400);
    }
    const r2Key = `${WORKSPACE_ID}/blobs/${storageKey}`;
    const object = await env.MEDIA_BUCKET.get(r2Key);
    if (!object) {
        return jsonResponse({ error: "Media not found" }, 404);
    }
    const headers = new Headers();
    headers.set("content-type", object.httpMetadata?.contentType || "application/octet-stream");
    headers.set("content-length", String(object.size));
    headers.set("etag", object.httpEtag);
    headers.set(
        "cache-control",
        storageKey.includes(":sha256-") ? "private, max-age=31536000, immutable" : "private, max-age=300",
    );
    return new Response(object.body, { status: 200, headers });
}

async function handleSyncPull(url: URL, env: WorkerEnv) {
    const since = Math.max(0, Number.parseInt(url.searchParams.get("since") || "0", 10) || 0);
    const stateRow = await env.DB.prepare("SELECT latest_revision FROM workspace_state WHERE workspace_id = ?")
        .bind(WORKSPACE_ID)
        .first<{ latest_revision: number }>();
    const latestRevision = Number(stateRow?.latest_revision || 0);

    const rowsRes = await env.DB.prepare(
        `SELECT kind, id, revision, updated_at, deleted_at, payload_json, payload_r2_key, content_hash, updated_by
         FROM sync_entities
         WHERE workspace_id = ? AND revision > ?
         ORDER BY revision ASC
         LIMIT ?`,
    )
        .bind(WORKSPACE_ID, since, PULL_PAGE_LIMIT + 1)
        .all<SyncEntityRow>();

    const hasMore = rowsRes.results.length > PULL_PAGE_LIMIT;
    const pageRows = hasMore ? rowsRes.results.slice(0, PULL_PAGE_LIMIT) : rowsRes.results;
    const entities = await Promise.all(pageRows.map((row) => hydrateEntityRow(env, row)));
    const cursor = hasMore ? entities[entities.length - 1]!.revision : Math.max(latestRevision, since);

    return jsonResponse({
        latestRevision,
        cursor,
        hasMore,
        entities,
    });
}

async function handleSyncPush(request: Request, env: WorkerEnv, ctx: WorkerExecutionContext, userEmail: string) {
    const body = (await request.json().catch(() => null)) as { changes?: unknown } | null;
    const rawChanges = Array.isArray(body?.changes) ? (body.changes as SyncChangeInput[]) : [];
    if (!rawChanges.length) {
        const stateRow = await env.DB.prepare("SELECT latest_revision FROM workspace_state WHERE workspace_id = ?")
            .bind(WORKSPACE_ID)
            .first<{ latest_revision: number }>();
        return jsonResponse({
            latestRevision: Number(stateRow?.latest_revision || 0),
            accepted: [],
            conflicts: [],
        });
    }

    const stateRow = await env.DB.prepare("SELECT latest_revision FROM workspace_state WHERE workspace_id = ?")
        .bind(WORKSPACE_ID)
        .first<{ latest_revision: number }>();
    let nextRevision = Number(stateRow?.latest_revision || 0);

    const accepted: Array<{ kind: SyncEntityKind; id: string; revision: number }> = [];
    const conflicts: Array<{ kind: SyncEntityKind; id: string; serverEntity: SyncEntityRecord }> = [];
    const statements: D1PreparedStatementLike[] = [];
    const obsoleteR2Keys: string[] = [];
    const newlyUploadedR2Keys: string[] = [];

    try {
        for (const change of rawChanges) {
            if (!change || !ALLOWED_KINDS.has(change.kind) || typeof change.id !== "string" || !change.id.trim()) {
                continue;
            }
            const id = change.id.trim();
            const existing = await env.DB.prepare(
                `SELECT kind, id, revision, updated_at, deleted_at, payload_json, payload_r2_key, content_hash, updated_by
                 FROM sync_entities
                 WHERE workspace_id = ? AND kind = ? AND id = ?`,
            )
                .bind(WORKSPACE_ID, change.kind, id)
                .first<SyncEntityRow>();

            const isDelete = Boolean(change.deletedAt);
            if (
                existing &&
                existing.content_hash === change.contentHash &&
                Boolean(existing.deleted_at) === isDelete
            ) {
                accepted.push({ kind: change.kind, id, revision: Number(existing.revision) });
                continue;
            }

            if (
                change.kind === "canvas_project" &&
                !isDelete &&
                existing &&
                !existing.deleted_at &&
                typeof change.baseRevision === "number" &&
                change.baseRevision > 0 &&
                Number(existing.revision) > change.baseRevision
            ) {
                conflicts.push({
                    kind: change.kind,
                    id,
                    serverEntity: await hydrateEntityRow(env, existing),
                });
                continue;
            }

            nextRevision += 1;
            const now = new Date().toISOString();
            const updatedAt = change.updatedAt || now;
            const deletedAt = isDelete ? change.deletedAt || now : null;
            let payloadJson: string | null = null;
            let payloadR2Key: string | null = null;

            if (!isDelete) {
                const sanitized =
                    change.kind === "settings" ? stripCredentialsFromSettings(change.payload) : change.payload;
                const serialized = JSON.stringify(sanitized ?? null);
                const byteLength = new TextEncoder().encode(serialized).byteLength;
                if (byteLength > INLINE_JSON_THRESHOLD_BYTES) {
                    payloadR2Key = `${WORKSPACE_ID}/payloads/${change.kind}/${encodeURIComponent(id)}/${nextRevision}.json`;
                    await env.MEDIA_BUCKET.put(payloadR2Key, serialized, {
                        httpMetadata: { contentType: "application/json; charset=utf-8" },
                    });
                    newlyUploadedR2Keys.push(payloadR2Key);
                } else {
                    payloadJson = serialized;
                }
            }

            if (existing?.payload_r2_key && existing.payload_r2_key !== payloadR2Key) {
                obsoleteR2Keys.push(existing.payload_r2_key);
            }

            statements.push(
                env.DB.prepare(
                    `INSERT INTO sync_entities (workspace_id, kind, id, revision, updated_at, deleted_at, payload_json, payload_r2_key, content_hash, updated_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT (workspace_id, kind, id) DO UPDATE SET
                       revision = excluded.revision,
                       updated_at = excluded.updated_at,
                       deleted_at = excluded.deleted_at,
                       payload_json = excluded.payload_json,
                       payload_r2_key = excluded.payload_r2_key,
                       content_hash = excluded.content_hash,
                       updated_by = excluded.updated_by`,
                ).bind(
                    WORKSPACE_ID,
                    change.kind,
                    id,
                    nextRevision,
                    updatedAt,
                    deletedAt,
                    payloadJson,
                    payloadR2Key,
                    change.contentHash || "",
                    userEmail,
                ),
            );
            accepted.push({ kind: change.kind, id, revision: nextRevision });
        }

        if (statements.length) {
            statements.push(
                env.DB.prepare(
                    `INSERT INTO workspace_state (workspace_id, latest_revision, updated_at)
                     VALUES (?, ?, ?)
                     ON CONFLICT (workspace_id) DO UPDATE SET
                       latest_revision = excluded.latest_revision,
                       updated_at = excluded.updated_at`,
                ).bind(WORKSPACE_ID, nextRevision, new Date().toISOString()),
            );
            await env.DB.batch(statements);
        }
    } catch (error) {
        if (newlyUploadedR2Keys.length) {
            ctx.waitUntil(env.MEDIA_BUCKET.delete(newlyUploadedR2Keys).catch(() => undefined));
        }
        throw error;
    }

    if (obsoleteR2Keys.length) {
        ctx.waitUntil(env.MEDIA_BUCKET.delete(obsoleteR2Keys).catch(() => undefined));
    }

    return jsonResponse({
        latestRevision: nextRevision,
        accepted,
        conflicts,
    });
}

async function handleCloudUsage(env: WorkerEnv) {
    const [stateRow, lastActorRow, entityRows, mediaRows] = await Promise.all([
        env.DB.prepare("SELECT latest_revision, updated_at FROM workspace_state WHERE workspace_id = ?")
            .bind(WORKSPACE_ID)
            .first<{ latest_revision: number; updated_at: string | null }>(),
        env.DB.prepare(
            "SELECT updated_by FROM sync_entities WHERE workspace_id = ? AND updated_by IS NOT NULL ORDER BY revision DESC LIMIT 1",
        )
            .bind(WORKSPACE_ID)
            .first<{ updated_by: string | null }>(),
        env.DB.prepare(
            `SELECT
                kind,
                SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS active_count,
                SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted_count,
                COALESCE(SUM(CASE WHEN deleted_at IS NULL AND payload_json IS NOT NULL THEN LENGTH(CAST(payload_json AS BLOB)) ELSE 0 END), 0) AS inline_bytes,
                SUM(CASE WHEN deleted_at IS NULL AND payload_r2_key IS NOT NULL THEN 1 ELSE 0 END) AS r2_payload_count
             FROM sync_entities
             WHERE workspace_id = ?
             GROUP BY kind`,
        )
            .bind(WORKSPACE_ID)
            .all<{
                kind: SyncEntityKind;
                active_count: number;
                deleted_count: number;
                inline_bytes: number;
                r2_payload_count: number;
            }>(),
        env.DB.prepare(
            `SELECT
                CASE
                    WHEN storage_key LIKE 'image:%' OR mime_type LIKE 'image/%' THEN 'image'
                    WHEN storage_key LIKE 'video:%' OR mime_type LIKE 'video/%' THEN 'video'
                    WHEN storage_key LIKE 'audio:%' OR mime_type LIKE 'audio/%' THEN 'audio'
                    ELSE 'other'
                END AS category,
                COUNT(*) AS file_count,
                COALESCE(SUM(bytes), 0) AS total_bytes
             FROM media_objects
             WHERE workspace_id = ?
             GROUP BY category`,
        )
            .bind(WORKSPACE_ID)
            .all<{ category: "image" | "video" | "audio" | "other"; file_count: number; total_bytes: number }>(),
    ]);

    const entityByKind = new Map(entityRows.results.map((row) => [row.kind, row]));
    const orderedKinds: SyncEntityKind[] = ["canvas_project", "asset", "prompt", "ecom_style", "settings"];
    const entities = orderedKinds.map((kind) => {
        const row = entityByKind.get(kind);
        return {
            kind,
            activeCount: Number(row?.active_count || 0),
            deletedCount: Number(row?.deleted_count || 0),
            inlineBytes: Number(row?.inline_bytes || 0),
            r2PayloadCount: Number(row?.r2_payload_count || 0),
        };
    });

    const mediaByCategory = new Map(mediaRows.results.map((row) => [row.category, row]));
    const orderedMedia: Array<"image" | "video" | "audio" | "other"> = ["image", "video", "audio", "other"];
    const media = orderedMedia.map((category) => {
        const row = mediaByCategory.get(category);
        return {
            category,
            count: Number(row?.file_count || 0),
            bytes: Number(row?.total_bytes || 0),
        };
    });

    const inlineBytes = entities.reduce((sum, item) => sum + item.inlineBytes, 0);
    const entityCount = entities.reduce((sum, item) => sum + item.activeCount, 0);
    const deletedEntityCount = entities.reduce((sum, item) => sum + item.deletedCount, 0);
    const r2PayloadCount = entities.reduce((sum, item) => sum + item.r2PayloadCount, 0);
    const mediaBytes = media.reduce((sum, item) => sum + item.bytes, 0);
    const mediaCount = media.reduce((sum, item) => sum + item.count, 0);

    return jsonResponse({
        workspaceId: WORKSPACE_ID,
        latestRevision: Number(stateRow?.latest_revision || 0),
        updatedAt: stateRow?.updated_at || null,
        lastUpdatedBy: lastActorRow?.updated_by || null,
        totalBytes: inlineBytes + mediaBytes,
        inlineBytes,
        mediaBytes,
        mediaCount,
        entityCount,
        deletedEntityCount,
        r2PayloadCount,
        maxMediaBytes: MAX_MEDIA_BYTES,
        entities,
        media,
    });
}

export default {
    async fetch(request: Request, env: WorkerEnv, ctx: WorkerExecutionContext): Promise<Response> {
        const url = new URL(request.url);

        try {
            if (url.pathname === "/config.js" && request.method === "GET") {
                const ga4 = sanitizeAnalyticsId(env.ANALYTICS_GA4_ID);
                const baidu = sanitizeAnalyticsId(env.ANALYTICS_BAIDU_ID);
                const script = `window.__RUNTIME_CONFIG__ = {\n  ANALYTICS_GA4_ID: "${ga4}",\n  ANALYTICS_BAIDU_ID: "${baidu}"\n};\n`;
                return new Response(script, {
                    status: 200,
                    headers: {
                        "content-type": "application/javascript; charset=utf-8",
                        "cache-control": "public, max-age=300",
                    },
                });
            }

            if (url.pathname === "/api/session" && request.method === "GET") {
                const user = await verifyAccessUser(request, env);
                if (!user) return jsonResponse({ authenticated: false });
                return jsonResponse({ authenticated: true, email: user.email, workspaceId: WORKSPACE_ID });
            }

            if (url.pathname === "/cloud/login" && request.method === "GET") {
                const target = safeRedirectPath(url.searchParams.get("redirect"));
                return Response.redirect(new URL(target, url.origin).toString(), 302);
            }

            if (url.pathname === "/cloud/logout" && request.method === "GET") {
                return new Response(null, {
                    status: 302,
                    headers: {
                        location: `${url.origin}/cdn-cgi/access/logout`,
                        "set-cookie": "CF_Authorization=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
                    },
                });
            }

            if (url.pathname.startsWith("/cloud/api/")) {
                const user = await verifyAccessUser(request, env);
                if (!user) {
                    return jsonResponse({ error: "Unauthorized" }, 401);
                }

                await ensureLocalSchema(request, env);

                if (url.pathname === "/cloud/api/usage" && request.method === "GET") {
                    return await handleCloudUsage(env);
                }

                if (url.pathname === "/cloud/api/media/check" && request.method === "POST") {
                    return await handleMediaCheck(request, env);
                }

                if (url.pathname.startsWith("/cloud/api/media/")) {
                    const storageKey = decodeURIComponent(url.pathname.slice("/cloud/api/media/".length));
                    if (request.method === "PUT") {
                        return await handleMediaPut(request, env, storageKey, user.email);
                    }
                    if (request.method === "GET") {
                        return await handleMediaGet(env, storageKey);
                    }
                }

                if (url.pathname === "/cloud/api/sync/pull" && request.method === "GET") {
                    return await handleSyncPull(url, env);
                }

                if (url.pathname === "/cloud/api/sync/push" && request.method === "POST") {
                    return await handleSyncPush(request, env, ctx, user.email);
                }

                return jsonResponse({ error: "Not found" }, 404);
            }

            return await env.ASSETS.fetch(request);
        } catch (error) {
            console.error(
                JSON.stringify({
                    event: "worker_error",
                    method: request.method,
                    path: url.pathname,
                    message: error instanceof Error ? error.message : String(error),
                }),
            );
            return jsonResponse({ error: "Internal server error" }, 500);
        }
    },
};
