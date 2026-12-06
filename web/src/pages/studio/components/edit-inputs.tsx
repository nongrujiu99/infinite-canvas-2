import { App, Spin, Tooltip } from "antd";
import { ImagePlus, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EDIT_INPUT_MAX } from "@/constant/studio/edit";
import { cn } from "@/lib/utils";
import { uploadImage } from "@/services/image-storage";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";

/**
 * 自由生图的参考图槽位（0–4 张，可选）。
 *
 * 与产品图模式的上传框不是一套：那里只允许一件产品、还要顺带识别，
 * 这里可以是「主体 + 风格参考 + 场景参考」，顺序就是提交顺序，所以要编号、可单张移除。
 * 槽位固定 4 格，没放满时最后一格是添加入口，用户一眼能看出还能加几张；
 * 一张都没有时不是错误状态——那是纯文生图，所以计数位显示「可选」而不是「0/4」。
 */
export function EditInputs() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const inputRef = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [dragging, setDragging] = useState(false);

    const inputs = useEcomStudioStore((state) => state.editInputs);
    const addEditInput = useEcomStudioStore((state) => state.addEditInput);
    const removeEditInput = useEcomStudioStore((state) => state.removeEditInput);

    const remaining = EDIT_INPUT_MAX - inputs.length;
    // 一张都没有时整行进图：一格 + 三格空白看起来像缺了半页，横条也更明确地说「这里可以放」
    const empty = inputs.length === 0;

    async function acceptFiles(list: FileList | null) {
        const files = Array.from(list ?? []);
        if (!files.length) return;
        const images = files.filter((file) => file.type.startsWith("image/"));
        if (!images.length) {
            message.error(t("studio.product.notImage"));
            return;
        }
        // 一次拖进来超过剩余格数时只取前面几张，多出来的不静默吞掉
        const accepted = images.slice(0, remaining);
        if (images.length > accepted.length) message.info(t("studio.mode.editTooMany", { max: EDIT_INPUT_MAX }));
        setUploading(true);
        try {
            for (const file of accepted) {
                const uploaded = await uploadImage(file);
                addEditInput({ id: nanoid(), name: file.name, type: uploaded.mimeType, dataUrl: uploaded.url, storageKey: uploaded.storageKey });
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("studio.product.uploadFailed"));
        } finally {
            setUploading(false);
        }
    }

    return (
        <div>
            <input
                ref={inputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(event) => {
                    void acceptFiles(event.target.files);
                    event.target.value = "";
                }}
            />

            <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-xs font-medium tracking-wide text-muted-foreground">{t("studio.mode.editInputs")}</span>
                {/* 0 张时写「可选」：空槽位是正常起点，不是待办事项 */}
                {inputs.length ? (
                    <span className={cn("shrink-0 text-xs tabular-nums", inputs.length >= EDIT_INPUT_MAX ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground/60")}>
                        {inputs.length}/{EDIT_INPUT_MAX}
                    </span>
                ) : (
                    <span className="shrink-0 text-xs text-muted-foreground/60">{t("studio.mode.editOptional")}</span>
                )}
            </div>

            <div className="grid grid-cols-4 gap-2">
                {inputs.map((image, index) => (
                    <div key={image.id} className="group relative aspect-square overflow-hidden rounded-lg border border-border bg-muted">
                        <img src={image.dataUrl} alt={image.name} className="size-full object-cover" loading="lazy" decoding="async" />
                        {/* 编号就是提交顺序，第一张是主体 */}
                        <span className="absolute top-1 left-1 rounded bg-background/85 px-1 text-[10px] leading-4 tabular-nums text-muted-foreground">{index + 1}</span>
                        <Tooltip title={t("studio.mode.editRemove")}>
                            <button
                                type="button"
                                aria-label={t("studio.mode.editRemove")}
                                onClick={() => removeEditInput(image.id)}
                                className="absolute top-1 right-1 grid size-5 place-items-center rounded bg-background/85 text-muted-foreground transition hover:text-destructive focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none"
                            >
                                <X className="size-3" />
                            </button>
                        </Tooltip>
                    </div>
                ))}

                {inputs.length < EDIT_INPUT_MAX ? (
                    <button
                        type="button"
                        onClick={() => inputRef.current?.click()}
                        onDragOver={(event) => {
                            event.preventDefault();
                            setDragging(true);
                        }}
                        onDragLeave={() => setDragging(false)}
                        onDrop={(event) => {
                            event.preventDefault();
                            setDragging(false);
                            void acceptFiles(event.dataTransfer.files);
                        }}
                        className={cn(
                            "flex items-center justify-center rounded-lg border border-dashed text-muted-foreground transition",
                            empty ? "col-span-4 h-[72px] flex-row gap-2" : "aspect-square flex-col gap-1",
                            dragging ? "border-primary bg-primary/5 text-primary" : "border-border hover:border-primary/40 hover:bg-muted/40 hover:text-foreground",
                        )}
                    >
                        {uploading ? <Spin size="small" /> : <ImagePlus className="size-4" />}
                        <span className="text-[11px] leading-3">{t("studio.mode.editAdd")}</span>
                    </button>
                ) : null}
            </div>

            {/* 空槽位是正常起点（纯文生图），不写解释；加了图才提示顺序含义 */}
            {inputs.length ? <p className="mt-1.5 text-xs leading-4 text-muted-foreground">{t("studio.mode.editInputsHint")}</p> : null}
        </div>
    );
}
