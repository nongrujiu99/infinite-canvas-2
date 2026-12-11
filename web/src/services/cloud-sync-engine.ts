import { nanoid } from "nanoid";

import type { EcomStyle } from "@/constant/ecom/styles";
import { sha256Hex } from "@/lib/content-hash";
import type { EcomStyleState } from "@/lib/ecom/style-registry";
import { localForageStorage } from "@/lib/localforage-storage";
import {
    checkCloudMediaKeys,
    fetchCloudSession,
    pullCloudChanges,
    pushCloudChanges,
    type SyncChangePayload,
    type SyncEntityKind,
    type SyncRemoteEntity,
} from "@/services/api/cloud-sync";
import type { PromptSource } from "@/services/api/prompt-source-presets";
import {
    cloudMediaUrl,
    onCloudUnauthorized,
    setCloudMediaEnabled,
    uploadCloudMediaBlob,
} from "@/services/cloud-media-transport";
import { collectMediaStorageKeys, getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { collectImageStorageKeys, ensureImagePreview, getImageBlob, resolveImageUrl } from "@/services/image-storage";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useEcomStyleStore } from "@/stores/studio/use-ecom-style-store";
import { useAssetStore, type Asset } from "@/stores/use-asset-store";
import { useCloudSyncStore } from "@/stores/use-cloud-sync-store";
import {
    createModelChannel,
    modelOptionsFromChannels,
    useConfigStore,
    type AiConfig,
    type ModelChannel,
} from "@/stores/use-config-store";
import { usePromptLibraryStore, type SavedPrompt } from "@/stores/use-prompt-library-store";
import { usePromptSourceStore, type PromptSourceSchedule } from "@/stores/use-prompt-source-store";

export const SYNC_PUSH_DEBOUNCE_MS = 2_000;
export const SYNC_PULL_INTERVAL_MS = 30_000;

const LEDGER_STORAGE_KEY = "infinite-canvas:cloud_sync_ledger_v1";

type LedgerEntry = {
    revision: number;
    contentHash: string;
    deleted: boolean;
};

type SyncLedger = {
    cursor: number;
    entities: Record<string, LedgerEntry>;
};

type SyncedSettingsPayload = {
    config: Omit<AiConfig, "apiKey" | "proxyEnabled" | "proxyUrl" | "channels"> & {
        channels: Array<Omit<ModelChannel, "apiKey">>;
    };
    promptSources: {
        sources: PromptSource[];
        schedule: PromptSourceSchedule;
    };
};

let initialized = false;
let applyingRemote = false;
let syncInFlight: Promise<void> | null = null;
let queuedRunAfterFlight = false;
let pushDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let pullIntervalTimer: ReturnType<typeof setInterval> | null = null;
let ledgerCache: SyncLedger | null = null;

function ledgerKey(kind: SyncEntityKind, id: string) {
    return `${kind}:${id}`;
}

async function loadLedger(): Promise<SyncLedger> {
    if (ledgerCache) return ledgerCache;
    try {
        const raw = await localForageStorage.getItem(LEDGER_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<SyncLedger>;
            ledgerCache = {
                cursor: Number(parsed.cursor || 0),
                entities: parsed.entities && typeof parsed.entities === "object" ? parsed.entities : {},
            };
            return ledgerCache;
        }
    } catch {
        // 读取账本失败时回退到空游标重新全量拉取合并
    }
    ledgerCache = { cursor: 0, entities: {} };
    return ledgerCache;
}

async function saveLedger(ledger: SyncLedger) {
    ledgerCache = ledger;
    await localForageStorage.setItem(LEDGER_STORAGE_KEY, JSON.stringify(ledger));
}

/**
 * 将内存中的会话级 `blob:` URL 归一化为稳定的同域媒体路径，避免刷新后产生伪差异导致重复推送。
 */
function sanitizeEphemeralUrls<T>(input: T): T {
    if (!input || typeof input !== "object") return input;
    if (Array.isArray(input)) return input.map((item) => sanitizeEphemeralUrls(item)) as unknown as T;

    const record = input as Record<string, unknown>;
    const ownKey =
        (typeof record.storageKey === "string" && record.storageKey) ||
        (typeof record.coverStorageKey === "string" && record.coverStorageKey) ||
        "";

    const clone: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(record)) {
        if (typeof value === "string" && value.startsWith("blob:")) {
            clone[field] = ownKey ? cloudMediaUrl(ownKey) : "";
        } else if (value && typeof value === "object") {
            clone[field] = sanitizeEphemeralUrls(value);
        } else {
            clone[field] = value;
        }
    }
    return clone as T;
}

function projectHashSource(project: CanvasProject) {
    return sanitizeEphemeralUrls({
        id: project.id,
        title: project.title,
        nodes: project.nodes,
        connections: project.connections,
        backgroundMode: project.backgroundMode,
        showImageInfo: project.showImageInfo,
    });
}

function buildSyncedSettingsPayload(): SyncedSettingsPayload {
    const { config } = useConfigStore.getState();
    const { sources, schedule } = usePromptSourceStore.getState();
    const { apiKey: _topKey, proxyEnabled: _pe, proxyUrl: _pu, channels, ...restConfig } = config;
    return {
        config: {
            ...restConfig,
            channels: channels.map(({ apiKey: _chKey, ...channel }) => channel),
        },
        promptSources: { sources, schedule },
    };
}

function applyRemoteSettings(payload: unknown) {
    if (!payload || typeof payload !== "object") return;
    const remote = payload as Partial<SyncedSettingsPayload>;
    if (remote.config && typeof remote.config === "object") {
        const localConfig = useConfigStore.getState().config;
        const localKeyById = new Map(localConfig.channels.map((ch) => [ch.id, ch.apiKey]));
        const localKeyByUrl = new Map(
            localConfig.channels
                .filter((ch) => ch.baseUrl && ch.apiKey)
                .map((ch) => [ch.baseUrl.trim().replace(/\/+$/, ""), ch.apiKey]),
        );

        const incomingChannels = Array.isArray(remote.config.channels) ? remote.config.channels : [];
        const mergedChannels = incomingChannels.length
            ? incomingChannels.map((ch) => {
                  const cleanUrl = (ch.baseUrl || "").trim().replace(/\/+$/, "");
                  const preservedKey = localKeyById.get(ch.id) || localKeyByUrl.get(cleanUrl) || "";
                  return createModelChannel({ ...ch, apiKey: preservedKey });
              })
            : localConfig.channels;

        useConfigStore.setState({
            config: {
                ...localConfig,
                ...remote.config,
                apiKey: localConfig.apiKey,
                proxyEnabled: localConfig.proxyEnabled,
                proxyUrl: localConfig.proxyUrl,
                channels: mergedChannels,
                models: modelOptionsFromChannels(mergedChannels),
            },
        });
    }
    if (remote.promptSources && Array.isArray(remote.promptSources.sources)) {
        usePromptSourceStore.setState({
            sources: remote.promptSources.sources,
            schedule: remote.promptSources.schedule || usePromptSourceStore.getState().schedule,
        });
    }
}

async function hydrateRemoteAsset(asset: Asset): Promise<Asset> {
    if (asset.kind === "video" && asset.data.storageKey) {
        const fallback = cloudMediaUrl(asset.data.storageKey);
        return {
            ...asset,
            data: { ...asset.data, url: await resolveMediaUrl(asset.data.storageKey, fallback) },
        };
    }
    if (asset.kind === "image" && asset.data.storageKey) {
        const fallback = cloudMediaUrl(asset.data.storageKey);
        void ensureImagePreview(asset.data.storageKey);
        const resolved = await resolveImageUrl(asset.data.storageKey, fallback);
        return {
            ...asset,
            coverUrl: !asset.coverUrl || asset.coverUrl.startsWith("blob:") || asset.coverUrl.startsWith("/cloud/api/media/")
                ? resolved
                : asset.coverUrl,
            data: { ...asset.data, dataUrl: resolved },
        };
    }
    return asset;
}

async function hydrateRemotePrompt(prompt: SavedPrompt): Promise<SavedPrompt> {
    const normalized = { ...prompt, category: prompt.category || "" };
    if (!normalized.coverStorageKey) return normalized;
    const fallback = cloudMediaUrl(normalized.coverStorageKey);
    const preview = await ensureImagePreview(normalized.coverStorageKey);
    if (preview) return { ...normalized, coverUrl: preview };
    return { ...normalized, coverUrl: await resolveImageUrl(normalized.coverStorageKey, fallback) };
}

async function waitForStoresHydrated() {
    for (let i = 0; i < 100; i += 1) {
        if (
            useCanvasStore.getState().hydrated &&
            useAssetStore.getState().hydrated &&
            usePromptLibraryStore.getState().hydrated &&
            useEcomStyleStore.getState().hydrated
        ) {
            return;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
}

async function collectLocalChanges(ledger: SyncLedger): Promise<SyncChangePayload[]> {
    const changes: SyncChangePayload[] = [];
    const now = new Date().toISOString();

    // 1. Canvas projects + deleted tombstones
    const canvasState = useCanvasStore.getState();
    for (const project of canvasState.projects) {
        const key = ledgerKey("canvas_project", project.id);
        const contentHash = await sha256Hex(JSON.stringify(projectHashSource(project)));
        const prev = ledger.entities[key];
        if (prev && !prev.deleted && prev.contentHash === contentHash) continue;
        changes.push({
            kind: "canvas_project",
            id: project.id,
            baseRevision: prev?.revision ?? 0,
            updatedAt: project.updatedAt || now,
            deletedAt: null,
            contentHash,
            payload: sanitizeEphemeralUrls(project),
        });
    }
    for (const deleted of canvasState.deletedProjects) {
        const key = ledgerKey("canvas_project", deleted.id);
        const prev = ledger.entities[key];
        if (!prev || prev.deleted) continue;
        changes.push({
            kind: "canvas_project",
            id: deleted.id,
            baseRevision: prev.revision,
            updatedAt: deleted.deletedAt || now,
            deletedAt: deleted.deletedAt || now,
            contentHash: "deleted",
        });
    }

    // 2. Assets + deleted tombstones
    const assetState = useAssetStore.getState();
    for (const asset of assetState.assets) {
        const key = ledgerKey("asset", asset.id);
        const sanitized = sanitizeEphemeralUrls(asset);
        const contentHash = await sha256Hex(JSON.stringify(sanitized));
        const prev = ledger.entities[key];
        if (prev && !prev.deleted && prev.contentHash === contentHash) continue;
        changes.push({
            kind: "asset",
            id: asset.id,
            baseRevision: prev?.revision ?? 0,
            updatedAt: asset.updatedAt || now,
            deletedAt: null,
            contentHash,
            payload: sanitized,
        });
    }
    for (const deleted of assetState.deletedAssets || []) {
        const key = ledgerKey("asset", deleted.id);
        const prev = ledger.entities[key];
        if (!prev || prev.deleted) continue;
        changes.push({
            kind: "asset",
            id: deleted.id,
            baseRevision: prev.revision,
            updatedAt: deleted.deletedAt || now,
            deletedAt: deleted.deletedAt || now,
            contentHash: "deleted",
        });
    }

    // 3. Prompt library + deleted tombstones
    const promptState = usePromptLibraryStore.getState();
    for (const prompt of promptState.prompts) {
        const key = ledgerKey("prompt", prompt.id);
        const sanitized = sanitizeEphemeralUrls(prompt);
        const contentHash = await sha256Hex(JSON.stringify(sanitized));
        const prev = ledger.entities[key];
        if (prev && !prev.deleted && prev.contentHash === contentHash) continue;
        changes.push({
            kind: "prompt",
            id: prompt.id,
            baseRevision: prev?.revision ?? 0,
            updatedAt: prompt.updatedAt || now,
            deletedAt: null,
            contentHash,
            payload: sanitized,
        });
    }
    for (const deleted of promptState.deletedPrompts || []) {
        const key = ledgerKey("prompt", deleted.id);
        const prev = ledger.entities[key];
        if (!prev || prev.deleted) continue;
        changes.push({
            kind: "prompt",
            id: deleted.id,
            baseRevision: prev.revision,
            updatedAt: deleted.deletedAt || now,
            deletedAt: deleted.deletedAt || now,
            contentHash: "deleted",
        });
    }

    // 4. Ecom styles (single shared document, only push when non-empty or already tracked)
    const styleState = useEcomStyleStore.getState();
    const stylePayload: EcomStyleState = { overrides: styleState.overrides, custom: styleState.custom };
    const styleHasContent = stylePayload.custom.length > 0 || Object.keys(stylePayload.overrides).length > 0;
    const styleKey = ledgerKey("ecom_style", "global");
    const styleHash = await sha256Hex(JSON.stringify(stylePayload));
    const prevStyle = ledger.entities[styleKey];
    if ((styleHasContent || prevStyle) && (!prevStyle || prevStyle.contentHash !== styleHash)) {
        changes.push({
            kind: "ecom_style",
            id: "global",
            baseRevision: prevStyle?.revision ?? 0,
            updatedAt: now,
            deletedAt: null,
            contentHash: styleHash,
            payload: stylePayload,
        });
    }

    // 5. Non-sensitive settings (only push after first pull or if modified vs tracked ledger)
    const settingsPayload = buildSyncedSettingsPayload();
    const settingsKey = ledgerKey("settings", "global");
    const settingsHash = await sha256Hex(JSON.stringify(settingsPayload));
    const prevSettings = ledger.entities[settingsKey];
    if (prevSettings && prevSettings.contentHash !== settingsHash) {
        changes.push({
            kind: "settings",
            id: "global",
            baseRevision: prevSettings.revision,
            updatedAt: now,
            deletedAt: null,
            contentHash: settingsHash,
            payload: settingsPayload,
        });
    } else if (!prevSettings && ledger.cursor === 0) {
        // 首次初始化空云端空间时，把当前非敏感渠道与偏好作为初始配置写入
        const hasConfiguredChannel = settingsPayload.config.channels.some((ch) => ch.models.length > 0);
        if (hasConfiguredChannel) {
            changes.push({
                kind: "settings",
                id: "global",
                baseRevision: 0,
                updatedAt: now,
                deletedAt: null,
                contentHash: settingsHash,
                payload: settingsPayload,
            });
        }
    }

    return changes;
}

async function uploadMissingMediaForChanges(changes: SyncChangePayload[]) {
    const referencedKeys = new Set<string>();
    for (const change of changes) {
        if (change.deletedAt || !change.payload) continue;
        collectImageStorageKeys(change.payload, referencedKeys);
        collectMediaStorageKeys(change.payload, referencedKeys);
    }
    const allKeys = Array.from(referencedKeys);
    if (!allKeys.length) return;

    const { missing } = await checkCloudMediaKeys(allKeys);
    if (!missing.length) return;

    await Promise.all(
        missing.map(async (storageKey) => {
            const blob = storageKey.startsWith("image:")
                ? await getImageBlob(storageKey)
                : await getMediaBlob(storageKey);
            if (!blob) return;
            const outcome = await uploadCloudMediaBlob(storageKey, blob);
            if (outcome === "oversized") {
                useCloudSyncStore.getState().recordOversizedFile({ storageKey, bytes: blob.size });
            }
        }),
    );
}

async function applyRemoteEntities(entities: SyncRemoteEntity[], ledger: SyncLedger) {
    if (!entities.length) return;

    let nextProjects = [...useCanvasStore.getState().projects];
    let nextDeletedProjects = [...useCanvasStore.getState().deletedProjects];
    let projectsChanged = false;

    let nextAssets = [...useAssetStore.getState().assets];
    let nextDeletedAssets = [...(useAssetStore.getState().deletedAssets || [])];
    let assetsChanged = false;

    let nextPrompts = [...usePromptLibraryStore.getState().prompts];
    let nextDeletedPrompts = [...(usePromptLibraryStore.getState().deletedPrompts || [])];
    let promptsChanged = false;

    for (const entity of entities) {
        const key = ledgerKey(entity.kind, entity.id);

        if (entity.kind === "canvas_project") {
            if (entity.deletedAt) {
                if (nextProjects.some((item) => item.id === entity.id)) {
                    nextProjects = nextProjects.filter((item) => item.id !== entity.id);
                    nextDeletedProjects = nextDeletedProjects.filter((item) => item.id !== entity.id);
                    projectsChanged = true;
                }
                ledger.entities[key] = { revision: entity.revision, contentHash: "deleted", deleted: true };
            } else if (entity.payload && typeof entity.payload === "object") {
                const remoteProject = sanitizeEphemeralUrls(entity.payload as CanvasProject);
                const remoteHash = await sha256Hex(JSON.stringify(projectHashSource(remoteProject)));
                const localIndex = nextProjects.findIndex((item) => item.id === entity.id);
                if (localIndex >= 0) {
                    const localProject = nextProjects[localIndex]!;
                    const localHash = await sha256Hex(JSON.stringify(projectHashSource(localProject)));
                    const prev = ledger.entities[key];
                    if (prev && localHash !== prev.contentHash && localHash !== remoteHash) {
                        // 本地有未推送修改且远端也有更新：将本地修改另存为冲突副本，不丢失任何节点
                        const forkCopy: CanvasProject = {
                            ...localProject,
                            id: nanoid(),
                            title: `${localProject.title} (冲突副本)`,
                            updatedAt: new Date().toISOString(),
                        };
                        nextProjects[localIndex] = remoteProject;
                        nextProjects.unshift(forkCopy);
                    } else {
                        nextProjects[localIndex] = remoteProject;
                    }
                } else {
                    nextProjects.unshift(remoteProject);
                }
                nextDeletedProjects = nextDeletedProjects.filter((item) => item.id !== entity.id);
                projectsChanged = true;
                ledger.entities[key] = { revision: entity.revision, contentHash: remoteHash, deleted: false };
            }
            continue;
        }

        if (entity.kind === "asset") {
            if (entity.deletedAt) {
                if (nextAssets.some((item) => item.id === entity.id)) {
                    nextAssets = nextAssets.filter((item) => item.id !== entity.id);
                    nextDeletedAssets = nextDeletedAssets.filter((item) => item.id !== entity.id);
                    assetsChanged = true;
                }
                ledger.entities[key] = { revision: entity.revision, contentHash: "deleted", deleted: true };
            } else if (entity.payload && typeof entity.payload === "object") {
                const sanitized = sanitizeEphemeralUrls(entity.payload as Asset);
                const remoteHash = await sha256Hex(JSON.stringify(sanitized));
                const hydrated = await hydrateRemoteAsset(sanitized);
                const idx = nextAssets.findIndex((item) => item.id === entity.id);
                if (idx >= 0) nextAssets[idx] = hydrated;
                else nextAssets.unshift(hydrated);
                nextDeletedAssets = nextDeletedAssets.filter((item) => item.id !== entity.id);
                assetsChanged = true;
                ledger.entities[key] = { revision: entity.revision, contentHash: remoteHash, deleted: false };
            }
            continue;
        }

        if (entity.kind === "prompt") {
            if (entity.deletedAt) {
                if (nextPrompts.some((item) => item.id === entity.id)) {
                    nextPrompts = nextPrompts.filter((item) => item.id !== entity.id);
                    nextDeletedPrompts = nextDeletedPrompts.filter((item) => item.id !== entity.id);
                    promptsChanged = true;
                }
                ledger.entities[key] = { revision: entity.revision, contentHash: "deleted", deleted: true };
            } else if (entity.payload && typeof entity.payload === "object") {
                const sanitized = sanitizeEphemeralUrls(entity.payload as SavedPrompt);
                const remoteHash = await sha256Hex(JSON.stringify(sanitized));
                const hydrated = await hydrateRemotePrompt(sanitized);
                const idx = nextPrompts.findIndex((item) => item.id === entity.id);
                if (idx >= 0) nextPrompts[idx] = hydrated;
                else nextPrompts.unshift(hydrated);
                nextDeletedPrompts = nextDeletedPrompts.filter((item) => item.id !== entity.id);
                promptsChanged = true;
                ledger.entities[key] = { revision: entity.revision, contentHash: remoteHash, deleted: false };
            }
            continue;
        }

        if (entity.kind === "ecom_style" && !entity.deletedAt && entity.payload && typeof entity.payload === "object") {
            const remoteStyle = entity.payload as Partial<EcomStyleState>;
            const nextStyle: EcomStyleState = {
                overrides:
                    remoteStyle.overrides && typeof remoteStyle.overrides === "object"
                        ? (remoteStyle.overrides as Record<string, Partial<EcomStyle>>)
                        : {},
                custom: Array.isArray(remoteStyle.custom) ? (remoteStyle.custom as EcomStyle[]) : [],
            };
            const styleHash = await sha256Hex(JSON.stringify(nextStyle));
            applyingRemote = true;
            try {
                useEcomStyleStore.setState({ overrides: nextStyle.overrides, custom: nextStyle.custom });
            } finally {
                applyingRemote = false;
            }
            ledger.entities[key] = { revision: entity.revision, contentHash: styleHash, deleted: false };
            continue;
        }

        if (entity.kind === "settings" && !entity.deletedAt && entity.payload) {
            applyingRemote = true;
            try {
                applyRemoteSettings(entity.payload);
            } finally {
                applyingRemote = false;
            }
            const mergedHash = await sha256Hex(JSON.stringify(buildSyncedSettingsPayload()));
            ledger.entities[key] = { revision: entity.revision, contentHash: mergedHash, deleted: false };
        }
    }

    applyingRemote = true;
    try {
        if (projectsChanged) {
            nextProjects.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
            useCanvasStore.getState().replaceProjects(nextProjects, nextDeletedProjects);
        }
        if (assetsChanged) {
            nextAssets.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
            useAssetStore.getState().replaceAssets(nextAssets, nextDeletedAssets);
        }
        if (promptsChanged) {
            nextPrompts.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
            usePromptLibraryStore.getState().replacePrompts(nextPrompts, nextDeletedPrompts);
        }
    } finally {
        applyingRemote = false;
    }
}

async function runSyncCycle(mode: "full" | "pull-only" = "full") {
    if (useCloudSyncStore.getState().authStatus !== "authenticated") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;

    await waitForStoresHydrated();
    const ledger = await loadLedger();
    useCloudSyncStore.getState().setSyncPatch({ syncStatus: "syncing", lastError: "" });

    try {
        // Step 1: Pull incremental updates from shared cloud workspace
        let hasMore = true;
        while (hasMore) {
            const pulled = await pullCloudChanges(ledger.cursor);
            if (pulled.entities.length) {
                await applyRemoteEntities(pulled.entities, ledger);
            }
            ledger.cursor = Math.max(ledger.cursor, pulled.cursor);
            await saveLedger(ledger);
            hasMore = pulled.hasMore;
        }

        // Step 2: Scan local changes & push if needed
        const localChanges = await collectLocalChanges(ledger);
        if (mode === "pull-only" && !localChanges.length) {
            useCloudSyncStore.getState().setSyncPatch({
                syncStatus: "synced",
                pendingCount: 0,
                lastSyncedAt: new Date().toISOString(),
            });
            return;
        }

        if (localChanges.length) {
            useCloudSyncStore.getState().setSyncPatch({ pendingCount: localChanges.length });
            await uploadMissingMediaForChanges(localChanges);
            const pushRes = await pushCloudChanges(localChanges);

            for (const item of pushRes.accepted) {
                const matched = localChanges.find((ch) => ch.kind === item.kind && ch.id === item.id);
                if (!matched) continue;
                ledger.entities[ledgerKey(item.kind, item.id)] = {
                    revision: item.revision,
                    contentHash: matched.deletedAt ? "deleted" : matched.contentHash,
                    deleted: Boolean(matched.deletedAt),
                };
            }

            if (pushRes.conflicts.length) {
                await applyRemoteEntities(
                    pushRes.conflicts.map((conflict) => conflict.serverEntity),
                    ledger,
                );
                // 冲突副本新建后补推一次
                queuedRunAfterFlight = true;
            }

            if (pushRes.latestRevision > ledger.cursor && !pushRes.conflicts.length && pushRes.accepted.length === localChanges.length) {
                // 若中间没有别人插入别的修订，推进游标；否则交给下一轮 pull 补齐
                const expectedMax = Math.max(0, ...pushRes.accepted.map((a) => a.revision));
                if (expectedMax === ledger.cursor + pushRes.accepted.length) {
                    ledger.cursor = expectedMax;
                }
            }
            await saveLedger(ledger);
        }

        useCloudSyncStore.getState().setSyncPatch({
            syncStatus: "synced",
            pendingCount: 0,
            lastSyncedAt: new Date().toISOString(),
            lastError: "",
        });
    } catch (error) {
        if (error instanceof Error && error.name === "CloudAuthError") {
            useCloudSyncStore.getState().setAuth("anonymous");
            useCloudSyncStore.getState().setSyncPatch({
                syncStatus: "idle",
                lastError: "",
            });
            return;
        }
        const remaining = await collectLocalChanges(ledger).catch(() => []);
        useCloudSyncStore.getState().setSyncPatch({
            syncStatus: "error",
            pendingCount: remaining.length,
            lastError: error instanceof Error ? error.message : "Sync failed",
        });
    }
}

export function triggerCloudSyncNow(mode: "full" | "pull-only" = "full") {
    if (useCloudSyncStore.getState().authStatus !== "authenticated") return Promise.resolve();
    if (syncInFlight) {
        if (mode === "full") queuedRunAfterFlight = true;
        return syncInFlight;
    }
    syncInFlight = runSyncCycle(mode).finally(() => {
        syncInFlight = null;
        if (queuedRunAfterFlight) {
            queuedRunAfterFlight = false;
            void triggerCloudSyncNow("full");
        }
    });
    return syncInFlight;
}

function scheduleDebouncedPush() {
    if (applyingRemote) return;
    if (useCloudSyncStore.getState().authStatus !== "authenticated") return;
    if (pushDebounceTimer) clearTimeout(pushDebounceTimer);
    pushDebounceTimer = setTimeout(() => {
        pushDebounceTimer = null;
        void triggerCloudSyncNow("full");
    }, SYNC_PUSH_DEBOUNCE_MS);
}

export function initCloudSync() {
    if (initialized || typeof window === "undefined") return;
    initialized = true;

    onCloudUnauthorized(() => {
        useCloudSyncStore.getState().setAuth("anonymous");
        useCloudSyncStore.getState().setSyncPatch({ syncStatus: "idle" });
    });

    // Subscribe to local store changes for 2s debounced push
    useCanvasStore.subscribe((state, prev) => {
        if (state.projects !== prev.projects || state.deletedProjects !== prev.deletedProjects) {
            scheduleDebouncedPush();
        }
    });
    useAssetStore.subscribe((state, prev) => {
        if (state.assets !== prev.assets || state.deletedAssets !== prev.deletedAssets) {
            scheduleDebouncedPush();
        }
    });
    usePromptLibraryStore.subscribe((state, prev) => {
        if (state.prompts !== prev.prompts || state.deletedPrompts !== prev.deletedPrompts) {
            scheduleDebouncedPush();
        }
    });
    useEcomStyleStore.subscribe((state, prev) => {
        if (state.overrides !== prev.overrides || state.custom !== prev.custom) {
            scheduleDebouncedPush();
        }
    });
    useConfigStore.subscribe((state, prev) => {
        if (state.config !== prev.config) {
            scheduleDebouncedPush();
        }
    });
    usePromptSourceStore.subscribe((state, prev) => {
        if (state.sources !== prev.sources || state.schedule !== prev.schedule) {
            scheduleDebouncedPush();
        }
    });

    // Check current Cloudflare Access session (returns 200 { authenticated: false } for anonymous users)
    void (async () => {
        const session = await fetchCloudSession();
        if (!session.authenticated) {
            setCloudMediaEnabled(false);
            useCloudSyncStore.getState().setAuth("anonymous");
            return;
        }
        setCloudMediaEnabled(true);
        useCloudSyncStore.getState().setAuth("authenticated", session.email);
        await triggerCloudSyncNow("full");
    })();

    // Foreground 30s polling (paused when tab is hidden)
    pullIntervalTimer = setInterval(() => {
        if (document.visibilityState !== "visible") return;
        if (useCloudSyncStore.getState().authStatus !== "authenticated") return;
        void triggerCloudSyncNow("full");
    }, SYNC_PULL_INTERVAL_MS);

    const handleVisibilityOrFocus = () => {
        if (document.visibilityState !== "visible") return;
        if (useCloudSyncStore.getState().authStatus !== "authenticated") return;
        void triggerCloudSyncNow("full");
    };
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("focus", handleVisibilityOrFocus);
    window.addEventListener("online", handleVisibilityOrFocus);

    // Avoid unused warning on pullIntervalTimer reference
    void pullIntervalTimer;
}
