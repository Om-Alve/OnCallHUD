import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { PAIR_START_PATH } from "@oncall-hud/protocol";
import { parseConfig } from "../src/config";
import { outsideWhitelist } from "./bundle-urls";

// Builds the plugin and packs it into an .ehpk. Without VITE_SERVER_URL it is the published build:
// the wearer enters the server's address on the phone, and the network whitelist is app.json's,
// every Tailscale HTTPS name. With VITE_SERVER_URL it is a build for that one server, whose origin
// is then the whole whitelist. Either way the glasses pair on first launch and keep their own
// token. Nothing here logs in or uploads.

const PLUGIN_DIR = resolve(import.meta.dirname, "..");
const DIST = join(PLUGIN_DIR, "dist");
const OUT_DIR = join(PLUGIN_DIR, "pkg");
// The SDK version the plugin is built against, so the CLI derives min_app_version from it.
const SDK_VERSION = "0.0.16";

interface NetworkPermission {
  name: "network";
  desc: string;
  whitelist: string[];
}
interface Manifest {
  version: string;
  permissions: ({ name: string } | NetworkPermission)[];
  [key: string]: unknown;
}

function fail(message: string): never {
  console.error(`pack: ${message}`);
  process.exit(1);
}

function run(command: string, args: string[], env: Record<string, string> = {}): void {
  const result = spawnSync(command, args, {
    cwd: PLUGIN_DIR,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} exited ${result.status}`);
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const serverUrl = process.env.VITE_SERVER_URL ?? "";
const config = serverUrl === "" ? null : parseConfig(serverUrl);

run(join(PLUGIN_DIR, "node_modules/.bin/vite"), ["build"], { VITE_SERVER_URL: serverUrl });

const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, "app.json"), "utf8")) as Manifest;
const network = manifest.permissions.find((p): p is NetworkPermission => p.name === "network");
if (network === undefined) fail("app.json has no network permission");
// Requests use the http(s) origin; the socket uses the matching ws(s) one.
if (config !== null) network.whitelist = [config.httpBase, new URL(config.socketUrl).origin];

const shipped = files(DIST)
  .filter((f) => /\.(js|css|html|json)$/.test(f))
  .map((f) => ({ path: relative(DIST, f), text: readFileSync(f, "utf8") }));
const bundle = shipped
  .filter((f) => f.path.endsWith(".js"))
  .map((f) => f.text)
  .join("\n");
for (const devOnly of ["[page] ", "[effect] "]) {
  if (bundle.includes(devOnly)) fail(`the build still logs "${devOnly.trim()}" lines`);
}
if (config !== null && !bundle.includes(config.httpBase)) {
  fail(`the build does not contain the server origin ${config.httpBase}`);
}
if (!bundle.includes(PAIR_START_PATH)) fail("the build cannot pair: it has no pairing request");
const strays = shipped.flatMap((f) =>
  outsideWhitelist(f.text, network.whitelist).map((url) => `${url} (${f.path})`),
);
if (strays.length > 0) {
  fail(
    `the build mentions URLs outside the network whitelist, which the Even Hub review rejects:\n  ${strays.join("\n  ")}`,
  );
}

mkdirSync(OUT_DIR, { recursive: true });
const manifestPath = join(OUT_DIR, "app.json");
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

const output = join(OUT_DIR, `oncall-hud-${manifest.version}.ehpk`);
run(join(PLUGIN_DIR, "node_modules/.bin/evenhub"), [
  "pack",
  manifestPath,
  DIST,
  "-o",
  output,
  "--sdk-ver",
  SDK_VERSION,
]);
const reaches = config === null ? `any server at ${network.whitelist[0]}` : config.httpBase;
console.log(
  `pack: ${relative(process.cwd(), output)} for ${reaches} (${statSync(output).size} bytes)`,
);
