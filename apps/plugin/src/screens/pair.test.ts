import { GLASS_HEIGHT, GLASS_WIDTH, PAIRING_CODE_ALPHABET } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { type Page, textContents } from "../page";
import type { PairView } from "../pairing";
import { textWidth } from "../text";
import { renderPair } from "./pair";

const OWNER = "https://hud.example.com/owner";
const NOW = new Date(2026, 10, 27, 14, 22).getTime();

function fits(page: Page): void {
  expect(page.containers.filter((c) => c.captures)).toHaveLength(1);
  expect(page.containers.filter((c) => c.kind === "text").length).toBeLessThanOrEqual(8);
  for (const c of page.containers) {
    expect(c.x + c.width).toBeLessThanOrEqual(GLASS_WIDTH);
    expect(c.y + c.height).toBeLessThanOrEqual(GLASS_HEIGHT);
    if (c.kind !== "text") continue;
    const lines = c.content.split("\n");
    for (const line of lines) {
      expect(textWidth(line), `${c.name}: ${line}`).toBeLessThanOrEqual(c.width - 8);
    }
    if (c.height > 1) expect(lines.length * 27 + 8).toBeLessThanOrEqual(c.height);
  }
}

const byName = (page: Page, name: string) =>
  page.containers.find((c) => c.name === name && c.kind === "text") as { content: string };

describe("the pairing screen", () => {
  it("shows the code spaced out in a box, where to approve it and until when", () => {
    const page = renderPair(
      { kind: "code", code: "K7QM4XHT", expiresAt: NOW + 10 * 60_000 },
      null,
      OWNER,
      NOW,
    );
    fits(page);
    expect(page.screen).toBe("pair");
    expect(byName(page, "code").content.trim()).toBe("K 7 Q M   -   4 X H T");
    expect(textContents(page)).toEqual([
      "ONCALL HUD · PAIR THESE GLASSES",
      " ",
      "",
      "",
      expect.stringContaining("K 7 Q M"),
      [
        "Owner: approve it at https://hud.example.com/owner",
        "or run  pnpm --filter @oncall-hud/server pair K7QM-4XHT",
        "Approve only a code you read on this lens.",
      ].join("\n"),
      "Valid until 14:32 · single use · 2×TAP exit",
    ]);
  });

  it("fits the widest code and a long server address", () => {
    const widest = [...PAIRING_CODE_ALPHABET].sort((a, b) => textWidth(b) - textWidth(a))[0];
    const page = renderPair(
      { kind: "code", code: (widest ?? "W").repeat(8), expiresAt: NOW },
      "device_revoked",
      "https://a-very-long-tunnel-name-for-the-demo.trycloudflare.com/owner",
      NOW,
    );
    fits(page);
    expect(byName(page, "how").content.split("\n")[0]).toMatch(/…$/);
  });

  it("says why the glasses are pairing again", () => {
    const revoked = renderPair({ kind: "asking" }, "device_revoked", OWNER, NOW);
    expect(byName(revoked, "reason").content).toBe(
      "× The owner revoked these glasses. Pair them again.",
    );
    const unknown = renderPair({ kind: "asking" }, "unknown_device", OWNER, NOW);
    expect(byName(unknown, "reason").content).toBe(
      "× The server does not know these glasses. Pair them again.",
    );
  });

  it("fits every state", () => {
    const views: PairView[] = [
      { kind: "asking" },
      { kind: "expired" },
      { kind: "unreachable", retryAt: NOW + 4_000 },
      { kind: "limited", retryAt: NOW + 42_000 },
      { kind: "approved", name: "Rahul's G2" },
    ];
    for (const view of views) fits(renderPair(view, "unknown_device", OWNER, NOW));
    expect(byName(renderPair(views[2] as PairView, null, OWNER, NOW), "how").content).toBe(
      "Cannot reach https://hud.example.com.\nRetrying in 4 s · TAP to retry now",
    );
    expect(byName(renderPair(views[1] as PairView, null, OWNER, NOW), "hint").content).toBe(
      "2×TAP exit",
    );
  });
});
