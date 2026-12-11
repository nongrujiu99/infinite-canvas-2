import { nanoid } from "nanoid";

function bytesToHex(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let hex = "";
    for (let i = 0; i < bytes.length; i += 1) {
        hex += bytes[i]!.toString(16).padStart(2, "0");
    }
    return hex;
}

export async function sha256Hex(input: ArrayBuffer | Uint8Array | string): Promise<string> {
    const data =
        typeof input === "string"
            ? new TextEncoder().encode(input)
            : input instanceof Uint8Array
              ? input
              : new Uint8Array(input);
    if (!globalThis.crypto?.subtle) {
        // 仅在无 Web Crypto 的极简测试环境下退回确定性摘要
        let hash = 2166136261;
        for (let i = 0; i < data.byteLength; i += 1) {
            hash ^= data[i]!;
            hash = Math.imul(hash, 16777619);
        }
        return `fnv1a-${(hash >>> 0).toString(16)}`;
    }
    const view = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
        ? (data.buffer as ArrayBuffer)
        : data.slice().buffer;
    const digest = await globalThis.crypto.subtle.digest("SHA-256", view);
    return bytesToHex(digest);
}

export async function blobStorageKey(prefix: string, blob: Blob): Promise<string> {
    if (!globalThis.crypto?.subtle) return `${prefix}:${nanoid()}`;
    const hex = await sha256Hex(await blob.arrayBuffer());
    return `${prefix}:sha256-${hex}`;
}
