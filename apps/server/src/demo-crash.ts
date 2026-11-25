import { z } from "zod";
import type { HttpFetch } from "./github";

export interface CrashBurstOptions {
  url: string;
  crashes: number;
  spreadMs: number;
  fetch?: HttpFetch;
}

const CartSchema = z.object({ id: z.string().min(1) });

async function crashOnce(base: string, fetcher: HttpFetch): Promise<boolean> {
  const cart = await fetcher(new URL("/carts", base).href, { method: "POST" });
  if (!cart.ok) return false;
  const { id } = CartSchema.parse(await cart.json());
  const checkout = await fetcher(new URL("/checkout", base).href, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cartId: id }),
  });
  await checkout.body?.cancel();
  return checkout.status >= 500;
}

/**
 * Checks out empty carts on the demo app, spread evenly over spreadMs, so Sentry records a burst
 * of real crashes. Returns how many checkouts answered with a server error.
 */
export async function crashBurst(options: CrashBurstOptions): Promise<number> {
  const fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  const gapMs = options.crashes > 1 ? options.spreadMs / (options.crashes - 1) : 0;
  const attempts = Array.from({ length: options.crashes }, async (_, index) => {
    await new Promise((resolve) => setTimeout(resolve, index * gapMs));
    return crashOnce(options.url, fetcher).catch(() => false);
  });
  const results = await Promise.all(attempts);
  return results.filter(Boolean).length;
}
