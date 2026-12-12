import { App, Button, Card, Empty, Input, Modal, Popconfirm, Select, Spin, Tag } from "antd";
import { saveAs } from "file-saver";
import { Copy, Download, FileText, Film, Image as ImageIcon, Pencil, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { useCopyText } from "@/hooks/use-copy-text";
import { cn } from "@/lib/utils";
import { formatPromptDate } from "@/services/api/prompts";
import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { getImageBlob, getImagePreviewRevision, resolveImageUrl, subscribeImagePreviews } from "@/services/image-storage";
import { assetCoverUrl, useAssetStore, type Asset, type AssetKind } from "@/stores/use-asset-store";

const ALL_KIND = "all";
const TAG_LIMIT = 24;

type KindFilter = typeof ALL_KIND | AssetKind;

export function MaterialsView() {
    const { message } = App.useApp();
    const { i18n, t } = useTranslation();
    const copyText = useCopyText();
    const hydrated = useAssetStore((state) => state.hydrated);
    const assets = useAssetStore((state) => state.assets);
    const updateAsset = useAssetStore((state) => state.updateAsset);
    const removeAsset = useAssetStore((state) => state.removeAsset);
    const previewRevision = useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);

    const [keyword, setKeyword] = useState("");
    const [selectedKind, setSelectedKind] = useState<KindFilter>(ALL_KIND);
    const [selectedTags, setSelectedTags] = useState<string[]>([]);
    const [tagsExpanded, setTagsExpanded] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [previewFullUrl, setPreviewFullUrl] = useState("");
    const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
    const [editTitle, setEditTitle] = useState("");
    const [editTags, setEditTags] = useState<string[]>([]);
    const [editContent, setEditContent] = useState("");

    const kindCounts = useMemo(() => {
        const counts: Record<KindFilter, number> = { all: assets.length, image: 0, video: 0, text: 0 };
        assets.forEach((item) => {
            counts[item.kind] += 1;
        });
        return counts;
    }, [assets]);

    const allTags = useMemo(() => {
        const set = new Set<string>();
        assets.forEach((item) => (item.tags || []).forEach((tag) => tag.trim() && set.add(tag.trim())));
        return Array.from(set);
    }, [assets]);

    const visibleTags = useMemo(() => {
        if (tagsExpanded) return allTags;
        const head = allTags.slice(0, TAG_LIMIT);
        const picked = allTags.filter((tag) => selectedTags.includes(tag) && !head.includes(tag));
        return [...head, ...picked];
    }, [allTags, selectedTags, tagsExpanded]);

    const filteredAssets = useMemo(() => {
        void previewRevision;
        const query = keyword.trim().toLowerCase();
        return assets.filter((item) => {
            if (selectedKind !== ALL_KIND && item.kind !== selectedKind) return false;
            if (selectedTags.length && !selectedTags.every((tag) => (item.tags || []).includes(tag))) return false;
            if (!query) return true;
            const textBody = item.kind === "text" ? item.data.content : "";
            return [item.title, item.source || "", item.note || "", textBody, ...(item.tags || [])].join(" ").toLowerCase().includes(query);
        });
    }, [assets, keyword, previewRevision, selectedKind, selectedTags]);

    useEffect(() => {
        let active = true;
        if (!previewAsset) {
            setPreviewFullUrl("");
            return;
        }
        if (previewAsset.kind === "image") {
            const fallback = previewAsset.data.dataUrl || previewAsset.coverUrl;
            setPreviewFullUrl(fallback);
            if (previewAsset.data.storageKey) {
                void resolveImageUrl(previewAsset.data.storageKey, fallback).then((url) => {
                    if (active && url) setPreviewFullUrl(url);
                });
            }
        } else if (previewAsset.kind === "video") {
            const fallback = previewAsset.data.url;
            setPreviewFullUrl(fallback);
            if (previewAsset.data.storageKey) {
                void resolveMediaUrl(previewAsset.data.storageKey, fallback).then((url) => {
                    if (active && url) setPreviewFullUrl(url);
                });
            }
        } else {
            setPreviewFullUrl("");
        }
        return () => {
            active = false;
        };
    }, [previewAsset]);

    const toggleTag = (tag: string) => {
        if (tag === ALL_KIND) return setSelectedTags([]);
        setSelectedTags((items) => (items.includes(tag) ? items.filter((item) => item !== tag) : [...items, tag]));
    };

    const openEdit = (asset: Asset) => {
        setEditingAsset(asset);
        setEditTitle(asset.title);
        setEditTags(asset.tags || []);
        setEditContent(asset.kind === "text" ? asset.data.content : "");
    };

    const saveEdit = () => {
        if (!editingAsset) return;
        const title = editTitle.trim();
        if (!title) {
            message.warning(t("assets.fields.titleRequired"));
            return;
        }
        const tags = Array.from(new Set(editTags.map((tag) => tag.trim()).filter(Boolean)));
        if (editingAsset.kind === "text") {
            const content = editContent.trim();
            if (!content) {
                message.warning(t("assets.fields.textRequired"));
                return;
            }
            updateAsset(editingAsset.id, { title, tags, data: { content } });
        } else {
            updateAsset(editingAsset.id, { title, tags });
        }
        setEditingAsset(null);
        message.success(t("assets.updated"));
    };

    const handleDownload = async (asset: Asset) => {
        try {
            if (asset.kind === "image") {
                const blob = asset.data.storageKey ? await getImageBlob(asset.data.storageKey) : null;
                const ext = extensionFromMime(blob?.type || asset.data.mimeType, "png");
                if (blob) {
                    saveAs(blob, `${safeBaseName(asset.title)}.${ext}`);
                    return;
                }
                const url = asset.data.dataUrl || asset.coverUrl;
                if (!url) throw new Error("missing image");
                saveAs(url, `${safeBaseName(asset.title)}.${ext}`);
                return;
            }
            if (asset.kind === "video") {
                const blob = asset.data.storageKey ? await getMediaBlob(asset.data.storageKey) : null;
                const ext = extensionFromMime(blob?.type || asset.data.mimeType, "mp4");
                if (blob) {
                    saveAs(blob, `${safeBaseName(asset.title)}.${ext}`);
                    return;
                }
                if (!asset.data.url) throw new Error("missing video");
                saveAs(asset.data.url, `${safeBaseName(asset.title)}.${ext}`);
            }
        } catch {
            message.error(t("assets.downloadFailed"));
        }
    };

    const handleDelete = (asset: Asset) => {
        removeAsset(asset.id);
        if (previewAsset?.id === asset.id) setPreviewAsset(null);
        message.success(t("assets.deleted"));
    };

    const kindOptions: Array<{ value: KindFilter; label: string }> = [
        { value: ALL_KIND, label: t("common.all") },
        { value: "image", label: t("assets.kinds.image") },
        { value: "video", label: t("assets.kinds.video") },
        { value: "text", label: t("assets.kinds.text") },
    ];

    return (
        <>
            <div className="mt-5 grid items-start gap-5 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-8">
                <aside className="flex flex-col border-b border-border pb-5 lg:sticky lg:top-0 lg:border-b-0 lg:border-r lg:pb-8 lg:pr-5">
                    <div className="thin-scrollbar max-h-72 overflow-y-auto lg:max-h-[calc(100dvh-11rem)]">
                        <div>
                            <div className="mb-2 text-xs font-semibold text-muted-foreground">{t("assets.type")}</div>
                            <div className="flex flex-col gap-0.5">
                                {kindOptions.map((option) => (
                                    <Tag.CheckableTag
                                        key={option.value}
                                        checked={selectedKind === option.value}
                                        className={cn("prompt-filter-tag flex w-full items-center justify-between text-left", selectedKind === option.value && "is-active")}
                                        onChange={() => setSelectedKind(option.value)}
                                    >
                                        <span>{option.label}</span>
                                        <span className="ml-2 text-[11px] opacity-60 tabular-nums">{kindCounts[option.value]}</span>
                                    </Tag.CheckableTag>
                                ))}
                            </div>
                        </div>

                        {allTags.length > 0 ? (
                            <div className="mt-6">
                                <div className="mb-2 text-xs font-semibold text-muted-foreground">{t("assets.fields.tags")}</div>
                                <div className="flex flex-wrap gap-1.5">
                                    <Tag.CheckableTag
                                        checked={selectedTags.length === 0}
                                        className={cn("prompt-filter-tag", selectedTags.length === 0 && "is-active")}
                                        onChange={() => toggleTag(ALL_KIND)}
                                    >
                                        {t("common.all")}
                                    </Tag.CheckableTag>
                                    {visibleTags.map((tag) => {
                                        const active = selectedTags.includes(tag);
                                        return (
                                            <Tag.CheckableTag
                                                key={tag}
                                                checked={active}
                                                className={cn("prompt-filter-tag", active && "is-active")}
                                                onChange={() => toggleTag(tag)}
                                            >
                                                {tag}
                                            </Tag.CheckableTag>
                                        );
                                    })}
                                </div>
                            </div>
                        ) : null}
                    </div>
                    {allTags.length > TAG_LIMIT ? (
                        <button
                            type="button"
                            onClick={() => setTagsExpanded((value) => !value)}
                            className="mt-2 self-start text-xs text-muted-foreground transition hover:text-foreground"
                        >
                            {tagsExpanded ? t("prompts.tagsCollapse") : t("prompts.tagsMore", { count: allTags.length - TAG_LIMIT })}
                        </button>
                    ) : null}
                </aside>

                <section className="min-w-0">
                    <Input
                        size="large"
                        allowClear
                        prefix={<Search className="size-4 text-muted-foreground" />}
                        value={keyword}
                        placeholder={t("assets.search")}
                        onChange={(event) => setKeyword(event.target.value)}
                    />
                    {!hydrated ? (
                        <div className="flex h-60 items-center justify-center"><Spin /></div>
                    ) : filteredAssets.length === 0 ? (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("assets.empty")} className="py-16" />
                    ) : (
                        <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                            {filteredAssets.map((asset) => {
                                const cover = assetCoverUrl(asset);
                                const dimensions =
                                    asset.kind === "image" && asset.data.width > 0 && asset.data.height > 0
                                        ? `${asset.data.width}×${asset.data.height}`
                                        : asset.kind === "video" && asset.data.width > 0 && asset.data.height > 0
                                          ? `${asset.data.width}×${asset.data.height}`
                                          : "";
                                return (
                                    <Card
                                        key={asset.id}
                                        hoverable
                                        className="flex h-full flex-col overflow-hidden"
                                        styles={{ body: { display: "flex", flex: 1, flexDirection: "column", padding: 0 } }}
                                        cover={
                                            <button type="button" className="relative block w-full cursor-pointer text-left" onClick={() => setPreviewAsset(asset)}>
                                                {asset.kind === "image" && cover ? (
                                                    <img src={cover} alt={asset.title} className="aspect-[4/3] w-full object-cover" loading="lazy" />
                                                ) : asset.kind === "video" ? (
                                                    <div className="relative aspect-[4/3] w-full bg-muted">
                                                        {asset.data.url ? (
                                                            <video src={asset.data.url} className="size-full object-cover" muted playsInline preload="metadata" />
                                                        ) : (
                                                            <span className="grid size-full place-items-center text-muted-foreground">
                                                                <Film className="size-8" />
                                                            </span>
                                                        )}
                                                        <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[11px] text-white">
                                                            <Film className="size-3" />
                                                            {t("assets.kinds.video")}
                                                        </span>
                                                    </div>
                                                ) : asset.kind === "text" ? (
                                                    <div className="flex aspect-[4/3] w-full flex-col justify-between bg-muted/60 p-4 text-left">
                                                        <p className="line-clamp-4 whitespace-pre-wrap text-xs leading-5 text-foreground/85">{asset.data.content}</p>
                                                        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                                            <FileText className="size-3" />
                                                            {t("assets.kinds.text")}
                                                        </span>
                                                    </div>
                                                ) : (
                                                    <span className="grid aspect-[4/3] w-full place-items-center bg-muted text-muted-foreground">
                                                        <ImageIcon className="size-8" />
                                                    </span>
                                                )}
                                                {dimensions ? (
                                                    <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white tabular-nums">
                                                        {dimensions}
                                                    </span>
                                                ) : null}
                                            </button>
                                        }
                                    >
                                        <button type="button" className="block w-full flex-1 cursor-pointer text-left" onClick={() => setPreviewAsset(asset)}>
                                            <div className="p-4">
                                                <div className="flex items-start justify-between gap-2">
                                                    <h2 className="line-clamp-1 text-sm font-semibold text-foreground">{asset.title}</h2>
                                                    <span className="shrink-0 text-xs text-muted-foreground">{formatPromptDate(asset.updatedAt, i18n.resolvedLanguage)}</span>
                                                </div>
                                                {asset.tags?.length ? (
                                                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                                                        {asset.tags.map((tag) => (
                                                            <Tag key={tag} className="m-0 text-xs">{tag}</Tag>
                                                        ))}
                                                    </div>
                                                ) : null}
                                            </div>
                                        </button>
                                        <div className="mt-auto flex items-center gap-1 px-4 pb-4">
                                            {asset.kind === "text" ? (
                                                <Button type="text" size="small" icon={<Copy className="size-3.5" />} onClick={() => copyText(asset.data.content, t("assets.textCopied"))}>
                                                    {t("common.copy")}
                                                </Button>
                                            ) : (
                                                <Button type="text" size="small" icon={<Download className="size-3.5" />} onClick={() => void handleDownload(asset)}>
                                                    {t("common.download")}
                                                </Button>
                                            )}
                                            <Button type="text" size="small" icon={<Pencil className="size-3.5" />} onClick={() => openEdit(asset)}>
                                                {t("common.edit")}
                                            </Button>
                                            <Popconfirm
                                                title={t("assets.deleteConfirm", { name: asset.title })}
                                                okText={t("common.delete")}
                                                cancelText={t("common.cancel")}
                                                okButtonProps={{ danger: true }}
                                                onConfirm={() => handleDelete(asset)}
                                            >
                                                <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />}>
                                                    {t("common.delete")}
                                                </Button>
                                            </Popconfirm>
                                        </div>
                                    </Card>
                                );
                            })}
                        </div>
                    )}
                </section>
            </div>

            <Modal
                open={Boolean(previewAsset)}
                title={previewAsset?.title}
                width={760}
                centered
                onCancel={() => setPreviewAsset(null)}
                footer={
                    previewAsset ? (
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-muted-foreground">
                                {previewAsset.kind === "image" && previewAsset.data.width > 0
                                    ? `${previewAsset.data.width} × ${previewAsset.data.height}`
                                    : t(`assets.kinds.${previewAsset.kind}`)}
                            </span>
                            <div className="flex items-center gap-2">
                                {previewAsset.kind === "text" ? (
                                    <Button icon={<Copy className="size-4" />} onClick={() => copyText(previewAsset.data.content, t("assets.textCopied"))}>
                                        {t("common.copy")}
                                    </Button>
                                ) : (
                                    <Button icon={<Download className="size-4" />} onClick={() => void handleDownload(previewAsset)}>
                                        {t("common.download")}
                                    </Button>
                                )}
                                <Button type="primary" onClick={() => setPreviewAsset(null)}>
                                    {t("common.done")}
                                </Button>
                            </div>
                        </div>
                    ) : null
                }
            >
                {previewAsset?.kind === "image" ? (
                    <div className="flex max-h-[68vh] items-center justify-center overflow-hidden rounded-lg bg-muted/40">
                        {previewFullUrl ? <img src={previewFullUrl} alt={previewAsset.title} className="max-h-[68vh] max-w-full object-contain" /> : null}
                    </div>
                ) : previewAsset?.kind === "video" ? (
                    <div className="flex max-h-[68vh] items-center justify-center overflow-hidden rounded-lg bg-black">
                        {previewFullUrl ? <video src={previewFullUrl} controls className="max-h-[68vh] max-w-full" /> : null}
                    </div>
                ) : previewAsset?.kind === "text" ? (
                    <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-4 font-sans text-sm leading-6 text-foreground">
                        {previewAsset.data.content}
                    </pre>
                ) : null}
            </Modal>

            <Modal
                open={Boolean(editingAsset)}
                title={t("assets.edit")}
                centered
                okText={t("common.save")}
                cancelText={t("common.cancel")}
                onOk={saveEdit}
                onCancel={() => setEditingAsset(null)}
            >
                <div className="space-y-4 pt-2">
                    <label className="block">
                        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("assets.fields.title")}</span>
                        <Input value={editTitle} placeholder={t("assets.fields.titlePlaceholder")} onChange={(event) => setEditTitle(event.target.value)} />
                    </label>
                    {editingAsset?.kind === "text" ? (
                        <label className="block">
                            <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("assets.fields.textContent")}</span>
                            <Input.TextArea rows={6} value={editContent} placeholder={t("assets.fields.textPlaceholder")} onChange={(event) => setEditContent(event.target.value)} />
                        </label>
                    ) : null}
                    <label className="block">
                        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("assets.fields.tags")}</span>
                        <Select
                            mode="tags"
                            className="w-full"
                            value={editTags}
                            placeholder={t("assets.fields.tagsPlaceholder")}
                            options={allTags.map((tag) => ({ value: tag, label: tag }))}
                            onChange={setEditTags}
                        />
                    </label>
                </div>
            </Modal>
        </>
    );
}

function safeBaseName(name: string) {
    return (name || "asset").replace(/[\\/:*?"<>|]/g, "_").replace(/\.[a-z0-9]{1,5}$/i, "") || "asset";
}

function extensionFromMime(mimeType: string | undefined, fallback: string) {
    const mime = (mimeType || "").toLowerCase();
    if (mime.includes("png")) return "png";
    if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
    if (mime.includes("webp")) return "webp";
    if (mime.includes("gif")) return "gif";
    if (mime.includes("mp4")) return "mp4";
    if (mime.includes("webm")) return "webm";
    return fallback;
}
