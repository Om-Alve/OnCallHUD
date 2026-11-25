#!/usr/bin/env node
// Reproduces the empty-cart checkout crash against a real server process.
// Exits 0 only when POST /checkout answers 500 and the server logs the TypeError
// with a stack frame in src/checkout.ts.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("..", import.meta.url));
const expectedError = "TypeError: Cannot read properties of undefined (reading 'price')";

const env = { ...process.env, PORT: "0" };
delete env.SENTRY_DSN;
const server = spawn(process.execPath, ["src/server.ts"], { cwd: appDir, env });

let stdout = "";
let stderr = "";
server.stdout.setEncoding("utf8").on("data", (chunk) => {
  stdout += chunk;
});
server.stderr.setEncoding("utf8").on("data", (chunk) => {
  stderr += chunk;
});

function fail(message) {
  console.error(`FAIL: ${message}`);
  if (stderr) console.error(`server stderr:\n${stderr}`);
  server.kill();
  process.exit(1);
}

const timeout = setTimeout(() => fail("timed out"), 10_000);

const port = await new Promise((resolve, reject) => {
  server.stdout.on("data", () => {
    const match = stdout.match(/listening on port (\d+)/);
    if (match) resolve(Number(match[1]));
  });
  server.once("exit", (code) => reject(new Error(`server exited with code ${code}`)));
}).catch((error) => fail(error.message));

const baseUrl = `http://127.0.0.1:${port}`;
const cart = await (await fetch(`${baseUrl}/carts`, { method: "POST" })).json();
console.log(`created empty cart ${cart.id}`);

const response = await fetch(`${baseUrl}/checkout`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ cartId: cart.id }),
});
console.log(`POST /checkout -> ${response.status} ${await response.text()}`);

const deadline = Date.now() + 2_000;
while (!stderr.includes("src/checkout.ts") && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

if (response.status !== 500) fail(`expected status 500, got ${response.status}`);
if (!stderr.includes(expectedError)) fail(`server did not log "${expectedError}"`);

const errorAt = stderr.indexOf(expectedError);
const frame = stderr.slice(errorAt).match(/((?:file:\/\/)?[^\s()]*src\/checkout\.ts):(\d+):(\d+)/);
if (!frame) fail("no stack frame in src/checkout.ts after the TypeError");

clearTimeout(timeout);
server.kill();
await once(server, "exit");
console.log(expectedError);
const file = frame[1].startsWith("file://") ? fileURLToPath(frame[1]) : frame[1];
console.log(`crash frame: ${relative(appDir, file)}:${frame[2]} (${file})`);
