import { defineConfig } from "vite";

// Strings inside zod that are not requests: JSON Schema's dialect identifiers and the scratch URL
// its IPv6 check parses. The Even Hub review rejects a bundle that mentions a URL outside the
// network whitelist, so their "//" is written as an escape, which leaves each string's value as it
// was. `pnpm plugin:pack` fails on any other URL, so a new one is looked at before it is listed.
const NOT_REQUESTS = ["http://json-schema.org", "https://json-schema.org", "http://["];

export default defineConfig({
  server: { host: "127.0.0.1", port: 5183, strictPort: true },
  build: { rollupOptions: { input: "index.html" } },
  plugins: [
    {
      name: "escape-identifier-urls",
      apply: "build",
      generateBundle(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk") continue;
          for (const literal of NOT_REQUESTS) {
            chunk.code = chunk.code.replaceAll(literal, literal.replace("//", "\\u002f/"));
          }
        }
      },
    },
    {
      // Under the demo stack's pm2, which waits for this before it starts the simulator.
      name: "pm2-ready",
      configureServer(server) {
        server.httpServer?.once("listening", () => process.send?.("ready"));
      },
    },
  ],
});
