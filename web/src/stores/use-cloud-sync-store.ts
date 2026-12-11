import { create } from "zustand";

import { useUserStore } from "@/stores/use-user-store";

export type CloudAuthStatus = "checking" | "anonymous" | "authenticated";
export type CloudSyncStatus = "idle" | "syncing" | "synced" | "error";

export type OversizedMediaNotice = {
    storageKey: string;
    bytes: number;
};

type CloudSyncStore = {
    authStatus: CloudAuthStatus;
    userEmail: string;
    syncStatus: CloudSyncStatus;
    pendingCount: number;
    lastSyncedAt: string;
    lastError: string;
    oversizedFiles: OversizedMediaNotice[];
    setAuth: (status: CloudAuthStatus, email?: string) => void;
    setSyncPatch: (
        patch: Partial<
            Pick<CloudSyncStore, "syncStatus" | "pendingCount" | "lastSyncedAt" | "lastError" | "oversizedFiles">
        >,
    ) => void;
    recordOversizedFile: (item: OversizedMediaNotice) => void;
    dismissOversizedFiles: () => void;
};

export const useCloudSyncStore = create<CloudSyncStore>()((set) => ({
    authStatus: "checking",
    userEmail: "",
    syncStatus: "idle",
    pendingCount: 0,
    lastSyncedAt: "",
    lastError: "",
    oversizedFiles: [],
    setAuth: (authStatus, email = "") => {
        if (authStatus === "authenticated" && email) {
            const username = email.split("@")[0] || email;
            useUserStore.setState({
                user: {
                    id: email,
                    username,
                    displayName: username,
                    avatarUrl: "",
                },
            });
        } else if (authStatus === "anonymous") {
            useUserStore.getState().clearSession();
        }
        set({ authStatus, userEmail: email });
    },
    setSyncPatch: (patch) => set((state) => ({ ...state, ...patch })),
    recordOversizedFile: (item) =>
        set((state) =>
            state.oversizedFiles.some((entry) => entry.storageKey === item.storageKey)
                ? state
                : { oversizedFiles: [...state.oversizedFiles, item] },
        ),
    dismissOversizedFiles: () => set({ oversizedFiles: [] }),
}));
