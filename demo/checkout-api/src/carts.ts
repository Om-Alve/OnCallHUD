import { randomUUID } from "node:crypto";
import type { Cart, LineItem } from "./checkout.ts";

export class CartStore {
  #carts = new Map<string, Cart>();

  create(): Cart {
    const cart: Cart = { id: randomUUID(), items: [] };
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
}
