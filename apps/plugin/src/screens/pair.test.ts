import { GLASS_HEIGHT, GLASS_WIDTH, PAIRING_CODE_ALPHABET } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import type { Page } from "../page";
import { textWidth } from "../text";
import { renderPair, renderSetup } from "./pair";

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
});

describe("the setup screen", () => {
  it("fits and sends the wearer to the phone", () => {
    const page = renderSetup();
    fits(page);
    expect(byName(page, "code").content.trim()).toBe("ON YOUR PHONE");
    expect(byName(page, "how").content).toContain("enter your server's Tailscale address");
  });
});
