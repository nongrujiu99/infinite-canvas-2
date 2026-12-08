/**
 * 图片 MIME 类型兜底工具。
 *
 * 背景：浏览器里的 Blob 若 `type` 为空（例如从 IndexedDB / OPFS 取回、或经由
 * `new Blob([bytes])` 重建），`FileReader.readAsDataURL` 会把它写成
 * `data:application/octet-stream;base64,...`。Gemini / Vertex 明确拒绝这个 MIME
 * （"Unable to submit request because it has a mimeType parameter with value
 * application/octet-stream, which is not supported"），所以在发请求前必须按文件头纠正。
 */

/**
 * 规范化 base64 字符串：去掉空白与换行、把 URL-safe 字符（- / _）转为标准（+ / /），并补齐 `=` 填充。
 * 浏览器 `atob()` 对这三种情况都会直接抛 `The string to be decoded is not correctly encoded`。
 */
export function normalizeBase64(raw: string): string {
    const cleaned = raw.trim().replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    const pad = cleaned.length % 4;
    return pad === 0 ? cleaned : cleaned + "=".repeat(4 - pad);
}

/**
 * 把上游返回的 base64 / data URL / http URL 字段规范成可直接使用的图片地址。
 * 部分 Gemini / OpenAI 中转站会把完整 `data:image/...;base64,...` 或 `https://...`
 * 直接塞进 `inlineData.data` / `b64_json`，不能再盲目二次拼接 `data:...;base64,`。
 */
export function toImageDataUrl(raw: string, mimeType = "image/png"): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    const nested = trimmed.match(/^data:([^;,]*)(?:;[^,]*)*;base64,(.+)$/is);
    if (nested) {
        const clean = normalizeBase64(nested[2]);
        return `data:${normalizeImageMimeType(nested[1] || mimeType, clean)};base64,${clean}`;
    }
    if (/^data:/i.test(trimmed)) return trimmed;
    const clean = normalizeBase64(trimmed);
    return `data:${normalizeImageMimeType(mimeType, clean)};base64,${clean}`;
}

/** 将 data URL 或裸 base64 解码为字节数组，兼容空白换行、URL-safe 字符、缺省填充与误拼的双层 data: 前缀。 */
export function decodeBase64Bytes(raw: string) {
    let payload = raw.trim();
    for (let depth = 0; depth < 3; depth += 1) {
        const match = payload.match(/^data:[^;,]*?(?:;[^,]*)*;base64,(.+)$/is);
        if (!match) break;
        payload = match[1].trim();
    }
    const binary = atob(normalizeBase64(payload));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

/** 取 base64 前若干字节；解码失败时返回空数组，交给调用方走默认值。 */
function base64Head(base64: string, maxBytes = 32): Uint8Array {
    const cleaned = base64.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    const take = Math.min(cleaned.length, Math.ceil((maxBytes * 4) / 3)) & ~3;
    if (!take) return new Uint8Array();
    try {
        const binary = atob(cleaned.slice(0, take));
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return bytes;
    } catch {
        return new Uint8Array();
    }
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0) {
    if (bytes.length < offset + signature.length) return false;
    return signature.every((value, index) => bytes[offset + index] === value);
}

/** 按文件头嗅探图片真实格式；认不出来返回 null。 */
export function sniffImageMimeType(base64: string): string | null {
    const bytes = base64Head(base64);
    if (!bytes.length) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
    // JPEG: FF D8 FF
    if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
    // GIF: "GIF8"
    if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
    // WEBP: "RIFF"...."WEBP"
    if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
    // BMP: "BM"
    if (startsWith(bytes, [0x42, 0x4d])) return "image/bmp";
    // AVIF / HEIC: 第 4 字节起为 "ftyp"
    if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
        if (startsWith(bytes, [0x61, 0x76, 0x69, 0x66], 8)) return "image/avif";
        if (startsWith(bytes, [0x68, 0x65, 0x69, 0x63], 8) || startsWith(bytes, [0x6d, 0x69, 0x66, 0x31], 8)) return "image/heic";
    }
    // SVG：文本型，头几个字符通常以 "<svg" 或 "<?xml" 开头
    const text = new TextDecoder().decode(bytes).trimStart().toLowerCase();
    if (text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("svg"))) return "image/svg+xml";

    return null;
}

/**
 * PNG 是否真的带 alpha 通道（IHDR 的 colorType 4 / 6）。
 *
 * 用来核对透明底：请求里写了 `background: "transparent"`，但中转渠道有可能把结果
 * 重新编码成 RGB PNG——那时候 UI 再显示「透明底」就是错的。只看文件头，不解码像素。
 * 不是 PNG（JPEG / WebP…）或头部不完整时返回 null，表示「判断不了」，调用方不要据此下结论。
 */
function alphaFromPngHead(bytes: Uint8Array): boolean | null {
    if (bytes.length < 26) return null;
    // PNG 头：8 字节签名 + 4 字节长度 + "IHDR"，随后宽 4 / 高 4 / 位深 1 / 颜色类型 1（第 25 字节）
    if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
    const colorType = bytes[25];
    return colorType === 4 || colorType === 6;
}

/**
 * 同上，输入是任意图片地址（blob: / data: / http:）。
 *
 * 结果图的 `dataUrl` 在中转站走 URL 分支时是 http 地址，拿不到本地字节；
 * 落库后的 blob URL 才是本地可读的，所以调用方应传 `uploadImage()` 返回的 url。
 */
export async function imageHasAlphaChannel(url: string): Promise<boolean | null> {
    try {
        const blob = await (await fetch(url)).blob();
        return alphaFromPngHead(new Uint8Array(await blob.slice(0, 40).arrayBuffer()));
    } catch {
        return null;
    }
}

/**
 * 把可能不合法的 MIME 纠正为 Gemini 接受的图片类型：
 * 已是 image/* 的原样返回（并把历史遗留的 image/jpg 规范成 image/jpeg），
 * 其余（application/octet-stream、空值、text/plain…）按文件头嗅探，认不出则按 PNG 处理。
 */
export function normalizeImageMimeType(mimeType: string | undefined, base64: string): string {
    const mime = (mimeType || "").trim().toLowerCase();
    if (mime.startsWith("image/")) return mime === "image/jpg" ? "image/jpeg" : mime;
    return sniffImageMimeType(base64) || "image/png";
}

/**
 * 纠正整个 data URL 的 MIME 前缀，用于在把图片交给各家（OpenAI / Gemini）之前统一清洗。
 * 非 data URL 原样返回。
 */
export function normalizeDataUrlMime(url: string): string {
    const match = url.match(/^data:([^;,]*)(?:;[^,]*)*;base64,(.+)$/is);
    if (!match) return url;
    const base64 = normalizeBase64(match[2]);
    const mime = normalizeImageMimeType(match[1], base64);
    return `data:${mime};base64,${base64}`;
}
