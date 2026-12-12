import { App, Button } from "antd";
import { BookMarked, Download, FileUp, Images, Plus, Upload } from "lucide-react";
import { type UIEvent, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { PromptTemplateDialog, type PromptTemplateDraft } from "@/components/prompts/prompt-template-dialog";
import { exportPromptLibrary, parsePromptLibraryImportFile } from "@/lib/prompt-library-transfer";
import { cn } from "@/lib/utils";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { useAssetStore } from "@/stores/use-asset-store";
import { usePromptLibraryStore } from "@/stores/use-prompt-library-store";
import { MaterialsView } from "./components/materials-view";
import { PromptsView } from "./components/prompts-view";

type AssetsTab = "materials" | "prompts";

export default function AssetsPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const [searchParams, setSearchParams] = useSearchParams();
    const activeTab: AssetsTab = searchParams.get("tab") === "prompts" ? "prompts" : "materials";

    const materialInputRef = useRef<HTMLInputElement>(null);
    const promptImportRef = useRef<HTMLInputElement>(null);
    const loadMorePromptsRef = useRef<(() => void) | null>(null);

    const [uploadingMaterial, setUploadingMaterial] = useState(false);
    const [exportingPrompts, setExportingPrompts] = useState(false);
    const [importingPrompts, setImportingPrompts] = useState(false);
    const [createPromptOpen, setCreatePromptOpen] = useState(false);

    const assetsHydrated = useAssetStore((state) => state.hydrated);
    const assets = useAssetStore((state) => state.assets);
    const addAsset = useAssetStore((state) => state.addAsset);
    const promptsHydrated = usePromptLibraryStore((state) => state.hydrated);
    const savedPrompts = usePromptLibraryStore((state) => state.prompts);
    const addPrompt = usePromptLibraryStore((state) => state.addPrompt);
    const importPrompts = usePromptLibraryStore((state) => state.importPrompts);

    const changeTab = (next: AssetsTab) => {
        if (next === "prompts") setSearchParams({ tab: "prompts" }, { replace: true });
        else setSearchParams({}, { replace: true });
    };

    const handleUploadMaterials = async (fileList: FileList | null) => {
        const files = Array.from(fileList || []);
        if (!files.length || uploadingMaterial) return;
        setUploadingMaterial(true);
        let added = 0;
        try {
            for (const file of files) {
                if (file.type.startsWith("image/")) {
                    const image = await uploadImage(file);
                    addAsset({
                        kind: "image",
                        title: file.name || t("assets.kinds.image"),
                        coverUrl: image.url,
                        tags: [],
                        data: { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType },
                    });
                    added += 1;
                } else if (file.type.startsWith("video/")) {
                    const media = await uploadMediaFile(file, "video");
                    addAsset({
                        kind: "video",
                        title: file.name || t("assets.kinds.video"),
                        coverUrl: "",
                        tags: [],
                        data: { url: media.url, storageKey: media.storageKey, width: media.width || 0, height: media.height || 0, bytes: media.bytes, mimeType: media.mimeType },
                    });
                    added += 1;
                }
            }
            if (added) message.success(t("canvas.sidePanel.addedAssets", { count: added }));
            else message.warning(t("canvas.sidePanel.mediaOnly"));
        } catch {
            message.error(t("canvas.sidePanel.addFailed"));
        } finally {
            setUploadingMaterial(false);
            if (materialInputRef.current) materialInputRef.current.value = "";
        }
    };

    const handleExportPrompts = async () => {
        if (!savedPrompts.length || exportingPrompts) return;
        setExportingPrompts(true);
        try {
            await exportPromptLibrary(savedPrompts, t("prompts.library"));
            message.success(t("prompts.exported", { count: savedPrompts.length }));
        } catch {
            message.error(t("prompts.exportFailed"));
        } finally {
            setExportingPrompts(false);
        }
    };

    const handleImportPrompts = async (file?: File) => {
        if (!file || importingPrompts) return;
        setImportingPrompts(true);
        try {
            const items = await parsePromptLibraryImportFile(file);
            if (!items.length) {
                message.warning(t("prompts.importEmpty"));
                return;
            }
            const { imported, skipped } = importPrompts(items);
            if (imported > 0 && skipped > 0) message.success(t("prompts.importedWithSkipped", { count: imported, skipped }));
            else if (imported > 0) message.success(t("prompts.imported", { count: imported }));
            else message.info(t("prompts.importAllDuplicate", { count: skipped }));
        } catch {
            message.error(t("prompts.importFailed"));
        } finally {
            setImportingPrompts(false);
            if (promptImportRef.current) promptImportRef.current.value = "";
        }
    };

    const handleCreatePrompt = async ({ title, prompt, category, tags, coverFile }: PromptTemplateDraft) => {
        try {
            let coverUrl = "";
            let coverStorageKey: string | undefined;
            if (coverFile) {
                const uploaded = await uploadImage(coverFile);
                coverUrl = uploaded.url;
                coverStorageKey = uploaded.storageKey;
            }
            addPrompt({ title, prompt, category, tags, coverUrl, ...(coverStorageKey ? { coverStorageKey } : {}) });
            setCreatePromptOpen(false);
            message.success(t("canvas.promptLibrary.saved"));
        } catch {
            message.error(t("common.imageReadFailed"));
        }
    };

    const handleScroll = (event: UIEvent<HTMLDivElement>) => {
        if (activeTab !== "prompts") return;
        const target = event.currentTarget;
        if (target.scrollTop + target.clientHeight >= target.scrollHeight - 160) {
            loadMorePromptsRef.current?.();
        }
    };

    return (
        <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
            <main className="min-h-0 flex-1 overflow-y-auto bg-background px-5 py-7 sm:px-8 sm:py-9" onScroll={handleScroll}>
                <div className="mx-auto max-w-7xl">
                    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                        <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5" role="tablist">
                            {(
                                [
                                    { value: "materials", icon: Images, label: `${t("assets.tabs.materials")} (${assets.length})` },
                                    { value: "prompts", icon: BookMarked, label: `${t("assets.tabs.prompts")} (${savedPrompts.length})` },
                                ] as const
                            ).map((tab) => {
                                const Icon = tab.icon;
                                const active = activeTab === tab.value;
                                return (
                                    <button
                                        key={tab.value}
                                        type="button"
                                        role="tab"
                                        aria-selected={active}
                                        onClick={() => changeTab(tab.value)}
                                        className={cn(
                                            "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                                            active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                                        )}
                                    >
                                        <Icon className="size-3.5" />
                                        <span>{tab.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            {activeTab === "materials" ? (
                                <Button
                                    type="primary"
                                    disabled={!assetsHydrated || uploadingMaterial}
                                    loading={uploadingMaterial}
                                    icon={<Upload className="size-4" />}
                                    onClick={() => materialInputRef.current?.click()}
                                >
                                    {t("assets.uploadMaterial")}
                                </Button>
                            ) : (
                                <>
                                    <Button
                                        disabled={!promptsHydrated || importingPrompts}
                                        loading={importingPrompts}
                                        icon={<FileUp className="size-4" />}
                                        onClick={() => promptImportRef.current?.click()}
                                    >
                                        {t("prompts.import")}
                                    </Button>
                                    <Button
                                        disabled={!promptsHydrated || exportingPrompts || savedPrompts.length === 0}
                                        loading={exportingPrompts}
                                        icon={<Download className="size-4" />}
                                        onClick={() => void handleExportPrompts()}
                                    >
                                        {t("prompts.export")}
                                    </Button>
                                    <Button
                                        type="primary"
                                        disabled={!promptsHydrated}
                                        icon={<Plus className="size-4" />}
                                        onClick={() => setCreatePromptOpen(true)}
                                    >
                                        {t("prompts.create")}
                                    </Button>
                                </>
                            )}
                        </div>
                    </header>
                    {activeTab === "materials" ? <MaterialsView /> : <PromptsView loadMoreRef={loadMorePromptsRef} />}
                </div>
            </main>

            <input
                ref={materialInputRef}
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={(event) => void handleUploadMaterials(event.target.files)}
            />
            <input
                ref={promptImportRef}
                type="file"
                accept="application/zip,.zip,application/json,.json"
                className="hidden"
                onChange={(event) => void handleImportPrompts(event.target.files?.[0])}
            />
            <PromptTemplateDialog
                open={createPromptOpen}
                allowCoverUpload
                modalTitle={t("prompts.create")}
                coverUrl=""
                value={{ title: "", prompt: "", category: "", tags: [] }}
                onSave={handleCreatePrompt}
                onClose={() => setCreatePromptOpen(false)}
            />
        </div>
    );
}
