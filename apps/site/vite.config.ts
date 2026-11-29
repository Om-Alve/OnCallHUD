import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** The live demo runs the server's incident service and fakes in the page; these stand in for the
 * few Node modules they load (src/sim/shims). */
const shim = (name: string) =>
  fileURLToPath(new URL(`./src/sim/shims/${name}.ts`, import.meta.url));

/**
 * Only the server's fakes.ts: its "./state" would bring the server's state-file path, and a build
 * would copy that file from disk into the assets. Any other "./state" resolves as usual.
 */
const serverStateShim: Plugin = {
  name: "server-state-shim",
  enforce: "pre",
  resolveId(source, importer) {
    const fromFakes = importer?.replaceAll("\\", "/").endsWith("/apps/server/src/fakes.ts");
    return source === "./state" && fromFakes ? shim("server-state") : null;
  },
};

export default defineConfig({
  // Each dev server may keep its own optimizer cache, so several can run side by side.
  cacheDir: process.env.VITE_CACHE_DIR ?? "node_modules/.vite",
  plugins: [serverStateShim, react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^node:crypto$/, replacement: shim("node-crypto") },
      { find: /^node:fs$/, replacement: shim("node-fs") },
    ],
  },
  server: { host: "127.0.0.1", port: 5300 },
  build: { target: "es2022", rollupOptions: { input: "index.html" } },
});
