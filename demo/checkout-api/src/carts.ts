import { randomUUID } from "node:crypto";
import { type Cart, type Currency, isCurrency, type LineItem } from "./checkout.ts";

/** The currency a new cart asks for, USD when it names none. Undefined when we don't price in it. */
export function cartCurrency(body: unknown): Currency | undefined {
  const { currency = "USD" } = (body ?? {}) as { currency?: unknown };
  if (typeof currency !== "string" || !isCurrency(currency.toUpperCase())) return undefined;
  return currency as Currency;
}

export class CartStore {
  #carts = new Map<string, Cart>();

  create(currency: Currency = "USD"): Cart {
    const cart: Cart = { id: randomUUID(), currency, items: [] };
    this.#carts.set(cart.id, cart);
    return cart;
  }

  get(id: string): Cart | undefined {
    return this.#carts.get(id);
  }

  addItem(cart: Cart, item: LineItem): Cart {
    const existing = cart.items.find((line) => line.sku === item.sku);
    if (existing) existing.quantity += item.quantity;
    else cart.items.push({ ...item });
    return cart;
  }

  /** Sets the quantity of the line with this SKU; 0 removes the line. */
  setQuantity(cart: Cart, sku: string, quantity: number): Cart {
    if (quantity === 0) {
      cart.items = cart.items.filter((line) => line.sku !== sku);
      return cart;
    }
    // The cart page only offers quantity changes for lines it shows.
    const line = cart.items.find((item) => item.sku === sku) as LineItem;
    line.quantity = quantity;
    return cart;
  }
}
