import { z } from "zod";

/**
 * The crashes of the demo apps, each its own Sentry issue in its own function. In
 * demo/checkout-api 2.14.3:
 * checkout: checking out an empty cart, a TypeError in firstItemPromotion (src/checkout.ts);
 * cart-quantity: setting the quantity of a SKU the cart does not hold, a TypeError in
 *   CartStore.setQuantity (src/carts.ts).
 * In demo/inventory-api 1.8.0:
 * inventory: reserving a negative quantity, a RangeError in Inventory.reserveStock
 *   (src/inventory.ts).
 */
export const LiveCrashSchema = z.enum(["checkout", "cart-quantity", "inventory"]);
export type LiveCrash = z.infer<typeof LiveCrashSchema>;

export interface CrashBurstOptions {
  /** The demo app the crash is in. */
  url: string;
  crash: LiveCrash;
  crashes: number;
  spreadMs: number;
}

const CartSchema = z.object({ id: z.string().min(1) });

async function crashOnce(base: string, crash: LiveCrash): Promise<boolean> {
  const send = (method: string, path: string, body: unknown) =>
    fetch(new URL(path, base).href, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  let answer: Response;
  if (crash === "inventory") {
    answer = await send("POST", "/reservations", { sku: "MUG-01", quantity: -1 });
  } else {
    const cart = await fetch(new URL("/carts", base).href, { method: "POST" });
    if (!cart.ok) return false;
    const { id } = CartSchema.parse(await cart.json());
    answer =
      crash === "checkout"
        ? await send("POST", "/checkout", { cartId: id })
        : await send("PATCH", `/carts/${id}/items/MUG-01`, { quantity: 2 });
  }
  await answer.body?.cancel();
  return answer.status >= 500;
}

/**
 * Sends the requests that crash a demo app, each checkout-api one on a new empty cart, spread evenly over
 * spreadMs, so Sentry records a burst of real crashes. Returns how many answered with a server
 * error.
 */
export async function crashBurst(options: CrashBurstOptions): Promise<number> {
  const gapMs = options.crashes > 1 ? options.spreadMs / (options.crashes - 1) : 0;
  const attempts = Array.from({ length: options.crashes }, async (_, index) => {
    await new Promise((resolve) => setTimeout(resolve, index * gapMs));
    return crashOnce(options.url, options.crash).catch(() => false);
  });
  const results = await Promise.all(attempts);
  return results.filter(Boolean).length;
}
