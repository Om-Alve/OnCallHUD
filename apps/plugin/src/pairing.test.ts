import { describe, expect, it } from "vitest";
import { Pairing, type PairView } from "./pairing";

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
    settle,
  };
}

describe("pairing", () => {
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

  it("asks nothing more once it is stopped", async () => {
    const h = harness([started()]);
    void h.pairing.run();
    await h.settle();
    h.pairing.stop();
    await expect(h.fire()).rejects.toThrow("nothing scheduled");
    expect(h.requests).toHaveLength(1);
    expect(h.views.at(-1)).toMatchObject({ kind: "code" });
  });
});
