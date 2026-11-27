import { describe, expect, it } from "vitest";
import { Pairing, type PairView, UNREACHABLE_RETRY_MS } from "./pairing";

const TOKEN = "tok_0123456789abcdef0123456789abcdef";
const PAIRING_ID = "pid_0123456789abcdef0123456789abcdef";
const DEVICE = { deviceId: "dev_0a1b2c3d4e5f", name: "Rahul's G2" };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const started = () =>
  json(201, {
    pairingId: PAIRING_ID,
    code: "K7QM4XHT",
    expiresInMs: 600_000,
    pollMs: 1500,
  });

/** A pairing whose server answers each request with the next of `answers`. */
function harness(answers: (Response | Error)[]) {
  let now = 1_000_000;
  const requests: string[] = [];
  const views: PairView[] = [];
  let pending: { fn: () => void; ms: number } | null = null;
  const pairing = new Pairing({
    httpBase: "http://hub",
    fetch: async (url, init) => {
      requests.push(`${init.method} ${url} ${init.body ?? ""}`.trim());
      const next = answers.shift();
      if (next === undefined) throw new Error("no answer left");
      if (next instanceof Error) throw next;
      return next;
    },
    now: () => now,
    schedule: (fn, ms) => {
      pending = { fn, ms };
      return pending;
    },
    cancel: () => {
      pending = null;
    },
    show: (view) => views.push(view),
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    pairing,
    requests,
    views,
    async fire() {
      const due = pending;
      pending = null;
      if (due === null) throw new Error("nothing scheduled");
      now += due.ms;
      due.fn();
      await settle();
    },
    pendingMs: () => (pending as { ms: number } | null)?.ms,
    settle,
  };
}

describe("pairing", () => {
  it("shows the code, polls until the owner approves it, and returns the token", async () => {
    const h = harness([
      started(),
      json(200, { status: "pending", expiresInMs: 598_500 }),
      json(200, { status: "approved", token: TOKEN, device: DEVICE }),
    ]);
    const paired = h.pairing.run();
    await h.settle();
    expect(h.views).toEqual([
      { kind: "asking" },
      { kind: "code", code: "K7QM4XHT", expiresAt: 1_600_000 },
    ]);
    expect(h.pendingMs()).toBe(1500);
    await h.fire();
    await h.fire();
    expect(await paired).toEqual({ token: TOKEN, device: DEVICE });
    expect(h.views.at(-1)).toEqual({ kind: "approved", name: "Rahul's G2" });
    expect(h.requests).toEqual([
      "POST http://hub/pair/start",
      `POST http://hub/pair/claim {"pairingId":"${PAIRING_ID}"}`,
      `POST http://hub/pair/claim {"pairingId":"${PAIRING_ID}"}`,
    ]);
  });

  it("keeps an expired code on screen until a tap asks for a new one", async () => {
    const h = harness([started(), json(200, { status: "expired" }), started()]);
    void h.pairing.run();
    await h.settle();
    await h.fire();
    expect(h.views.at(-1)).toEqual({ kind: "expired" });
    expect(h.pendingMs()).toBeUndefined();
    h.pairing.tap();
    await h.settle();
    expect(h.views.at(-1)).toMatchObject({ kind: "code", code: "K7QM4XHT" });
  });

  it("retries an unreachable server, and waits as long as a 429 says", async () => {
    const h = harness([
      new TypeError("Failed to fetch"),
      json(429, { error: "too_many_pairings", retryInMs: 42_000 }),
      started(),
    ]);
    void h.pairing.run();
    await h.settle();
    expect(h.views.at(-1)).toEqual({
      kind: "unreachable",
      retryAt: 1_000_000 + UNREACHABLE_RETRY_MS,
    });
    await h.fire();
    expect(h.views.at(-1)).toEqual({ kind: "limited", retryAt: 1_005_000 + 42_000 });
    expect(h.pendingMs()).toBe(42_000);
    await h.fire();
    expect(h.views.at(-1)).toMatchObject({ kind: "code" });
  });

  it("keeps the code through a lost poll", async () => {
    const h = harness([
      started(),
      new TypeError("Failed to fetch"),
      json(200, { status: "approved", token: TOKEN, device: DEVICE }),
    ]);
    const paired = h.pairing.run();
    await h.settle();
    await h.fire();
    expect(h.views.at(-1)).toMatchObject({ kind: "code" });
    await h.fire();
    expect(await paired).toEqual({ token: TOKEN, device: DEVICE });
  });
});
