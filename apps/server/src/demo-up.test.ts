import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const serverDir = fileURLToPath(new URL("../", import.meta.url));
const demoModules = fileURLToPath(
  new URL("../../../demo/checkout-api/node_modules", import.meta.url),
);

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(true));
    probe.listen(port, () => probe.close(() => resolve(false)));
  });
}

describe("demo:up --no-tunnel", () => {
  it("starts the demo app and the fake server, reports healthy and stops both on SIGINT", async (context) => {
    // Installing the demo app needs the network, which pnpm check must not.
    if (!existsSync(demoModules)) {
      console.warn("SKIPPED demo:up: run `npm ci` in demo/checkout-api to enable this test");
      context.skip();
    }
    const [serverPort, demoPort] = [await freePort(), await freePort()];
    const dir = mkdtempSync(join(tmpdir(), "oncall-demo-up-"));
    const child = spawn(
      `${serverDir}node_modules/.bin/tsx`,
      ["scripts/demo-up.ts", "--no-tunnel"],
      {
        cwd: serverDir,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SENTRY_WEBHOOK_SECRET: "demo-up-test",
          PORT: String(serverPort),
          DEMO_APP_PORT: String(demoPort),
          STATE_FILE: join(dir, "state.json"),
          DEMO_UP_PID_FILE: join(dir, "demo-up.json"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    const exited = new Promise<number | null>((resolve) =>
      child.on("exit", (code) => resolve(code)),
    );
    try {
      await new Promise<void>((resolve, reject) => {
        const onData = (chunk: Buffer) => {
          output += chunk.toString();
          if (output.includes("[up] healthy.")) resolve();
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
        void exited.then(() => reject(new Error(`demo:up exited early:\n${output}`)));
      });
      expect(output).toContain(
        "Adapters:  fixer=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake transcriber=fake",
      );
      expect(output).toContain(
        `Crash:     curl -X POST http://localhost:${serverPort}/api/demo/trigger-crash`,
      );
      expect([await listening(serverPort), await listening(demoPort)]).toEqual([true, true]);
      expect(existsSync(join(dir, "demo-up.json"))).toBe(true);

      child.kill("SIGINT");
      expect(await exited).toBe(0);
      expect(output).toContain("[up] stopped.");
      expect([await listening(serverPort), await listening(demoPort)]).toEqual([false, false]);
      expect(existsSync(join(dir, "demo-up.json"))).toBe(false);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
