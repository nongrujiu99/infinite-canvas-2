import { Tooltip } from "antd";
import { Package, Wand2, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { STUDIO_ENTRIES, STUDIO_ENTRY_LABEL_KEY } from "@/constant/studio/modes";
import { cn } from "@/lib/utils";
import type { StudioEntry } from "@/stores/studio/use-ecom-studio-store";

/** 图标只在这里用：产品图是一件东西，自由生图是凭空写或照着图改。 */
const ENTRY_ICON: Record<StudioEntry, LucideIcon> = {
    product: Package,
    free: Wand2,
};

/**
 * 左侧入口竖栏（仅 ≥ xl）。
 *
 * 标题、两个入口、渠道状态一起竖着放：横向省下一条通栏，纵向把标题与入口合成一列，
 * 页面从「顶栏 + 内容」变成「导航 + 控制 + 结果」三栏。
 * 渠道状态从页头右上角移到栏底，既是「模型能不能用」的常驻提示，也填住竖栏下半截的空白。
 */
export function ModeRail({
    entry,
    onSelect,
    runningEntries,
    channelReady,
    modelName,
    subtitle,
    className,
}: {
    entry: StudioEntry;
    onSelect: (entry: StudioEntry) => void;
    runningEntries?: Partial<Record<StudioEntry, boolean>>;
    channelReady: boolean;
    modelName: string;
    subtitle: string;
    className?: string;
}) {
    const { t } = useTranslation();

    return (
        <div className={cn("min-h-0 flex-col rounded-xl border border-border bg-card p-2", className)}>
            <div className="px-2 pt-1 pb-3">
                {/* 竖栏只有 136px，副标题放不下；留在 title 里，悬停仍能看到这页是做什么的 */}
                <h1 className="truncate text-[15px] leading-6 font-semibold text-foreground" title={subtitle}>
                    {t("navigation.image")}
                </h1>
            </div>

            <nav aria-label={t("studio.mode.switchHint")} className="flex flex-col gap-0.5">
                {STUDIO_ENTRIES.map((item) => {
                    const Icon = ENTRY_ICON[item];
                    const active = item === entry;
                    return (
                        <button
                            key={item}
                            type="button"
                            onClick={() => onSelect(item)}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                                "flex w-full items-center gap-2 rounded-lg border-l-2 py-1.5 pr-1.5 pl-1.5 text-left text-xs transition",
                                active
                                    ? "border-primary bg-primary/10 font-medium text-primary"
                                    : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
                            )}
                        >
                            <Icon className="size-3.5 shrink-0" strokeWidth={1.8} />
                            <span className="min-w-0 flex-1 truncate">{t(STUDIO_ENTRY_LABEL_KEY[item])}</span>
                            {runningEntries?.[item] ? <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" /> : null}
                        </button>
                    );
                })}
            </nav>

            <div className="mt-auto border-t border-border/70 pt-2">
                <Tooltip title={`${modelName} · ${channelReady ? t("studio.settings.model") : t("studio.noChannel")}`} placement="right" mouseEnterDelay={0.3}>
                    <div className="flex items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
                        <span className={cn("size-1.5 shrink-0 rounded-full", channelReady ? "bg-emerald-500" : "bg-amber-500")} />
                        <span className="min-w-0 truncate">{modelName}</span>
                    </div>
                </Tooltip>
            </div>
        </div>
    );
}

/**
 * 窄屏（< xl）的横向分段。
 *
 * 竖栏在 1024px 下会把结果墙压到 300px 出头，所以这一档退回标题下方一条分段：
 * 不追求省空间，只保证两个入口还在、且与竖栏共用同一份顺序与文案。
 */
export function ModeSegment({
    entry,
    onSelect,
    runningEntries,
    className,
}: {
    entry: StudioEntry;
    onSelect: (entry: StudioEntry) => void;
    runningEntries?: Partial<Record<StudioEntry, boolean>>;
    className?: string;
}) {
    const { t } = useTranslation();

    return (
        <div className={cn("flex rounded-lg border border-border bg-muted/40 p-0.5", className)}>
            {STUDIO_ENTRIES.map((item) => {
                const Icon = ENTRY_ICON[item];
                const active = item === entry;
                return (
                    <button
                        key={item}
                        type="button"
                        onClick={() => onSelect(item)}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                            "flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-xs whitespace-nowrap transition-colors",
                            active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                        )}
                    >
                        <Icon className="size-3.5 shrink-0" strokeWidth={1.8} />
                        {t(STUDIO_ENTRY_LABEL_KEY[item])}
                        {runningEntries?.[item] ? <span className={cn("size-1.5 shrink-0 animate-pulse rounded-full", active ? "bg-primary-foreground" : "bg-primary")} /> : null}
                    </button>
                );
            })}
        </div>
    );
}
