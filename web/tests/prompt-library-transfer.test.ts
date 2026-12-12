import { afterEach, expect, mock, spyOn, test } from "bun:test";

const memoryStorage = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => memoryStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void memoryStorage.set(key, value),
    removeItem: (key: string) => void memoryStorage.delete(key),
    clear: () => void memoryStorage.clear(),
    key: (index: number) => [...memoryStorage.keys()][index] ?? null,
    get length() {
        return memoryStorage.size;
    },
};

const imageStorage = await import("../src/services/image-storage");
const { buildPromptLibraryExportZip, parsePromptLibraryImportFile } = await import("../src/lib/prompt-library-transfer");
const { readZip } = await import("../src/lib/zip");
const { usePromptLibraryStore } = await import("../src/stores/use-prompt-library-store");

afterEach(() => {
    mock.restore();
    memoryStorage.clear();
    usePromptLibraryStore.getState().replacePrompts([], []);
});

test("buildPromptLibraryExportZip packs cover images once per storageKey and parsePromptLibraryImportFile restores them", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const imageBlob = new Blob([pngBytes], { type: "image/png" });
    spyOn(imageStorage, "getImageBlob").mockImplementation(async (key) => (key === "image:cover-1" ? imageBlob : null));

    const zipBlob = await buildPromptLibraryExportZip([
        {
            id: "p1",
            title: "玻璃质感",
            prompt: "studio photo of frosted glass bottle",
            coverUrl: "blob:expired-session-url",
            coverStorageKey: "image:cover-1",
            category: "产品",
            tags: ["玻璃", "极简"],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
            id: "p2",
            title: "同图复用",
            prompt: "minimalist studio lighting",
            coverUrl: "blob:expired-session-url",
            coverStorageKey: "image:cover-1",
            category: "产品",
            tags: ["极简"],
            createdAt: "2026-12-02T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
        },
    ]);

    const entries = await readZip(zipBlob);
    const manifest = JSON.parse(await entries.get("prompts.json")!.text());
    expect(manifest.kind).toBe("prompt-library");
    expect(manifest.prompts).toHaveLength(2);
    // 同一张图去重只打包一份，且不导出临时 blob: URL
    expect(manifest.files).toHaveLength(1);
    expect(manifest.prompts[0].coverUrl).toBeUndefined();
    expect(manifest.prompts[0].coverStorageKey).toBe("image:cover-1");
    expect(entries.has(manifest.files[0].path)).toBe(true);

    const restoredBlobs = new Map<string, Blob>();
    spyOn(imageStorage, "setImageBlob").mockImplementation(async (key, blob) => {
        restoredBlobs.set(key, blob);
        return `blob:restored-${key}`;
    });

    const imported = await parsePromptLibraryImportFile(zipBlob);
    expect(imported).toHaveLength(2);
    expect(restoredBlobs.get("image:cover-1")?.size).toBe(pngBytes.length);
    expect(imported[0].coverStorageKey).toBe("image:cover-1");
    expect(imported[0].coverUrl).toBe("blob:restored-image:cover-1");
});

test("importPrompts deduplicates by id/content and clears tombstones for re-imported ids", () => {
    const store = usePromptLibraryStore.getState();
    store.replacePrompts(
        [
            {
                id: "existing-1",
                title: "已有模板",
                prompt: "clean studio table",
                coverUrl: "",
                category: "产品",
                tags: [],
                createdAt: "2026-12-01T00:00:00.000Z",
                updatedAt: "2026-12-01T00:00:00.000Z",
            },
        ],
        [{ id: "revived-1", deletedAt: "2026-12-05T00:00:00.000Z" }],
    );

    const result = store.importPrompts([
        { id: "existing-1", title: "已有模板", prompt: "clean studio table", coverUrl: "", category: "产品", tags: [] },
        { title: "已有模板", prompt: "clean studio table", coverUrl: "", category: "产品", tags: [] },
        { id: "revived-1", title: "恢复的模板", prompt: "warm sunlight window", coverUrl: "blob:cover", coverStorageKey: "image:k1", category: "光影", tags: ["暖光"] },
    ]);

    expect(result).toEqual({ imported: 1, skipped: 2 });
    const next = usePromptLibraryStore.getState();
    expect(next.prompts).toHaveLength(2);
    expect(next.prompts[0].id).toBe("revived-1");
    expect(next.deletedPrompts).toEqual([]);
});
