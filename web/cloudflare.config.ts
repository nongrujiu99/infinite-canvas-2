import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ isPreview }) => ({
    accountId: "ab021b4e0e9b346ee175521ee1808da8",
    worker: {
        name: "infinite-canvas",
        entrypoint: "./worker/index.ts",
        compatibilityDate: "2026-12-11",
        domains: isPreview ? undefined : ["nodeter.com", "www.nodeter.com"],
        observability: {
            enabled: true,
            traces: {
                enabled: true,
            },
        },
        assets: {
            notFoundHandling: "single-page-application",
            runWorkerFirst: ["/api/*", "/cloud/*", "/config.js"],
        },
        env: {
            ASSETS: bindings.assets(),
            DB: bindings.d1({
                name: "infinite-canvas-db",
                id: "fae69453-9045-48a2-ba9d-50a0cef65773",
            }),
            MEDIA_BUCKET: bindings.r2({
                name: "infinite-canvas-media",
            }),
            CF_ACCESS_TEAM_DOMAIN: bindings.text("https://nodeter-canvas.cloudflareaccess.com"),
            CF_ACCESS_AUD: bindings.text("dbc07bc55f2e0f7ac09f13c5cf759cf36ee8d34e8b885bf7543abf57226ac211"),
            ANALYTICS_GA4_ID: bindings.text(""),
            ANALYTICS_BAIDU_ID: bindings.text(""),
        },
    },
}));
