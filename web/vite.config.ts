import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";

import { parseChangelog } from "./src/lib/release";

const webDir = dirname(fileURLToPath(import.meta.url));
const localVersion = readFileSync(resolve(webDir, "../VERSION"), "utf8").trim() || "dev";
const localChangelog = readFileSync(resolve(webDir, "../CHANGELOG.md"), "utf8");

export default defineConfig(async () => {
    const plugins: PluginOption[] = [react()];
    const enableCloudflare = !process.env.VITE_STATIC_ONLY && !process.env.VITE_BASE && !("bun" in process.versions);
    if (enableCloudflare) {
        const { cloudflare } = await import("@cloudflare/vite-plugin");
        plugins.push(cloudflare());
    }

    return {
        base: process.env.VITE_BASE || "/",
        plugins,
        resolve: {
            alias: {
                "@": resolve(webDir, "src"),
            },
        },
        define: {
            __APP_VERSION__: JSON.stringify(localVersion),
            __APP_RELEASES__: JSON.stringify(parseChangelog(localChangelog)),
        },
    };
});
