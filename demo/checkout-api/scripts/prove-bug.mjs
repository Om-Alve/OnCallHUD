#!/usr/bin/env node
// Reproduces a crash of 2.14.3 against a real server process.
// Usage: scripts/prove-bug.mjs [checkout | cart-quantity | currency]   (default checkout)
//   checkout       POST /checkout of an empty cart, a TypeError in src/checkout.ts
//   cart-quantity  PATCH of a SKU the cart does not hold, a TypeError in src/carts.ts
//   currency       POST /checkout of a cart created with the currency "eur", a TypeError in
//                  src/checkout.ts whose cause is in src/carts.ts
// Exits 0 only when the request answers 500 and the server logs the TypeError with a stack frame
// in that file.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("..", import.meta.url));
const crashes = {
  checkout: {
    error: "TypeError: Cannot read properties of undefined (reading 'price')",
    file: "src/checkout.ts",
    request: (cartId) => ["POST", "/checkout", { cartId }],
  },
  "cart-quantity": {
    error: "TypeError: Cannot set properties of undefined (setting 'quantity')",
    file: "src/carts.ts",
    request: (cartId) => ["PATCH", `/carts/${cartId}/items/MUG-01`, { quantity: 2 }],
  },
  currency: {
    error: "TypeError: Cannot read properties of undefined (reading 'basisPoints')",
    file: "src/checkout.ts",
    cart: { currency: "eur" },
    item: { sku: "TEA-12", name: "Sencha tin", price: 2200 },
    request: (cartId) => ["POST", "/checkout", { cartId }],
  },
};
const name = process.argv[2] ?? "checkout";
const crash = crashes[name];
if (!crash) {
  console.error(`unknown crash ${name}; one of ${Object.keys(crashes).join(", ")}`);
  process.exit(1);
}
const expectedError = crash.error;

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
const send = (method, path, body) =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const cart = await (await send("POST", "/carts", crash.cart)).json();
console.log(`created cart ${cart.id}${crash.cart ? ` with ${JSON.stringify(crash.cart)}` : ""}`);
if (crash.item) {
  const added = await send("POST", `/carts/${cart.id}/items`, crash.item);
  console.log(`added ${crash.item.sku} -> ${added.status}`);
}

const [method, path, body] = crash.request(cart.id);
const response = await send(method, path, body);
console.log(`${method} ${path} -> ${response.status} ${await response.text()}`);

const deadline = Date.now() + 2_000;
while (!stderr.includes(crash.file) && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

if (response.status !== 500) fail(`expected status 500, got ${response.status}`);
if (!stderr.includes(expectedError)) fail(`server did not log "${expectedError}"`);

const errorAt = stderr.indexOf(expectedError);
const framePattern = new RegExp(
  `((?:file://)?[^\\s()]*${crash.file.replace(".", "\\.")}):(\\d+):(\\d+)`,
);
const frame = stderr.slice(errorAt).match(framePattern);
if (!frame) fail(`no stack frame in ${crash.file} after the TypeError`);

clearTimeout(timeout);
server.kill();
await once(server, "exit");
console.log(expectedError);
const file = frame[1].startsWith("file://") ? fileURLToPath(frame[1]) : frame[1];
console.log(`crash frame: ${relative(appDir, file)}:${frame[2]} (${file})`);
