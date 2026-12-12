import { Alert, App, Button, Progress, Spin } from "antd";
import dayjs from "dayjs";
import type { TFunction } from "i18next";
import { Cloud, Database, FileImage, HardDrive, Layers3, LogIn, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { fetchCloudUsage, startCloudLogin, type CloudUsageResponse, type SyncEntityKind } from "@/services/api/cloud-sync";
import { clearImagePreviewCache } from "@/services/image-storage";
import { clearAllLocalStorage, clearLocalStorageStore, readLocalStorageUsage, type LocalStorageUsage } from "@/services/local-storage-usage";
import { useCloudSyncStore } from "@/stores/use-cloud-sync-store";

const storeLabelKeys: Record<string, string> = {
 app_state: "appState",
 image_files: "images",
 image_previews: "imagePreviews",
 media_files: "media",
 image_generation_logs: "imageLogs",
 video_generation_logs: "videoLogs",
 prompt_cache: "promptCache",
};

/** 这些仓库与内存中的 Zustand 状态或 blob URL 强绑定，清空后需刷新页面避免旧内存重新写回。 */
const RELOAD_STORES = new Set(["app_state", "image_files", "media_files"]);

const cloudEntityLabelKeys: Record<SyncEntityKind, string> = {
 canvas_project: "canvasProjects",
 asset: "assets",
 prompt: "prompts",
 ecom_style: "ecomStyles",
 settings: "settings",
};

export function ConfigLocalStorage({ active }: { active: boolean }) {
 const { message, modal } = App.useApp();
 const { t } = useTranslation();
 const authStatus = useCloudSyncStore((state) => state.authStatus);
 const userEmail = useCloudSyncStore((state) => state.userEmail);
 const [usage, setUsage] = useState<LocalStorageUsage | null>(null);
 const [loading, setLoading] = useState(false);
 const [clearingTarget, setClearingTarget] = useState<string | null>(null);
 const [error, setError] = useState("");
 const [cloudUsage, setCloudUsage] = useState<CloudUsageResponse | null>(null);
 const [cloudLoading, setCloudLoading] = useState(false);
 const [cloudError, setCloudError] = useState("");

 const refresh = useCallback(async () => {
 setLoading(true);
 setError("");
 try {
 setUsage(await readLocalStorageUsage());
 } catch (reason) {
 setError(reason instanceof Error ? reason.message : t("config.localStorage.readFailed"));
 } finally {
 setLoading(false);
 }
 }, [t]);

 const refreshCloud = useCallback(async () => {
 setCloudLoading(true);
 setCloudError("");
 try {
 setCloudUsage(await fetchCloudUsage());
 } catch (reason) {
 setCloudError(reason instanceof Error ? reason.message : t("config.localStorage.cloudReadFailed"));
 } finally {
 setCloudLoading(false);
 }
 }, [t]);

 useEffect(() => {
 if (active && !usage && !error && !loading) void refresh();
 }, [active, error, loading, refresh, usage]);

 useEffect(() => {
 if (active && authStatus === "authenticated" && !cloudUsage && !cloudError && !cloudLoading) void refreshCloud();
 if (authStatus !== "authenticated") {
 setCloudUsage(null);
 setCloudError("");
 }
 }, [active, authStatus, cloudError, cloudLoading, cloudUsage, refreshCloud]);

 const indexedDbBytes = usage?.contentBytes ?? 0;
 const totalRecords = usage?.databases.reduce((sum, database) => sum + database.stores.reduce((storeSum, store) => storeSum + store.records, 0), 0) ?? 0;
 const percent = usage && usage.quota > 0 ? Math.min(100, (usage.usage / usage.quota) * 100) : 0;

 const confirmClearStore = (databaseName: string, storeName: string) => {
 const label = storeLabel(storeName, t);
 const willReload = RELOAD_STORES.has(storeName);
 modal.confirm({
 title: t("config.localStorage.clearStoreTitle", { name: label }),
 content: t(willReload ? "config.localStorage.clearStoreReloadDescription" : "config.localStorage.clearStoreDescription", { name: label }),
 okText: t("config.localStorage.clear"),
 cancelText: t("common.cancel"),
 okButtonProps: { danger: true },
 onOk: async () => {
 const key = `${databaseName}:${storeName}`;
 setClearingTarget(key);
 try {
 await clearLocalStorageStore(databaseName, storeName);
 if (storeName === "image_previews") clearImagePreviewCache();
 if (willReload) {
 message.success(t("config.localStorage.clearedReloading", { name: label }));
 window.location.reload();
 return;
 }
 message.success(t("config.localStorage.clearedStore", { name: label }));
 await refresh();
 } catch (reason) {
 message.error(reason instanceof Error ? reason.message : t("config.localStorage.clearFailed"));
 } finally {
 setClearingTarget(null);
 }
 },
 });
 };

 const confirmClearAll = () => {
 modal.confirm({
 title: t("config.localStorage.clearAllTitle"),
 content: t("config.localStorage.clearAllDescription"),
 okText: t("config.localStorage.clearAll"),
 cancelText: t("common.cancel"),
 okButtonProps: { danger: true },
 onOk: async () => {
 setClearingTarget("__all__");
 try {
 await clearAllLocalStorage("infinite-canvas");
 message.success(t("config.localStorage.clearedAllReloading"));
 window.location.reload();
 } catch (reason) {
 message.error(reason instanceof Error ? reason.message : t("config.localStorage.clearFailed"));
 setClearingTarget(null);
 }
 },
 });
 };

 return (
 <div className="space-y-3">
 <section className="rounded-xl border border-border p-4">
 <div className="flex flex-wrap items-start justify-between gap-3">
 <div>
 <div className="flex items-center gap-2 text-sm font-semibold">
 <Database className="size-4" />
 {t("config.localStorage.title")}
 </div>
 <div className="mt-1 text-xs text-muted-foreground">{t("config.localStorage.description")}</div>
 </div>
 <div className="flex flex-wrap items-center gap-2">
 <Button icon={<RefreshCw className="size-4" />} loading={loading} disabled={Boolean(clearingTarget)} onClick={() => void refresh()}>
 {t("config.localStorage.refresh")}
 </Button>
 <Button danger icon={<Trash2 className="size-4" />} loading={clearingTarget === "__all__"} disabled={loading || Boolean(clearingTarget) || totalRecords === 0} onClick={confirmClearAll}>
 {t("config.localStorage.clearAll")}
 </Button>
 </div>
 </div>
 {error ? <Alert className="mt-4" type="error" showIcon title={t("config.localStorage.readFailed")} description={error} /> : null}
 {!usage && loading ? (
 <div className="flex min-h-48 items-center justify-center"><Spin /></div>
 ) : usage ? (
 <>
 <div className="mt-4 grid gap-3 sm:grid-cols-3">
 <StorageMetric icon={<Database className="size-4" />} label={t("config.localStorage.indexedDbUsage")} value={formatStorageBytes(indexedDbBytes)} hint={t("config.localStorage.contentEstimate")} />
 <StorageMetric icon={<HardDrive className="size-4" />} label={t("config.localStorage.siteUsage")} value={formatStorageBytes(usage.usage)} hint={t("config.localStorage.siteUsageHint")} />
 <StorageMetric icon={<Layers3 className="size-4" />} label={t("config.localStorage.quota")} value={formatStorageBytes(usage.quota)} hint={t("config.localStorage.quotaHint")} />
 </div>
 <div className="mt-4">
 <div className="mb-1 flex justify-between text-xs text-muted-foreground">
 <span>{t("config.localStorage.quotaProgress")}</span>
 <span className="tabular-nums">{percent.toFixed(2)}%</span>
 </div>
 <Progress percent={percent} showInfo={false} />
 </div>
 </>
 ) : null}
 </section>
 {usage?.databases.map((database) => (
 <section key={database.name} className="overflow-hidden rounded-xl border border-border">
 <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
 <div className="min-w-0">
 <div className="truncate text-sm font-semibold">{t("config.localStorage.mainDatabase")}</div>
 <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{database.name} · v{database.version}</div>
 </div>
 <div className="shrink-0 text-sm font-medium tabular-nums">{formatStorageBytes(database.bytes)}</div>
 </div>
 <div className="divide-y divide-border">
 {database.stores.map((store) => {
 const key = `${database.name}:${store.name}`;
 return (
 <div key={store.name} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-3 px-4 py-3 text-sm">
 <div className="min-w-0">
 <div className="truncate font-medium">{storeLabel(store.name, t)}</div>
 <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{store.name}</div>
 </div>
 <div className="text-right text-xs text-muted-foreground tabular-nums">{t("config.localStorage.records", { count: store.records })}</div>
 <div className="w-20 text-right font-medium tabular-nums">{formatStorageBytes(store.bytes)}</div>
 <Button
 type="text"
 size="small"
 danger
 icon={<Trash2 className="size-3.5" />}
 loading={clearingTarget === key}
 disabled={store.records === 0 || Boolean(clearingTarget)}
 onClick={() => confirmClearStore(database.name, store.name)}
 >
 {t("config.localStorage.clear")}
 </Button>
 </div>
 );
 })}
 </div>
 </section>
 ))}
 <section className="overflow-hidden rounded-xl border border-border">
 <div className="p-4">
 <div className="flex flex-wrap items-start justify-between gap-3">
 <div>
 <div className="flex items-center gap-2 text-sm font-semibold">
 <Cloud className="size-4" />
 {t("config.localStorage.cloudTitle")}
 </div>
 <div className="mt-1 text-xs text-muted-foreground">{t("config.localStorage.cloudDescription")}</div>
 </div>
 {authStatus === "authenticated" ? (
 <Button icon={<RefreshCw className="size-4" />} loading={cloudLoading} onClick={() => void refreshCloud()}>
 {t("config.localStorage.refresh")}
 </Button>
 ) : (
 <Button type="primary" size="small" icon={<LogIn className="size-3.5" />} onClick={startCloudLogin}>
 {t("topNav.cloudSync.login")}
 </Button>
 )}
 </div>
 {authStatus !== "authenticated" ? (
 <div className="mt-3 rounded-xl bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">{t("config.localStorage.cloudSignedOutHint")}</div>
 ) : cloudError ? (
 <Alert className="mt-4" type="error" showIcon title={t("config.localStorage.cloudReadFailed")} description={cloudError} />
 ) : !cloudUsage && cloudLoading ? (
 <div className="flex min-h-36 items-center justify-center"><Spin /></div>
 ) : cloudUsage ? (
 <>
 <div className="mt-4 grid gap-3 sm:grid-cols-3">
 <StorageMetric
 icon={<Cloud className="size-4" />}
 label={t("config.localStorage.cloudTotalUsage")}
 value={formatStorageBytes(cloudUsage.totalBytes)}
 hint={t("config.localStorage.cloudUsageBreakdown", { d1: formatStorageBytes(cloudUsage.inlineBytes), r2: formatStorageBytes(cloudUsage.mediaBytes) })}
 />
 <StorageMetric
 icon={<Database className="size-4" />}
 label={t("config.localStorage.cloudEntities")}
 value={t("config.localStorage.records", { count: cloudUsage.entityCount })}
 hint={
 cloudUsage.r2PayloadCount > 0
 ? t("config.localStorage.cloudR2Payloads", { count: cloudUsage.r2PayloadCount })
 : cloudUsage.deletedEntityCount > 0
 ? t("config.localStorage.cloudDeletedHint", { count: cloudUsage.deletedEntityCount })
 : `v${cloudUsage.latestRevision}`
 }
 />
 <StorageMetric
 icon={<FileImage className="size-4" />}
 label={t("config.localStorage.cloudMediaFiles")}
 value={t("config.localStorage.files", { count: cloudUsage.mediaCount })}
 hint={t("config.localStorage.cloudMaxFileSize", { max: formatStorageBytes(cloudUsage.maxMediaBytes) })}
 />
 </div>
 <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
 <span>{t("config.localStorage.cloudWorkspace", { id: cloudUsage.workspaceId, revision: cloudUsage.latestRevision })}</span>
 {userEmail ? <span>{t("config.localStorage.cloudAccount", { email: userEmail })}</span> : null}
 {cloudUsage.updatedAt ? <span>{t("config.localStorage.cloudUpdatedAt", { time: dayjs(cloudUsage.updatedAt).format("YYYY-MM-DD HH:mm:ss") })}</span> : null}
 {cloudUsage.lastUpdatedBy ? <span>{t("config.localStorage.cloudLastUpdatedBy", { email: cloudUsage.lastUpdatedBy })}</span> : null}
 </div>
 </>
 ) : null}
 </div>
 {authStatus === "authenticated" && cloudUsage ? (
 <div className="divide-y divide-border border-t border-border">
 {cloudUsage.entities.map((entity) => (
 <div key={entity.kind} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-4 px-4 py-2.5 text-sm">
 <div className="min-w-0">
 <div className="truncate font-medium">{t(`config.localStorage.cloudEntityLabels.${cloudEntityLabelKeys[entity.kind]}`)}</div>
 <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
 {entity.kind}
 {entity.r2PayloadCount > 0 ? ` · +${entity.r2PayloadCount} R2` : ""}
 {entity.deletedCount > 0 ? ` · ${t("config.localStorage.cloudTombstones", { count: entity.deletedCount })}` : ""}
 </div>
 </div>
 <div className="text-right text-xs text-muted-foreground tabular-nums">{t("config.localStorage.records", { count: entity.activeCount })}</div>
 <div className="w-20 text-right font-medium tabular-nums">{formatStorageBytes(entity.inlineBytes)}</div>
 </div>
 ))}
 {cloudUsage.media
 .filter((item) => item.count > 0 || item.category === "image")
 .map((item) => (
 <div key={item.category} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-4 px-4 py-2.5 text-sm">
 <div className="min-w-0">
 <div className="truncate font-medium">{t(`config.localStorage.cloudMediaLabels.${item.category}`)}</div>
 <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">R2 · {item.category}</div>
 </div>
 <div className="text-right text-xs text-muted-foreground tabular-nums">{t("config.localStorage.files", { count: item.count })}</div>
 <div className="w-20 text-right font-medium tabular-nums">{formatStorageBytes(item.bytes)}</div>
 </div>
 ))}
 </div>
 ) : null}
 </section>
 </div>
 );
}

function StorageMetric({ icon, label, value, hint }: { icon: ReactNode; label: string; value: string; hint: string }) {
 return (
 <div className="rounded-xl bg-muted/40 p-3">
 <div className="flex items-center gap-2 text-xs text-muted-foreground">{icon}{label}</div>
 <div className="mt-2 text-xl font-semibold tabular-nums">{value}</div>
 <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
 </div>
 );
}

function storeLabel(name: string, t: TFunction) {
 const key = storeLabelKeys[name];
 return key ? t(`config.localStorage.stores.${key}`) : name;
}

export function formatStorageBytes(bytes: number) {
 if (bytes < 1024) return `${bytes} B`;
 if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
 if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
 return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
