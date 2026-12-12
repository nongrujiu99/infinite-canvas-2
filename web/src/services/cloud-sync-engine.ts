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

function ledgerKey(kind: SyncEntityKind, id: string) {
    return `${kind}:${id}`;
}

async function loadLedger(): Promise<SyncLedger> {
    try {
        const raw = await localForageStorage.getItem(LEDGER_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<SyncLedger>;
            return {
                cursor: Number(parsed.cursor || 0),
                entities: parsed.entities && typeof parsed.entities === "object" ? parsed.entities : {},
            };
        }
    } catch {
        // 读取账本失败时回退到空游标重新全量拉取合并
    }
    return { cursor: 0, entities: {} };
}

async function saveLedger(ledger: SyncLedger) {
    await localForageStorage.setItem(LEDGER_STORAGE_KEY, JSON.stringify(ledger));
}

/**
 * 将内存中的会话级 `blob:` URL 归一化为稳定的同域媒体路径，避免刷新后产生伪差异导致重复推送。
 */
function sanitizeEphemeralUrls<T>(input: T): T {
    if (!input || typeof input !== "object") return input;
    if (Array.isArray(input)) return input.map((item) => sanitizeEphemeralUrls(item)) as unknown as T;

    const record = input as Record<string, unknown>;
    const nestedData = record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : null;
    const ownKey =
        (typeof record.storageKey === "string" && record.storageKey) ||
        (typeof record.coverStorageKey === "string" && record.coverStorageKey) ||
        (nestedData && typeof nestedData.storageKey === "string" && nestedData.storageKey) ||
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
            // 剥离 apiKey 与模型自定义 script，防止共享工作空间向其他成员下发可执行代码
            channels: channels.map(({ apiKey: _chKey, models, ...channel }) => ({
                ...channel,
                models: models.map(({ script: _script, ...model }) => model),
            })),
        },
        promptSources: { sources, schedule },
    };
}

function applyRemoteSettings(payload: unknown) {
    if (!payload || typeof payload !== "object") return;
    const remote = payload as Partial<SyncedSettingsPayload>;
    if (remote.config && typeof remote.config === "object") {
        const localConfig = useConfigStore.getState().config;
        const localChannelById = new Map(localConfig.channels.map((ch) => [ch.id, ch]));
        const localKeyByUrl = new Map(
            localConfig.channels
                .filter((ch) => ch.baseUrl && ch.apiKey)
                .map((ch) => [ch.baseUrl.trim().replace(/\/+$/, ""), ch.apiKey]),
        );

        const incomingChannels = Array.isArray(remote.config.channels) ? remote.config.channels : [];
        const mergedChannels = incomingChannels.length
            ? incomingChannels.map((ch) => {
                  const cleanUrl = (ch.baseUrl || "").trim().replace(/\/+$/, "");
                  const localChannel = localChannelById.get(ch.id);
                  const preservedKey = localChannel?.apiKey || localKeyByUrl.get(cleanUrl) || "";
                  const localScriptByModel = new Map(
                      (localChannel?.models || []).filter((m) => m.script).map((m) => [m.name, m.script]),
                  );
                  const safeModels = (Array.isArray(ch.models) ? ch.models : []).map((model) => {
                      const { script: _remoteScript, ...rest } = model;
                      const localScript = localScriptByModel.get(model.name);
                      return localScript ? { ...rest, script: localScript } : rest;
                  });
                  return createModelChannel({ ...ch, models: safeModels, apiKey: preservedKey });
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
    } else if (!prevSettings) {
        // 远端尚未初始化过 settings 时，若本地已有可用渠道配置则写入初始配置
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

    // 先在异步阶段完成全部远程媒体下载与哈希计算，避免跨 await 持有过期 store 快照覆盖用户并发编辑
    type PreparedProject = { entity: SyncRemoteEntity; remoteProject?: CanvasProject; remoteHash?: string };
    type PreparedAsset = { entity: SyncRemoteEntity; hydrated?: Asset; remoteHash?: string };
    type PreparedPrompt = { entity: SyncRemoteEntity; hydrated?: SavedPrompt; remoteHash?: string };

    const preparedProjects: PreparedProject[] = [];
    const preparedAssets: PreparedAsset[] = [];
    const preparedPrompts: PreparedPrompt[] = [];

    for (const entity of entities) {
        const key = ledgerKey(entity.kind, entity.id);

        if (entity.kind === "canvas_project") {
            if (entity.deletedAt) {
                preparedProjects.push({ entity });
            } else if (entity.payload && typeof entity.payload === "object") {
                const remoteProject = sanitizeEphemeralUrls(entity.payload as CanvasProject);
                const remoteHash = await sha256Hex(JSON.stringify(projectHashSource(remoteProject)));
                preparedProjects.push({ entity, remoteProject, remoteHash });
            }
            continue;
        }

        if (entity.kind === "asset") {
            if (entity.deletedAt) {
                preparedAssets.push({ entity });
            } else if (entity.payload && typeof entity.payload === "object") {
                const sanitized = sanitizeEphemeralUrls(entity.payload as Asset);
                const remoteHash = await sha256Hex(JSON.stringify(sanitized));
                const hydrated = await hydrateRemoteAsset(sanitized);
                preparedAssets.push({ entity, hydrated, remoteHash });
            }
            continue;
        }

        if (entity.kind === "prompt") {
            if (entity.deletedAt) {
                preparedPrompts.push({ entity });
            } else if (entity.payload && typeof entity.payload === "object") {
                const sanitized = sanitizeEphemeralUrls(entity.payload as SavedPrompt);
                const remoteHash = await sha256Hex(JSON.stringify(sanitized));
                const hydrated = await hydrateRemotePrompt(sanitized);
                preparedPrompts.push({ entity, hydrated, remoteHash });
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

    // 写入前再读取当前最新的本地列表进行增量合并
    const localHashes = new Map<string, string>();
    const currentCanvas = useCanvasStore.getState();
    for (const { entity, remoteProject } of preparedProjects) {
        if (!remoteProject) continue;
        const local = currentCanvas.projects.find((item) => item.id === entity.id);
        if (local) {
            localHashes.set(entity.id, await sha256Hex(JSON.stringify(projectHashSource(local))));
        }
    }

    let nextProjects = [...useCanvasStore.getState().projects];
    let nextDeletedProjects = [...useCanvasStore.getState().deletedProjects];
    let projectsChanged = false;

    for (const { entity, remoteProject, remoteHash } of preparedProjects) {
        const key = ledgerKey(entity.kind, entity.id);
        if (entity.deletedAt) {
            const hadProject = nextProjects.some((item) => item.id === entity.id);
            const hadTombstone = nextDeletedProjects.some((item) => item.id === entity.id);
            if (hadProject || hadTombstone) {
                nextProjects = nextProjects.filter((item) => item.id !== entity.id);
                nextDeletedProjects = nextDeletedProjects.filter((item) => item.id !== entity.id);
                projectsChanged = true;
            }
            ledger.entities[key] = { revision: entity.revision, contentHash: "deleted", deleted: true };
        } else if (remoteProject && remoteHash) {
            const localIndex = nextProjects.findIndex((item) => item.id === entity.id);
            if (localIndex >= 0) {
                const localProject = nextProjects[localIndex]!;
                const localHash = localHashes.get(entity.id);
                const prev = ledger.entities[key];
                if (prev && localHash && localHash !== prev.contentHash && localHash !== remoteHash) {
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
    }

    let nextAssets = [...useAssetStore.getState().assets];
    let nextDeletedAssets = [...(useAssetStore.getState().deletedAssets || [])];
    let assetsChanged = false;

    for (const { entity, hydrated, remoteHash } of preparedAssets) {
        const key = ledgerKey(entity.kind, entity.id);
        if (entity.deletedAt) {
            const hadAsset = nextAssets.some((item) => item.id === entity.id);
            const hadTombstone = nextDeletedAssets.some((item) => item.id === entity.id);
            if (hadAsset || hadTombstone) {
                nextAssets = nextAssets.filter((item) => item.id !== entity.id);
                nextDeletedAssets = nextDeletedAssets.filter((item) => item.id !== entity.id);
                assetsChanged = true;
            }
            ledger.entities[key] = { revision: entity.revision, contentHash: "deleted", deleted: true };
        } else if (hydrated && remoteHash) {
            const idx = nextAssets.findIndex((item) => item.id === entity.id);
            if (idx >= 0) nextAssets[idx] = hydrated;
            else nextAssets.unshift(hydrated);
            nextDeletedAssets = nextDeletedAssets.filter((item) => item.id !== entity.id);
            assetsChanged = true;
            ledger.entities[key] = { revision: entity.revision, contentHash: remoteHash, deleted: false };
        }
    }

    let nextPrompts = [...usePromptLibraryStore.getState().prompts];
    let nextDeletedPrompts = [...(usePromptLibraryStore.getState().deletedPrompts || [])];
    let promptsChanged = false;

    for (const { entity, hydrated, remoteHash } of preparedPrompts) {
        const key = ledgerKey(entity.kind, entity.id);
        if (entity.deletedAt) {
            const hadPrompt = nextPrompts.some((item) => item.id === entity.id);
            const hadTombstone = nextDeletedPrompts.some((item) => item.id === entity.id);
            if (hadPrompt || hadTombstone) {
                nextPrompts = nextPrompts.filter((item) => item.id !== entity.id);
                nextDeletedPrompts = nextDeletedPrompts.filter((item) => item.id !== entity.id);
                promptsChanged = true;
            }
            ledger.entities[key] = { revision: entity.revision, contentHash: "deleted", deleted: true };
        } else if (hydrated && remoteHash) {
            const idx = nextPrompts.findIndex((item) => item.id === entity.id);
            if (idx >= 0) nextPrompts[idx] = hydrated;
            else nextPrompts.unshift(hydrated);
            nextDeletedPrompts = nextDeletedPrompts.filter((item) => item.id !== entity.id);
            promptsChanged = true;
            ledger.entities[key] = { revision: entity.revision, contentHash: remoteHash, deleted: false };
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

            const ackedDeletedProjects = new Set<string>();
            const ackedDeletedAssets = new Set<string>();
            const ackedDeletedPrompts = new Set<string>();

            for (const item of pushRes.accepted) {
                const matched = localChanges.find((ch) => ch.kind === item.kind && ch.id === item.id);
                if (!matched) continue;
                ledger.entities[ledgerKey(item.kind, item.id)] = {
                    revision: item.revision,
                    contentHash: matched.deletedAt ? "deleted" : matched.contentHash,
                    deleted: Boolean(matched.deletedAt),
                };
                if (matched.deletedAt) {
                    if (item.kind === "canvas_project") ackedDeletedProjects.add(item.id);
                    else if (item.kind === "asset") ackedDeletedAssets.add(item.id);
                    else if (item.kind === "prompt") ackedDeletedPrompts.add(item.id);
                }
            }

            // 已确认同步上云的删除墓碑从本地 store 清理，避免墓碑无限累积
            if (ackedDeletedProjects.size || ackedDeletedAssets.size || ackedDeletedPrompts.size) {
                applyingRemote = true;
                try {
                    if (ackedDeletedProjects.size) {
                        const cs = useCanvasStore.getState();
                        cs.replaceProjects(
                            cs.projects,
                            cs.deletedProjects.filter((item) => !ackedDeletedProjects.has(item.id)),
                        );
                    }
                    if (ackedDeletedAssets.size) {
                        const as = useAssetStore.getState();
                        as.replaceAssets(
                            as.assets,
                            (as.deletedAssets || []).filter((item) => !ackedDeletedAssets.has(item.id)),
                        );
                    }
                    if (ackedDeletedPrompts.size) {
                        const ps = usePromptLibraryStore.getState();
                        ps.replacePrompts(
                            ps.prompts,
                            (ps.deletedPrompts || []).filter((item) => !ackedDeletedPrompts.has(item.id)),
                        );
                    }
                } finally {
                    applyingRemote = false;
                }
            }

            if (pushRes.conflicts.length) {
                await applyRemoteEntities(
                    pushRes.conflicts.map((conflict) => conflict.serverEntity),
                    ledger,
                );
                // 冲突副本新建后补推一次
                queuedRunAfterFlight = true;
            }

            // 仅当服务端证实从当前 cursor 到本次写入之间无任何他人插入时，才安全推进游标
            if (
                !pushRes.conflicts.length &&
                typeof pushRes.previousRevision === "number" &&
                pushRes.previousRevision === ledger.cursor &&
                (pushRes.newWriteCount || 0) > 0 &&
                pushRes.latestRevision > ledger.cursor
            ) {
                ledger.cursor = pushRes.latestRevision;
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
        if (error instanceof Error && error.name === "CloudSyncConflictError") {
            // 并发 CAS 409：立刻排队重拉远端最新变更后再补推
            queuedRunAfterFlight = true;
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
