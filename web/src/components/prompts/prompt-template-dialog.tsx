import { useEffect, useMemo, useRef, useState } from "react";
import { AutoComplete, Button, Input, Modal, Select } from "antd";
import { ImagePlus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { usePromptLibraryStore } from "@/stores/use-prompt-library-store";

export type PromptTemplateDraft = {
    title: string;
    prompt: string;
    category: string;
    tags: string[];
    coverFile?: File | null;
    coverRemoved?: boolean;
};

/**
 * 存 / 改一条提示词模板。
 *
 * 既支持从图片节点/工作台结果保存，也支持在「我的资产 → 提示词」手动新建或编辑（可选上传封面图）。
 */
export function PromptTemplateDialog({
    open,
    coverUrl,
    value,
    editing = false,
    allowCoverUpload = false,
    modalTitle,
    onSave,
    onClose,
    onDelete,
}: {
    open: boolean;
    coverUrl: string;
    value: PromptTemplateDraft;
    editing?: boolean;
    allowCoverUpload?: boolean;
    modalTitle?: string;
    onSave: (draft: PromptTemplateDraft) => void | Promise<void>;
    onClose: () => void;
    onDelete?: () => void;
}) {
    const { t } = useTranslation();
    const prompts = usePromptLibraryStore((state) => state.prompts);
    const coverInputRef = useRef<HTMLInputElement>(null);
    const [title, setTitle] = useState(value.title);
    const [prompt, setPrompt] = useState(value.prompt);
    const [category, setCategory] = useState(value.category);
    const [tags, setTags] = useState<string[]>(value.tags);
    const [coverFile, setCoverFile] = useState<File | null>(null);
    const [coverPreviewUrl, setCoverPreviewUrl] = useState("");
    const [coverRemoved, setCoverRemoved] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    // 打开时按传入值重置表单；输入过程中 value 不变，所以不会把正在写的内容冲掉
    const signature = `${value.title}\u0000${value.prompt}\u0000${value.category}\u0000${value.tags.join(",")}\u0000${coverUrl}`;
    const [seenSignature, setSeenSignature] = useState("");
    if (open && signature !== seenSignature) {
        setSeenSignature(signature);
        setTitle(value.title);
        setPrompt(value.prompt);
        setCategory(value.category);
        setTags(value.tags);
        setCoverFile(null);
        setCoverRemoved(false);
        setSaving(false);
        setError("");
    }
    if (!open && seenSignature) {
        setSeenSignature("");
        if (coverFile) setCoverFile(null);
        if (saving) setSaving(false);
    }

    useEffect(() => {
        if (!coverFile) {
            setCoverPreviewUrl("");
            return;
        }
        const url = URL.createObjectURL(coverFile);
        setCoverPreviewUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [coverFile]);

    const displayedCover = coverPreviewUrl || (coverRemoved ? "" : coverUrl);

    const categoryOptions = useMemo(() => {
        const names = Array.from(new Set(prompts.map((item) => item.category?.trim()).filter((name): name is string => Boolean(name))));
        return names.map((name) => ({ value: name }));
    }, [prompts]);
    const tagOptions = useMemo(() => {
        const names = Array.from(new Set(prompts.flatMap((item) => item.tags).filter(Boolean)));
        return names.map((name) => ({ value: name, label: name }));
    }, [prompts]);

    const save = async () => {
        if (saving) return;
        const cleanPrompt = prompt.trim();
        if (!cleanPrompt) {
            setError(t("canvas.promptLibrary.promptRequired"));
            return;
        }
        setSaving(true);
        try {
            await onSave({
                title: title.trim() || value.title || cleanPrompt.slice(0, 28),
                prompt: cleanPrompt,
                category: category.trim(),
                tags,
                ...(allowCoverUpload ? { coverFile, coverRemoved } : {}),
            });
        } finally {
            setSaving(false);
        }
    };

    const pickCover = (file?: File) => {
        if (!file || !file.type.startsWith("image/")) return;
        setCoverFile(file);
        setCoverRemoved(false);
    };

    return (
        <Modal
            title={modalTitle || (editing ? t("canvas.promptLibrary.editTitle") : t("canvas.promptLibrary.saveTitle"))}
            open={open}
            width={760}
            onCancel={onClose}
            destroyOnHidden
            footer={
                <div className="flex items-center justify-between gap-2">
                    <div>
                        {onDelete ? (
                            <Button danger type="text" onClick={onDelete}>
                                {t("canvas.promptLibrary.delete")}
                            </Button>
                        ) : null}
                    </div>
                    <div className="flex gap-2">
                        <Button disabled={saving} onClick={onClose}>{t("common.cancel")}</Button>
                        <Button type="primary" loading={saving} onClick={() => void save()}>{t("common.save")}</Button>
                    </div>
                </div>
            }
        >
            <div className="flex gap-4">
                {displayedCover || allowCoverUpload ? (
                <div className="w-48 shrink-0">
                    {displayedCover ? (
                        <div className="space-y-2">
                            <img src={displayedCover} alt="" className="aspect-[4/3] w-full rounded-lg border border-border object-cover" />
                            {allowCoverUpload ? (
                                <div className="flex items-center gap-1.5">
                                    <Button size="small" block icon={<ImagePlus className="size-3.5" />} onClick={() => coverInputRef.current?.click()}>
                                        {t("prompts.changeCover")}
                                    </Button>
                                    <Button
                                        size="small"
                                        danger
                                        type="text"
                                        icon={<Trash2 className="size-3.5" />}
                                        onClick={() => {
                                            setCoverFile(null);
                                            setCoverRemoved(true);
                                        }}
                                    />
                                </div>
                            ) : null}
                        </div>
                    ) : allowCoverUpload ? (
                        <button
                            type="button"
                            onClick={() => coverInputRef.current?.click()}
                            className="flex aspect-[4/3] w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 px-3 text-center text-xs text-muted-foreground transition hover:border-primary hover:text-foreground"
                        >
                            <ImagePlus className="size-5 opacity-75" />
                            <span>{t("prompts.uploadCover")}</span>
                        </button>
                    ) : null}
                    {allowCoverUpload ? (
                        <input
                            ref={coverInputRef}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(event) => {
                                pickCover(event.target.files?.[0]);
                                event.target.value = "";
                            }}
                        />
                    ) : null}
                </div>
                ) : null}
                <div className="min-w-0 flex-1">
                    <div className="mb-1 text-xs font-medium text-muted-foreground">{t("canvas.promptLibrary.titleLabel")}</div>
                    <Input value={title} placeholder={t("canvas.promptLibrary.titlePlaceholder")} onChange={(event) => setTitle(event.target.value)} />
                    <div className="mt-3 grid grid-cols-2 gap-3">
                        <div>
                            <div className="mb-1 text-xs font-medium text-muted-foreground">{t("canvas.promptLibrary.categoryLabel")}</div>
                            <AutoComplete
                                className="w-full"
                                value={category}
                                options={categoryOptions}
                                placeholder={t("canvas.promptLibrary.categoryPlaceholder")}
                                onChange={(next) => setCategory(next)}
                                filterOption={(input, option) => String(option?.value || "").toLowerCase().includes(input.toLowerCase())}
                            />
                        </div>
                        <div>
                            <div className="mb-1 text-xs font-medium text-muted-foreground">{t("canvas.promptLibrary.tagsLabel")}</div>
                            <Select
                                className="w-full"
                                mode="tags"
                                value={tags}
                                options={tagOptions}
                                placeholder={t("canvas.promptLibrary.tagsPlaceholder")}
                                onChange={(next) => setTags(next)}
                                tokenSeparators={[",", "，"]}
                            />
                        </div>
                    </div>
                    <div className="mb-1 mt-3 text-xs font-medium text-muted-foreground">{t("canvas.promptLibrary.promptLabel")}</div>
                    <Input.TextArea value={prompt} autoSize={{ minRows: 8, maxRows: 16 }} onChange={(event) => { setPrompt(event.target.value); setError(""); }} />
                    {error ? <div className="mt-1 text-xs text-[#ef4444]">{error}</div> : null}
                    <div className="mt-2 text-xs leading-5 text-muted-foreground">{t("canvas.promptLibrary.promptHint")}</div>
                </div>
            </div>
        </Modal>
    );
}
