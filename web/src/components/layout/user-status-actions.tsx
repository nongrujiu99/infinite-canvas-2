import type { CSSProperties } from "react";
import { Button, Popover, Tooltip } from "antd";
import dayjs from "dayjs";
import { Cloud, CloudAlert, CloudOff, Keyboard, LogIn, LogOut, RefreshCw, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { changeAppLocale, type AppLocale } from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { startCloudLogin, startCloudLogout } from "@/services/api/cloud-sync";
import { triggerCloudSyncNow } from "@/services/cloud-sync-engine";
import { useCloudSyncStore } from "@/stores/use-cloud-sync-store";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

type UserStatusActionsProps = {
    showConfig?: boolean;
    variant?: "default" | "canvas";
    onOpenShortcuts?: () => void;
};

export function UserStatusActions({ showConfig = true, variant = "default", onOpenShortcuts }: UserStatusActionsProps) {
    const { i18n, t } = useTranslation();
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const authStatus = useCloudSyncStore((state) => state.authStatus);
    const userEmail = useCloudSyncStore((state) => state.userEmail);
    const syncStatus = useCloudSyncStore((state) => state.syncStatus);
    const pendingCount = useCloudSyncStore((state) => state.pendingCount);
    const lastSyncedAt = useCloudSyncStore((state) => state.lastSyncedAt);
    const lastError = useCloudSyncStore((state) => state.lastError);
    const oversizedFiles = useCloudSyncStore((state) => state.oversizedFiles);
    const dismissOversizedFiles = useCloudSyncStore((state) => state.dismissOversizedFiles);

    const canvasTheme = canvasThemes[theme];
    const naturalIconClass =
        "relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10 [&_svg]:size-4";
    const iconStyle: CSSProperties | undefined = variant === "canvas" ? { color: canvasTheme.node.text } : undefined;
    const locale = i18n.resolvedLanguage as AppLocale;
    const nextLocale = locale === "zh-CN" ? "en-US" : "zh-CN";
    const languageLabel = t("topNav.switchLanguage", {
        language: t(nextLocale === "zh-CN" ? "locale.zhCN" : "locale.enUS"),
    });

    const isAuthenticated = authStatus === "authenticated";
    const statusText =
        syncStatus === "syncing"
            ? t("topNav.cloudSync.syncing")
            : syncStatus === "error"
              ? t("topNav.cloudSync.error", { reason: lastError })
              : pendingCount > 0
                ? t("topNav.cloudSync.pending", { count: pendingCount })
                : lastSyncedAt
                  ? t("topNav.cloudSync.syncedAt", { time: dayjs(lastSyncedAt).format("HH:mm:ss") })
                  : t("topNav.cloudSync.synced");

    const cloudPopoverContent = isAuthenticated ? (
        <div className="w-68 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-foreground">{userEmail}</span>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {t("topNav.cloudSync.sharedBadge")}
                </span>
            </div>
            <div className={syncStatus === "error" ? "text-destructive" : "text-muted-foreground"}>{statusText}</div>
            {oversizedFiles.length > 0 ? (
                <div className="rounded-lg border border-border p-2 text-[11px] text-muted-foreground">
                    <div>{t("topNav.cloudSync.oversizedWarning", { count: oversizedFiles.length })}</div>
                    <button
                        type="button"
                        className="mt-1 cursor-pointer font-medium text-foreground underline"
                        onClick={dismissOversizedFiles}
                    >
                        {t("topNav.cloudSync.dismissNotice")}
                    </button>
                </div>
            ) : null}
            <div className="flex items-center justify-between gap-2 pt-1">
                <Button
                    size="small"
                    icon={<RefreshCw className={`size-3.5 ${syncStatus === "syncing" ? "animate-spin" : ""}`} />}
                    disabled={syncStatus === "syncing"}
                    onClick={() => void triggerCloudSyncNow("full")}
                >
                    {t("topNav.cloudSync.syncNow")}
                </Button>
                <Button size="small" type="text" icon={<LogOut className="size-3.5" />} onClick={startCloudLogout}>
                    {t("topNav.cloudSync.logout")}
                </Button>
            </div>
        </div>
    ) : (
        <div className="w-64 space-y-2.5 text-xs">
            <div className="font-semibold text-foreground">{t("topNav.cloudSync.localMode")}</div>
            <div className="leading-5 text-muted-foreground">{t("topNav.cloudSync.localHint")}</div>
            <Button
                type="primary"
                size="small"
                block
                icon={<LogIn className="size-3.5" />}
                onClick={startCloudLogin}
            >
                {t("topNav.cloudSync.login")}
            </Button>
        </div>
    );

    return (
        <div className="inline-flex shrink-0 items-center gap-1">
            <Popover content={cloudPopoverContent} trigger="click" placement="bottomRight">
                <button
                    type="button"
                    className={naturalIconClass}
                    style={iconStyle}
                    aria-label={t("topNav.cloudSync.title")}
                    title={isAuthenticated ? `${userEmail} · ${statusText}` : t("topNav.cloudSync.localMode")}
                >
                    {!isAuthenticated ? (
                        <CloudOff className="size-4 opacity-75" />
                    ) : syncStatus === "syncing" ? (
                        <RefreshCw className="size-4 animate-spin" />
                    ) : syncStatus === "error" ? (
                        <CloudAlert className="size-4 text-destructive" />
                    ) : (
                        <Cloud className="size-4" />
                    )}
                    {isAuthenticated && oversizedFiles.length > 0 && syncStatus !== "error" ? (
                        <span className="absolute right-1 top-1 size-1.5 rounded-full bg-amber-500" />
                    ) : null}
                </button>
            </Popover>
            {showConfig ? (
                <button
                    type="button"
                    className={naturalIconClass}
                    style={iconStyle}
                    onClick={() => openConfigDialog(false)}
                    aria-label={t("navigation.config")}
                    title={t("navigation.config")}
                >
                    <Settings2 className="size-4" />
                </button>
            ) : null}
            <Tooltip title={languageLabel} mouseEnterDelay={0.2}>
                <button
                    type="button"
                    className={`${naturalIconClass} text-xs font-semibold tracking-tight`}
                    style={iconStyle}
                    onClick={() => void changeAppLocale(nextLocale)}
                    aria-label={languageLabel}
                >
                    {locale === "zh-CN" ? "中" : "EN"}
                </button>
            </Tooltip>
            <AnimatedThemeToggler
                theme={theme}
                onThemeChange={setTheme}
                className={naturalIconClass}
                style={iconStyle}
                aria-label={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
                title={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
            />
            {onOpenShortcuts ? (
                <button
                    type="button"
                    className={naturalIconClass}
                    style={iconStyle}
                    onClick={onOpenShortcuts}
                    aria-label={t("topNav.shortcuts")}
                    title={t("topNav.shortcuts")}
                >
                    <Keyboard className="size-4" />
                </button>
            ) : null}
        </div>
    );
}
