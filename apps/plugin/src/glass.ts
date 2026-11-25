import {
  CreateStartUpPageContainer,
  type EvenAppBridge,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  ListContainerProperty,
  ListItemContainerProperty,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk";
import type { Container, Frame, ImageContainer, Page, TextContainer } from "./page";

export type GlassBridge = Pick<
  EvenAppBridge,
  | "createStartUpPageContainer"
  | "rebuildPageContainer"
  | "textContainerUpgrade"
  | "updateImageRawData"
>;

/** The bridge call that put a page on the lens; "patch" means text upgrades and image resends only. */
export type ApplyVia = "create" | "rebuild" | "patch";

export interface GlassDriverOptions {
  onApplied?: (page: Page, via: ApplyVia) => void;
  onError?: (message: string) => void;
}

function frameFields(frame: Frame | undefined) {
  if (frame === undefined) return {};
  return {
    borderWidth: frame.borderWidth,
    borderColor: frame.borderColor,
    borderRadius: frame.borderRadius,
    paddingLength: frame.padding,
  };
}

function toContainers(page: Page) {
  const textObject: TextContainerProperty[] = [];
  const listObject: ListContainerProperty[] = [];
  const imageObject: ImageContainerProperty[] = [];
  for (const c of page.containers) {
    const base = {
      xPosition: c.x,
      yPosition: c.y,
      width: c.width,
      height: c.height,
      containerID: c.id,
      containerName: c.name,
    };
    const capture = c.captures ? 1 : 0;
    switch (c.kind) {
      case "text":
        textObject.push(
          new TextContainerProperty({
            ...base,
            ...frameFields(c.frame),
            isEventCapture: capture,
            content: c.content,
            textColor: c.brightness,
          }),
        );
        break;
      case "list":
        listObject.push(
          new ListContainerProperty({
            ...base,
            ...frameFields(c.frame),
            isEventCapture: capture,
            itemContainer: new ListItemContainerProperty({
              itemCount: c.items.length,
              itemName: c.items,
              isItemSelectBorderEn: 1,
            }),
          }),
        );
        break;
      case "image":
        imageObject.push(new ImageContainerProperty(base));
        break;
    }
  }
  return {
    containerTotalNum: page.containers.length,
    ...(textObject.length > 0 ? { textObject } : {}),
    ...(listObject.length > 0 ? { listObject } : {}),
    ...(imageObject.length > 0 ? { imageObject } : {}),
  };
}

function layoutKey(page: Page): string {
  return JSON.stringify(
    page.containers.map((c) => {
      if (c.kind === "text") {
        const { content: _content, brightness: _brightness, ...layout } = c;
        return layout;
      }
      if (c.kind === "image") {
        const { pixels: _pixels, ...layout } = c;
        return layout;
      }
      return c;
    }),
  );
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function byId<C extends Container>(page: Page, kind: C["kind"]): Map<number, C> {
  const map = new Map<number, C>();
  for (const c of page.containers) if (c.kind === kind) map.set(c.id, c as C);
  return map;
}

/**
 * Applies pages to the glasses with the cheapest bridge call that gets there. Calls never overlap;
 * a page submitted while a call is in flight replaces any page still waiting behind it.
 */
export class GlassDriver {
  private applied: Page | null = null;
  private started = false;
  private pending: Page | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly bridge: GlassBridge,
    private readonly options: GlassDriverOptions = {},
  ) {}

  submit(page: Page): void {
    this.pending = page;
    if (this.running === null) {
      this.running = this.drain().finally(() => {
        this.running = null;
      });
    }
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async drain(): Promise<void> {
    while (this.pending !== null) {
      const page = this.pending;
      this.pending = null;
      await this.apply(page);
    }
  }

  private async apply(page: Page): Promise<void> {
    const previous = this.applied;
    let ok: boolean;
    let via: ApplyVia = "patch";
    try {
      if (!this.started) {
        via = "create";
        ok = await this.create(page);
        if (ok) this.started = true;
      } else if (previous === null || layoutKey(previous) !== layoutKey(page)) {
        via = "rebuild";
        ok = await this.rebuild(page);
      } else {
        const changed = await this.patch(previous, page);
        if (changed === "unchanged") return;
        ok = changed === "ok";
      }
    } catch (error) {
      ok = false;
      this.options.onError?.(`bridge call threw: ${String(error)}`);
    }
    if (ok) {
      this.applied = page;
      this.options.onApplied?.(page, via);
    } else {
      // The glasses are in an unknown state now; the next page rebuilds from scratch.
      this.applied = null;
      this.options.onError?.(`could not apply page "${page.screen}"`);
    }
  }

  private async create(page: Page): Promise<boolean> {
    const result = await this.bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer(toContainers(page)),
    );
    return result === StartUpPageCreateResult.success && (await this.sendImages(page));
  }

  private async rebuild(page: Page): Promise<boolean> {
    const ok = await this.bridge.rebuildPageContainer(new RebuildPageContainer(toContainers(page)));
    return ok && (await this.sendImages(page));
  }

  private async sendImages(page: Page, only?: ImageContainer[]): Promise<boolean> {
    const images = only ?? [...byId<ImageContainer>(page, "image").values()];
    for (const image of images) {
      const result = await this.bridge.updateImageRawData(
        new ImageRawDataUpdate({
          containerID: image.id,
          containerName: image.name,
          imageData: Array.from(image.pixels),
        }),
      );
      if (result !== ImageRawDataUpdateResult.success) return false;
    }
    return true;
  }

  private async patch(previous: Page, page: Page): Promise<"ok" | "failed" | "unchanged"> {
    const oldTexts = byId<TextContainer>(previous, "text");
    const oldImages = byId<ImageContainer>(previous, "image");
    const texts = [...byId<TextContainer>(page, "text").values()].filter((t) => {
      const old = oldTexts.get(t.id);
      return old?.content !== t.content || old.brightness !== t.brightness;
    });
    const images = [...byId<ImageContainer>(page, "image").values()].filter((img) => {
      const old = oldImages.get(img.id);
      return old === undefined || !sameBytes(old.pixels, img.pixels);
    });
    if (texts.length === 0 && images.length === 0) return "unchanged";
    for (const text of texts) {
      const ok = await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({
          containerID: text.id,
          containerName: text.name,
          content: text.content,
          ...(oldTexts.get(text.id)?.brightness === text.brightness
            ? {}
            : { textColor: text.brightness }),
        }),
      );
      if (!ok) return "failed";
    }
    return (await this.sendImages(page, images)) ? "ok" : "failed";
  }
}
