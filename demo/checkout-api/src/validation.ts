import type { LineItem } from "./checkout.ts";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

export function parseLineItem(body: unknown): Parsed<LineItem> {
  if (!isRecord(body)) return { ok: false, error: "body must be a JSON object" };
  const { sku, name, price, quantity = 1 } = body;
  if (!isNonEmptyString(sku)) return { ok: false, error: "sku must be a non-empty string" };
  if (!isNonEmptyString(name)) return { ok: false, error: "name must be a non-empty string" };
  if (!isPositiveInteger(price)) {
    return { ok: false, error: "price must be a positive integer in cents" };
  }
  if (!isPositiveInteger(quantity)) {
    return { ok: false, error: "quantity must be a positive integer" };
  }
  return { ok: true, value: { sku, name, price, quantity } };
}

export function parseQuantity(body: unknown): Parsed<number> {
  if (!isRecord(body)) return { ok: false, error: "body must be a JSON object" };
  const { quantity } = body;
  if (!Number.isInteger(quantity) || (quantity as number) < 0) {
    return { ok: false, error: "quantity must be a non-negative integer" };
  }
  return { ok: true, value: quantity as number };
}

export interface CheckoutRequest {
  cartId: string;
  discountCode?: string;
}

export function parseCheckoutRequest(body: unknown): Parsed<CheckoutRequest> {
  if (!isRecord(body)) return { ok: false, error: "body must be a JSON object" };
  const { cartId, discountCode } = body;
  if (!isNonEmptyString(cartId)) return { ok: false, error: "cartId must be a non-empty string" };
  if (discountCode === undefined) return { ok: true, value: { cartId } };
  if (!isNonEmptyString(discountCode)) {
    return { ok: false, error: "discountCode must be a non-empty string" };
  }
  return { ok: true, value: { cartId, discountCode } };
}
