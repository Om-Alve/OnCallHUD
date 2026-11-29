import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type Cart,
  discountAmount,
  findDiscount,
  priceCart,
  shipping,
  subtotal,
  tax,
} from "../src/checkout.ts";

const mugAndTea: Cart = {
  id: "cart-1",
  currency: "USD",
  items: [
    { sku: "MUG-01", name: "Stoneware mug", price: 1800, quantity: 3 },
    { sku: "TEA-12", name: "Sencha tin", price: 2200, quantity: 1 },
  ],
};

describe("pricing", () => {
  it("sums price times quantity", () => {
    assert.equal(
      subtotal([
        { sku: "A", name: "A", price: 1299, quantity: 2 },
        { sku: "B", name: "B", price: 450, quantity: 3 },
      ]),
      3948,
    );
  });

  it("finds discount codes regardless of case and whitespace", () => {
    assert.deepEqual(findDiscount(" save10 "), { code: "SAVE10", kind: "percent", percent: 10 });
    assert.equal(findDiscount("SAVE100"), undefined);
  });

  it("rounds percent discounts and caps fixed discounts at the amount", () => {
    const save10 = findDiscount("SAVE10");
    const flat5 = findDiscount("FLAT5");
    assert.equal(discountAmount(3948, save10), 395);
    assert.equal(discountAmount(3948, flat5), 500);
    assert.equal(discountAmount(300, flat5), 300);
    assert.equal(discountAmount(3948, undefined), 0);
  });

  it("charges flat shipping below $75 and ships free from $75 or with FREESHIP", () => {
    assert.equal(shipping(7499, undefined), 699);
    assert.equal(shipping(7500, undefined), 0);
    assert.equal(shipping(1000, findDiscount("FREESHIP")), 0);
  });

  it("rounds tax half up to the cent", () => {
    assert.equal(tax(1000, "USD"), 83);
    assert.equal(tax(970, "USD"), 80);
    assert.equal(tax(990, "USD"), 82);
    assert.equal(tax(0, "USD"), 0);
    assert.equal(tax(1000, "EUR"), 210);
    assert.equal(tax(1000, "GBP"), 200);
  });

  it("prices a cart with a percent discount", () => {
    assert.deepEqual(priceCart(mugAndTea, findDiscount("SAVE10")), {
      cartId: "cart-1",
      currency: "USD",
      itemCount: 4,
      subtotal: 7600,
      promotion: 0,
      discount: 760,
      shipping: 699,
      tax: 564,
      total: 8103,
    });
  });

  it("charges shipping when a discount drops the order below the threshold", () => {
    const withoutCode = priceCart(mugAndTea);
    const withCode = priceCart(mugAndTea, findDiscount("FLAT5"));
    assert.equal(withoutCode.shipping, 0);
    assert.equal(withoutCode.total, 8227);
    assert.equal(withCode.shipping, 699);
    assert.equal(withCode.total, 8385);
  });

  it("takes 10% off the first item when it costs $50 or more", () => {
    const cart: Cart = {
      id: "cart-2",
      currency: "USD",
      items: [
        { sku: "JKT-04", name: "Rain jacket", price: 8999, quantity: 1 },
        { sku: "SOCK-2", name: "Wool socks", price: 1200, quantity: 2 },
      ],
    };
    assert.deepEqual(priceCart(cart), {
      cartId: "cart-2",
      currency: "USD",
      itemCount: 3,
      subtotal: 11399,
      promotion: 900,
      discount: 0,
      shipping: 0,
      tax: 866,
      total: 11365,
    });
  });

  it("applies the first-item promotion only to the first item", () => {
    const cart: Cart = {
      id: "cart-3",
      currency: "USD",
      items: [
        { sku: "SOCK-2", name: "Wool socks", price: 1200, quantity: 1 },
        { sku: "JKT-04", name: "Rain jacket", price: 8999, quantity: 1 },
      ],
    };
    assert.equal(priceCart(cart).promotion, 0);
    assert.equal(priceCart(cart).total, 11040);
  });
});
