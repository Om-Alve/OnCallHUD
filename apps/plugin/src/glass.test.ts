import { ImageRawDataUpdateResult, StartUpPageCreateResult } from "@evenrealities/even_hub_sdk";
import { describe, expect, it } from "vitest";
import { type GlassBridge, GlassDriver } from "./glass";
import type { Brightness, Page, TextContainer } from "./page";

type Call = { method: string; arg: Record<string, unknown> };

function fakeBridge() {
  const calls: Call[] = [];
  let gate: Promise<void> = Promise.resolve();
  let release: () => void = () => {};
  const record = async <T>(method: string, arg: unknown, result: T): Promise<T> => {
    calls.push({ method, arg: JSON.parse(JSON.stringify(arg)) });
    await gate;
    return result;
  };
  const bridge: GlassBridge = {
    createStartUpPageContainer: (c) => record("create", c, StartUpPageCreateResult.success),
    rebuildPageContainer: (c) => record("rebuild", c, true),
    textContainerUpgrade: (c) => record("upgrade", c, true),
    updateImageRawData: (d) => record("image", d, ImageRawDataUpdateResult.success),
  };
  return {
    bridge,
    calls,
    hold() {
      gate = new Promise((resolve) => {
        release = resolve;
      });
    },
    release() {
      release();
      gate = Promise.resolve();
    },
  };
}

function text(id: number, content: string, y = id * 40, brightness: Brightness = 4): TextContainer {
  return {
    kind: "text",
    id,
    name: `t${id}`,
    x: 16,
    y,
    width: 200,
    height: 32,
    captures: id === 1,
    content,
    brightness,
  };
}

const page = (...containers: TextContainer[]): Page => ({ screen: "test", containers });

describe("GlassDriver", () => {
  it("applies only the newest of the pages submitted while a call is in flight", async () => {
    const fake = fakeBridge();
    const applied: string[] = [];
    const driver = new GlassDriver(fake.bridge, {
      onApplied: (p) => applied.push((p.containers[0] as TextContainer).content),
    });
    fake.hold();
    driver.submit(page(text(1, "A")));
    driver.submit(page(text(1, "B")));
    driver.submit(page(text(1, "C")));
    driver.submit(page(text(1, "D")));
    expect(fake.calls.map((c) => c.method)).toEqual(["create"]);
    fake.release();
    await driver.idle();
    expect(fake.calls.map((c) => [c.method, c.arg.content ?? null])).toEqual([
      ["create", null],
      ["upgrade", "D"],
    ]);
    expect(applied).toEqual(["A", "D"]);
  });
});
