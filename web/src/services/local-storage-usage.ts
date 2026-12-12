export type IndexedDbStoreUsage = { name: string; records: number; bytes: number };
export type IndexedDbDatabaseUsage = { name: string; version: number; bytes: number; stores: IndexedDbStoreUsage[] };
export type LocalStorageUsage = { usage: number; quota: number; contentBytes: number; databases: IndexedDbDatabaseUsage[] };

export async function readLocalStorageUsage(): Promise<LocalStorageUsage> {
    const [estimate, database] = await Promise.all([
        typeof navigator !== "undefined" && navigator.storage?.estimate
            ? navigator.storage.estimate().catch(() => ({ usage: 0, quota: 0 }))
            : Promise.resolve({ usage: 0, quota: 0 }),
        readDatabaseUsage("infinite-canvas"),
    ]);
    return { usage: Number(estimate.usage || 0), quota: Number(estimate.quota || 0), contentBytes: database.bytes, databases: [database] };
}

export function clearLocalStorageStore(databaseName: string, storeName: string) {
    return clearDatabaseStores(databaseName, [storeName]);
}

export function clearAllLocalStorage(databaseName = "infinite-canvas") {
    return clearDatabaseStores(databaseName);
}

/**
 * 通过读写事务逐个 clear 对象仓库，避免 deleteDatabase 在已有连接（localforage 实例）
 * 未关闭时触发 onblocked 卡死。
 */
function clearDatabaseStores(databaseName: string, targetStores?: string[]) {
    return new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const existing = Array.from(database.objectStoreNames);
            const names = targetStores ? targetStores.filter((name) => existing.includes(name)) : existing;
            if (!names.length) {
                database.close();
                resolve();
                return;
            }
            const transaction = database.transaction(names, "readwrite");
            transaction.onerror = () => {
                database.close();
                reject(transaction.error);
            };
            transaction.onabort = () => {
                database.close();
                reject(transaction.error || new Error("clear aborted"));
            };
            transaction.oncomplete = () => {
                database.close();
                resolve();
            };
            names.forEach((name) => transaction.objectStore(name).clear());
        };
    });
}

function readDatabaseUsage(name: string) {
    return new Promise<IndexedDbDatabaseUsage>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const names = Array.from(database.objectStoreNames);
            if (!names.length) {
                database.close();
                resolve({ name, version: database.version, bytes: 0, stores: [] });
                return;
            }
            const transaction = database.transaction(names, "readonly");
            Promise.all(names.map((storeName) => readStoreUsage(transaction.objectStore(storeName))))
                .then((stores) => resolve({ name, version: database.version, bytes: stores.reduce((total, store) => total + store.bytes, 0), stores: stores.sort((a, b) => b.bytes - a.bytes) }))
                .catch(reject)
                .finally(() => database.close());
        };
    });
}

function readStoreUsage(store: IDBObjectStore) {
    return new Promise<IndexedDbStoreUsage>((resolve, reject) => {
        let records = 0;
        let bytes = 0;
        const request = store.openCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                resolve({ name: store.name, records, bytes });
                return;
            }
            records += 1;
            bytes += valueBytes(cursor.value);
            cursor.continue();
        };
    });
}

export function estimateStoredValueBytes(value: unknown): number {
    if (value == null) return 0;
    if (value instanceof Blob) return value.size;
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof value === "string") return new TextEncoder().encode(value).byteLength;
    if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + estimateStoredValueBytes(item), 2);
    if (typeof value === "object") {
        let total = 2;
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            total += new TextEncoder().encode(key).byteLength + 3 + estimateStoredValueBytes(item);
        }
        return total;
    }
    return new TextEncoder().encode(String(value)).byteLength;
}

function valueBytes(value: unknown) {
    return estimateStoredValueBytes(value);
}
