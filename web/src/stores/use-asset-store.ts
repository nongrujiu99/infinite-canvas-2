import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import { localForageStorage } from "@/lib/localforage-storage";
import { cleanupUnusedImages, ensureImagePreview, previewUrlFor, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { cleanupUnusedMedia, resolveMediaUrl } from "@/services/file-storage";

export type AssetKind = "text" | "image" | "video";
export type TextAsset = AssetBase<"text"> & { data: { content: string } };
export type ImageAsset = AssetBase<"image"> & { data: { dataUrl: string; storageKey?: string; width: number; height: number; bytes: number; mimeType: string } };
export type VideoAsset = AssetBase<"video"> & { data: { url: string; storageKey?: string; width: number; height: number; bytes: number; mimeType: string } };
export type Asset = TextAsset | ImageAsset | VideoAsset;

type AssetBase<T extends AssetKind> = {
    id: string;
    kind: T;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    createdAt: string;
    updatedAt: string;
    metadata?: Record<string, unknown>;
};

export type DeletedAsset = {
    id: string;
    deletedAt: string;
};

type AssetStore = {
    hydrated: boolean;
    assets: Asset[];
    deletedAssets: DeletedAsset[];
    addAsset: (asset: Omit<Asset, "id" | "createdAt" | "updatedAt">) => string;
    updateAsset: (id: string, patch: Partial<Omit<Asset, "id" | "createdAt">>) => void;
    removeAsset: (id: string) => void;
    replaceAssets: (assets: Asset[], deletedAssets?: DeletedAsset[]) => void;
    cleanupImages: (extra?: unknown) => void;
};

// 卡片用缩略图渲染，自定义封面（远程地址或单独上传的封面）保持原样。
export function assetCoverUrl(asset: Asset) {
    const own = asset.kind === "image" ? asset.data.dataUrl : "";
    const cover = asset.coverUrl || own;
    return asset.kind === "image" && cover === own ? previewUrlFor(asset.data.storageKey) || cover : cover;
}

const ASSET_STORE_KEY = "infinite-canvas:asset_store";

const assetStorage: PersistStorage<AssetStore> = {
    getItem: async (name) => {
        const value = await localForageStorage.getItem(name);
        if (!value) return null;
        let parsed: StorageValue<AssetStore>;
        try {
            parsed = JSON.parse(value) as StorageValue<AssetStore>;
        } catch {
            return null;
        }
        parsed.state.assets = await Promise.all(
            (parsed.state.assets || []).map(async (asset) => {
                try {
                    if (asset.kind === "video" && asset.data.storageKey) return { ...asset, data: { ...asset.data, url: await resolveMediaUrl(asset.data.storageKey, asset.data.url) } };
                    if (asset.kind !== "image") return asset;
                    if (asset.data.storageKey) {
                        void ensureImagePreview(asset.data.storageKey);
                        return {
                            ...asset,
                            coverUrl: asset.coverUrl.startsWith("blob:") ? await resolveImageUrl(asset.data.storageKey, asset.coverUrl) : asset.coverUrl,
                            data: { ...asset.data, dataUrl: await resolveImageUrl(asset.data.storageKey, asset.data.dataUrl) },
                        };
                    }
                    if (!asset.data.dataUrl.startsWith("data:image/")) return asset;
                    const image = await uploadImage(asset.data.dataUrl);
                    return { ...asset, coverUrl: asset.coverUrl.startsWith("data:image/") ? image.url : asset.coverUrl, data: { ...asset.data, dataUrl: image.url, storageKey: image.storageKey, bytes: image.bytes, mimeType: image.mimeType } };
                } catch {
                    return asset;
                }
            }),
        );
        return parsed;
    },
    setItem: (name, value) => localForageStorage.setItem(name, JSON.stringify(value)),
    removeItem: (name) => localForageStorage.removeItem(name),
};

export const useAssetStore = create<AssetStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            assets: [],
            deletedAssets: [],
            addAsset: (asset) => {
                const now = new Date().toISOString();
                const id = nanoid();
                set((state) => ({ assets: [{ ...asset, id, createdAt: now, updatedAt: now } as Asset, ...state.assets] }));
                return id;
            },
            updateAsset: (id, patch) =>
                set((state) => ({
                    assets: state.assets.map((asset) => (asset.id === id ? ({ ...asset, ...patch, updatedAt: new Date().toISOString() } as Asset) : asset)),
                })),
            removeAsset: (id) =>
                set((state) => {
                    const now = new Date().toISOString();
                    const assets = state.assets.filter((asset) => asset.id !== id);
                    const deletedAssets = [...(state.deletedAssets || []).filter((item) => item.id !== id), { id, deletedAt: now }];
                    get().cleanupImages({ assets });
                    return { assets, deletedAssets };
                }),
            replaceAssets: (assets, deletedAssets = []) => set({ assets, deletedAssets }),
            cleanupImages: (extra) => {
                window.setTimeout(async () => {
                    try {
                        const { useCanvasStore, persistentCanvasStorageKeys } = await import("@/stores/canvas/use-canvas-store");
                        // 生图工作台的结果图不在 assets/projects 里，必须一起纳入保留集，否则会被当孤儿回收
                        const { useEcomStudioStore, persistentStudioStorageKeys } = await import("@/stores/studio/use-ecom-studio-store");
                        // 对话工作台的生成结果与会话附件同样只靠 storageKey 活着：删素材 / 删项目时若漏掉
                        // （或刷新后尚未 hydration 完），整批历史图片会被当孤儿清空，后续再聊就会报临时地址失效
                        const { useAgentStore, persistentAgentStorageKeys } = await import("@/stores/agent/use-agent-store");
                        // 提示词库的缩略图同样只靠 storageKey 活着，它既不属于素材也不属于任何画布项目，
                        // 漏掉这里就会在「删素材 / 删项目」时被清空，而且 coverUrl 是会话级 blob URL，删了就再也回不来
                        const { usePromptLibraryStore, persistentPromptStorageKeys } = await import("@/stores/use-prompt-library-store");
                        // 刷新后立刻删素材/项目时，画布/提示词库/对话工作台/图像工作台可能还没 hydration 完，统一从存储里各取一份兜底
                        const [canvasKeys, promptKeys, agentKeys, studioKeys] = await Promise.all([
                            useCanvasStore.getState().hydrated ? Promise.resolve(new Set<string>()) : persistentCanvasStorageKeys(),
                            persistentPromptStorageKeys(),
                            persistentAgentStorageKeys(),
                            persistentStudioStorageKeys(),
                        ]);
                        const extraKeys = [...canvasKeys, ...promptKeys, ...agentKeys, ...studioKeys];
                        /*
                         * 参考图也常直接复用结果图的 storageKey（「用作参考图」），只留 results 不够：
                         * 结果被删掉之后，参考图还指着同一份 blob，漏掉它就会在清理时变成破图。
                         */
                        const studioState = useEcomStudioStore.getState();
                        const agentState = useAgentStore.getState();
                        const keep = [extra, studioState.results, studioState.editInputs, studioState.productImage, studioState.references, agentState.results, agentState.conversations, usePromptLibraryStore.getState().prompts];
                        await cleanupUnusedImages({ assets: get().assets, projects: useCanvasStore.getState().projects, extra: keep }, extraKeys);
                        await cleanupUnusedMedia({ assets: get().assets, projects: useCanvasStore.getState().projects, extra: keep }, extraKeys);
                    } catch {
                        // 忽略后台清理异常，避免未捕获拒绝
                    }
                }, 0);
            },
        }),
        {
            name: ASSET_STORE_KEY,
            storage: assetStorage,
            partialize: (state) => ({ assets: state.assets, deletedAssets: state.deletedAssets }) as StorageValue<AssetStore>["state"],
            onRehydrateStorage: () => () => {
                useAssetStore.setState({ hydrated: true });
            },
        },
    ),
);
