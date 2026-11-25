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
  it("creates the first page with createStartUpPageContainer once", async () => {
    const fake = fakeBridge();
    const applied: [Page, string][] = [];
    const driver = new GlassDriver(fake.bridge, { onApplied: (p, via) => applied.push([p, via]) });
    const first = page(text(1, "title"), text(2, "19:14"));
    driver.submit(first);
    await driver.idle();
    expect(fake.calls.map((c) => c.method)).toEqual(["create"]);
    expect(fake.calls[0]?.arg).toEqual({
      containerTotalNum: 2,
      textObject: [
        {
          xPosition: 16,
          yPosition: 40,
          width: 200,
          height: 32,
          containerID: 1,
          containerName: "t1",
          isEventCapture: 1,
          content: "title",
          textColor: 4,
        },
        {
          xPosition: 16,
          yPosition: 80,
          width: 200,
          height: 32,
          containerID: 2,
          containerName: "t2",
          isEventCapture: 0,
          content: "19:14",
          textColor: 4,
        },
      ],
    });
    expect(applied).toEqual([[first, "create"]]);
  });

  it("upgrades only the changed text when the layout is the same", async () => {
    const fake = fakeBridge();
    const driver = new GlassDriver(fake.bridge);
    driver.submit(page(text(1, "title"), text(2, "19:14")));
    await driver.idle();
    driver.submit(page(text(1, "title"), text(2, "19:15")));
    await driver.idle();
    expect(fake.calls.map((c) => c.method)).toEqual(["create", "upgrade"]);
    expect(fake.calls[1]?.arg).toEqual({ containerID: 2, containerName: "t2", content: "19:15" });
  });

  it("changes brightness with an upgrade that carries textColor, not a rebuild", async () => {
    const fake = fakeBridge();
    const vias: string[] = [];
    const driver = new GlassDriver(fake.bridge, { onApplied: (_p, via) => vias.push(via) });
    driver.submit(page(text(1, "title"), text(2, "ACCEPT", 80, 4)));
    await driver.idle();
    driver.submit(page(text(1, "title"), text(2, "ACCEPT", 80, 1)));
    await driver.idle();
    expect(fake.calls.map((c) => c.method)).toEqual(["create", "upgrade"]);
    expect(fake.calls[1]?.arg).toEqual({
      containerID: 2,
      containerName: "t2",
      content: "ACCEPT",
      textColor: 1,
    });
    expect(vias).toEqual(["create", "patch"]);
  });

  it("makes no call for an identical page", async () => {
    const fake = fakeBridge();
    const driver = new GlassDriver(fake.bridge);
    driver.submit(page(text(1, "title")));
    await driver.idle();
    driver.submit(page(text(1, "title")));
    await driver.idle();
    expect(fake.calls.map((c) => c.method)).toEqual(["create"]);
  });

  it("rebuilds when the layout changes", async () => {
    const fake = fakeBridge();
    const driver = new GlassDriver(fake.bridge);
    for (const p of [
      page(text(1, "title"), text(2, "19:14")),
      page(text(1, "title"), text(2, "19:14", 200)),
      page(text(1, "title")),
    ]) {
      driver.submit(p);
      await driver.idle();
    }
    expect(fake.calls.map((c) => c.method)).toEqual(["create", "rebuild", "rebuild"]);
    expect(fake.calls[1]?.arg.textObject).toHaveLength(2);
  });

  it("sends image bytes after creating a page with an image", async () => {
    const fake = fakeBridge();
    const driver = new GlassDriver(fake.bridge);
    driver.submit({
      screen: "test",
      containers: [
        text(1, "title"),
        {
          kind: "image",
          id: 2,
          name: "spark",
          x: 0,
          y: 0,
          width: 2,
          height: 1,
          captures: false,
          pixels: new Uint8Array([0, 255]),
        },
      ],
    });
    await driver.idle();
    expect(fake.calls.map((c) => c.method)).toEqual(["create", "image"]);
    expect(fake.calls[1]?.arg).toEqual({
      containerID: 2,
      containerName: "spark",
      imageData: [0, 255],
    });
  });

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
