// The demo stack for pm2: its five members in start order. scripts/demo-stack.ts drives it for
// demo:up, demo:down, demo:restart-server and demo:control. By hand, from this directory:
//   PM2_HOME=../../.data/pm2 pnpm exec pm2 ls
//
// pm2 starts a member, then waits for its `ready` message before it calls it online
// (`wait_ready`), so each member but the simulator sends one when it can be used.
const { join } = require("node:path");

const root = join(__dirname, "../..");
const pluginDir = join(root, "apps/plugin");
// The stack has a pm2 daemon of its own, so stopping the stack is stopping that daemon.
const home = process.env.DEMO_PM2_HOME ?? join(root, ".data/pm2");
const logs = join(home, "../demo-logs");
const ports = {
  server: Number(process.env.PORT ?? "8787"),
  app: Number(process.env.DEMO_APP_PORT ?? "8781"),
  plugin: Number(process.env.DEMO_PLUGIN_PORT ?? "5193"),
};

const member = (name, options) => ({
  name,
  cwd: __dirname,
  interpreter: "node",
  node_args: ["--import", "tsx"],
  // demo:up stops the stack when a member exits; the panel shows it as stopped.
  autorestart: false,
  wait_ready: true,
  listen_timeout: 60_000,
  kill_timeout: 5_000,
  pmx: false,
  out_file: join(logs, `${name}.log`),
  error_file: join(logs, `${name}.log`),
  ...options,
});

module.exports = {
  home,
  logs,
  ports,
  apps: [
    member("app", { script: "scripts/demo-app.ts", env: { DEMO_APP_PORT: String(ports.app) } }),
    member("server", {
      script: "src/main.ts",
      env: { PORT: String(ports.server), DEMO_APP_URL: `http://localhost:${ports.app}` },
    }),
    member("tunnel", {
      script: "scripts/demo-tunnel.ts",
      listen_timeout: 90_000,
      env: { PORT: String(ports.server) },
    }),
    // The plugin and the simulator get none of .env: filter_env keeps only PATH, HOME and the like.
    member("plugin", {
      cwd: pluginDir,
      script: "node_modules/vite/bin/vite.js",
      node_args: [],
      args: ["--port", String(ports.plugin), "--strictPort"],
      listen_timeout: 15_000,
      filter_env: true,
      env: { VITE_SERVER_URL: `http://127.0.0.1:${ports.server}` },
    }),
    member("simulator", {
      cwd: pluginDir,
      script: "node_modules/.bin/evenhub-simulator",
      interpreter: "none",
      args: [`http://127.0.0.1:${ports.plugin}/`],
      wait_ready: false,
      filter_env: true,
    }),
  ],
};
