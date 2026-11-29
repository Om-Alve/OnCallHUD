import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";

let server: Server;
let baseUrl = "";

before(async () => {
  server = createApp().listen(0);
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

async function request(method: string, path: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function createCart(): Promise<string> {
  const { body } = await request("POST", "/carts");
  return body.id;
}

describe("http", () => {
  it("reports health and version", async () => {
    assert.deepEqual(await request("GET", "/healthz"), {
      status: 200,
      body: { status: "ok", version: "2.14.3" },
    });
  });

  it("creates a cart, adds items and checks out", async () => {
    const created = await request("POST", "/carts");
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.items, []);
    const id = created.body.id;

    const mug = { sku: "MUG-01", name: "Stoneware mug", price: 1800, quantity: 2 };
    assert.equal((await request("POST", `/carts/${id}/items`, mug)).status, 201);
    await request("POST", `/carts/${id}/items`, { ...mug, quantity: 1 });
    await request("POST", `/carts/${id}/items`, { sku: "TEA-12", name: "Sencha tin", price: 2200 });

    const cart = await request("GET", `/carts/${id}`);
    assert.deepEqual(cart.body.items, [
      { sku: "MUG-01", name: "Stoneware mug", price: 1800, quantity: 3 },
      { sku: "TEA-12", name: "Sencha tin", price: 2200, quantity: 1 },
    ]);

    assert.deepEqual(await request("POST", "/checkout", { cartId: id, discountCode: "save10" }), {
      status: 200,
      body: {
        cartId: id,
        currency: "USD",
        itemCount: 4,
        subtotal: 7600,
        promotion: 0,
        discount: 760,
        shipping: 699,
        tax: 564,
        total: 8103,
      },
    });
  });

  it("changes a line's quantity and removes the line at 0", async () => {
    const id = await createCart();
    await request("POST", `/carts/${id}/items`, {
      sku: "MUG-01",
      name: "Stoneware mug",
      price: 1800,
    });
    await request("POST", `/carts/${id}/items`, { sku: "TEA-12", name: "Sencha tin", price: 2200 });

    const changed = await request("PATCH", `/carts/${id}/items/MUG-01`, { quantity: 4 });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.body.items, [
      { sku: "MUG-01", name: "Stoneware mug", price: 1800, quantity: 4 },
      { sku: "TEA-12", name: "Sencha tin", price: 2200, quantity: 1 },
    ]);

    const removed = await request("PATCH", `/carts/${id}/items/TEA-12`, { quantity: 0 });
    assert.deepEqual(removed.body.items, [
      { sku: "MUG-01", name: "Stoneware mug", price: 1800, quantity: 4 },
    ]);
    assert.deepEqual(await request("PATCH", `/carts/${id}/items/MUG-01`, { quantity: -1 }), {
      status: 400,
      body: { error: "quantity must be a non-negative integer" },
    });
  });

  it("rejects malformed line items with 400", async () => {
    const id = await createCart();
    assert.deepEqual(await request("POST", `/carts/${id}/items`, { sku: "MUG-01", price: 1800 }), {
      status: 400,
      body: { error: "name must be a non-empty string" },
    });
    assert.deepEqual(
      await request("POST", `/carts/${id}/items`, { sku: "MUG-01", name: "Mug", price: 18.5 }),
      { status: 400, body: { error: "price must be a positive integer in cents" } },
    );
  });

  it("rejects a body that is not valid JSON with 400", async () => {
    assert.deepEqual(await request("POST", "/checkout", "{cartId:"), {
      status: 400,
      body: { error: "malformed request body" },
    });
  });

  it("rejects a checkout without a cartId with 400", async () => {
    assert.deepEqual(await request("POST", "/checkout", { discountCode: "SAVE10" }), {
      status: 400,
      body: { error: "cartId must be a non-empty string" },
    });
  });

  it("answers 404 for an unknown cart", async () => {
    const notFound = { status: 404, body: { error: "cart not found" } };
    assert.deepEqual(await request("GET", "/carts/nope"), notFound);
    assert.deepEqual(
      await request("POST", "/carts/nope/items", { sku: "A", name: "A", price: 100 }),
      notFound,
    );
    assert.deepEqual(await request("POST", "/checkout", { cartId: "nope" }), notFound);
  });

  it("rejects an unknown discount code with 400", async () => {
    const id = await createCart();
    await request("POST", `/carts/${id}/items`, { sku: "TEA-12", name: "Sencha tin", price: 2200 });
    assert.deepEqual(await request("POST", "/checkout", { cartId: id, discountCode: "HALFOFF" }), {
      status: 400,
      body: { error: "unknown discount code HALFOFF" },
    });
  });

  it("charges VAT on a cart created in EUR", async () => {
    const created = await request("POST", "/carts", { currency: "EUR" });
    assert.equal(created.status, 201);
    assert.equal(created.body.currency, "EUR");
    const id = created.body.id;
    await request("POST", `/carts/${id}/items`, { sku: "TEA-12", name: "Sencha tin", price: 2200 });

    const summary = await request("POST", "/checkout", { cartId: id });
    assert.equal(summary.body.currency, "EUR");
    assert.equal(summary.body.tax, 462);
    assert.deepEqual(await request("POST", "/carts", { currency: "JPY" }), {
      status: 400,
      body: { error: "currency must be USD, EUR or GBP" },
    });
  });
});
