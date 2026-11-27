import { defineConfig } from "vite";

export default defineConfig({
  server: { host: "127.0.0.1", port: 5183, strictPort: true },
  build: { rollupOptions: { input: "index.html" } },
  plugins: [
    {
      // Under the demo stack's pm2, which waits for this before it starts the simulator.
      name: "pm2-ready",
      configureServer(server) {
        server.httpServer?.once("listening", () => process.send?.("ready"));
      },
    },
  ],
});
