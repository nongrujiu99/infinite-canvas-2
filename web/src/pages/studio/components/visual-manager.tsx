import type { AiConfig } from "@/stores/use-config-store";
import { useAllEcomStyles } from "@/stores/studio/use-ecom-style-store";

import { StyleManagerPanel } from "./style-manager";

/**
 * 视觉配方管理。
 *
 * 平台与场景移除后，配方是画面唯一的来源，所以这里只有配方一个维度，
 * 不再需要页签——原来那层页签存在的理由是「配方」和「场景」共用同一个管理入口。
 */
export function VisualManager({ open, onClose, config }: { open: boolean; onClose: () => void; config: AiConfig }) {
    const styles = useAllEcomStyles();

    if (!open) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-6" onClick={onClose}>
            <div className="flex h-full max-h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl" onClick={(event) => event.stopPropagation()}>
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                    <div className="min-w-0">
                        <h2 className="text-base font-medium text-foreground">
                            视觉配方管理 <span className="tabular-nums text-muted-foreground">{styles.length}</span>
                        </h2>
                        <p className="text-xs text-muted-foreground">内置项只读，改动存成覆盖层，随时可以恢复默认。自建项独立存放，可停用、可复制。</p>
                    </div>
                    <button type="button" className="rounded-lg px-2 py-1.5 text-sm text-muted-foreground hover:text-foreground" onClick={onClose}>
                        关闭
                    </button>
                </header>

                <StyleManagerPanel config={config} />
            </div>
        </div>
    );
}
