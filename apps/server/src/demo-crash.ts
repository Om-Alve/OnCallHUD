import { z } from "zod";
import type { HttpFetch } from "./github";

/**
 * The crashes of demo/checkout-api 2.14.3, each its own Sentry issue in its own function:
 * checkout: checking out an empty cart, a TypeError in firstItemPromotion (src/checkout.ts);
 * cart-quantity: setting the quantity of a SKU the cart does not hold, a TypeError in
 *   CartStore.setQuantity (src/carts.ts).
 */
export const LiveCrashSchema = z.enum(["checkout", "cart-quantity"]);
export type LiveCrash = z.infer<typeof LiveCrashSchema>;

export interface CrashBurstOptions {
  url: string;
  crash: LiveCrash;
  crashes: number;
  spreadMs: number;
  fetch?: HttpFetch;
}

const CartSchema = z.object({ id: z.string().min(1) });

async function crashOnce(base: string, fetcher: HttpFetch, crash: LiveCrash): Promise<boolean> {
  const cart = await fetcher(new URL("/carts", base).href, { method: "POST" });
  if (!cart.ok) return false;
  const { id } = CartSchema.parse(await cart.json());
  const [method, path, body] =
    crash === "checkout"
      ? ["POST", "/checkout", { cartId: id }]
      : ["PATCH", `/carts/${id}/items/MUG-01`, { quantity: 2 }];
  const answer = await fetcher(new URL(path, base).href, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await answer.body?.cancel();
  return answer.status >= 500;
}

/**
 * Sends the requests that crash the demo app, each on a new empty cart, spread evenly over
 * spreadMs, so Sentry records a burst of real crashes. Returns how many answered with a server
 * error.
 */
export async function crashBurst(options: CrashBurstOptions): Promise<number> {
  const fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  const gapMs = options.crashes > 1 ? options.spreadMs / (options.crashes - 1) : 0;
  const attempts = Array.from({ length: options.crashes }, async (_, index) => {
    await new Promise((resolve) => setTimeout(resolve, index * gapMs));
    return crashOnce(options.url, fetcher, options.crash).catch(() => false);
  });
  const results = await Promise.all(attempts);
  return results.filter(Boolean).length;
}
