import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { HUD_TOKEN_PATTERN } from "@oncall-hud/protocol";
import { parseConfig } from "../src/config";

// Builds the plugin for one server and packs it into an .ehpk whose network whitelist is exactly
// that server's origin. Nothing here logs in or uploads.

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

const serverUrl = process.env.VITE_SERVER_URL;
if (serverUrl === undefined || serverUrl === "") {
  fail("set VITE_SERVER_URL to the server the glasses will reach, e.g. https://hud.example.com");
}
const hudToken = process.env.VITE_HUD_TOKEN;
if (hudToken === undefined || !HUD_TOKEN_PATTERN.test(hudToken)) {
  fail(
    "set VITE_HUD_TOKEN to the server's HUD_TOKEN (32 or more letters, digits, - or _); the server refuses the plugin without it",
  );
}
const { httpBase } = parseConfig(serverUrl, hudToken);

run(join(PLUGIN_DIR, "node_modules/.bin/vite"), ["build"], {
  VITE_SERVER_URL: serverUrl,
  VITE_HUD_TOKEN: hudToken,
});

const built = files(DIST).map((f) => relative(DIST, f));
if (built.some((f) => f.includes("probe"))) fail(`the build contains the probe page: ${built}`);
const bundle = built
  .filter((f) => f.endsWith(".js"))
  .map((f) => readFileSync(join(DIST, f), "utf8"))
  .join("\n");
for (const devOnly of ["[page] ", "[effect] "]) {
  if (bundle.includes(devOnly)) fail(`the build still logs "${devOnly.trim()}" lines`);
}
if (!bundle.includes(httpBase)) fail(`the build does not contain the server origin ${httpBase}`);

const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, "app.json"), "utf8")) as Manifest;
const network = manifest.permissions.find((p): p is NetworkPermission => p.name === "network");
if (network === undefined) fail("app.json has no network permission");
network.whitelist = [httpBase];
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
console.log(
  `pack: ${relative(process.cwd(), output)} for ${httpBase} (${statSync(output).size} bytes)`,
);
