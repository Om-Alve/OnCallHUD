// Throwaway page for the P4 simulator probe. It is not part of the app: the sim:probe scenario
// opens probe.html, queues commands on the scripted hub, and reads the "[probe]" and "[evt]" lines.
import {
  CreateStartUpPageContainer,
  type EvenAppBridge,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ListContainerProperty,
  ListItemContainerProperty,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from "@evenrealities/even_hub_sdk";
import { encodeGrayPng, renderSparkline } from "@oncall-hud/protocol";

type Command = { id: number; op: string; args: Record<string, unknown> };
type Layout = Omit<CreateStartUpPageContainer, "toJson">;

const hub = import.meta.env.VITE_SERVER_URL ?? "http://localhost:8787";
const SERIES: Record<string, number[]> = {
  a: [0, 0, 1, 0, 0, 1, 0, 2, 1, 0, 3, 8, 19, 31, 42],
  b: [40, 38, 35, 30, 26, 20, 15, 12, 9, 7, 5, 3, 2, 1, 0],
  c: [5, 30, 5, 30, 5, 30, 5, 30, 5, 30, 5, 30, 5, 30, 5],
};
const MENU = ["ACCEPT  Merge PR + post", "VOICE   Ask / tweak fix", "REJECT  Close PR + page"];

let started = false;
let layout: Layout | null = null;
let textCursor = 0;
let menuKind: "list" | "text" = "list";

const log = (tag: string, value: unknown) => console.log(`[${tag}] ${JSON.stringify(value)}`);

async function timed<T>(fn: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const t0 = performance.now();
  const result = await fn();
  return { result, ms: Math.round((performance.now() - t0) * 10) / 10 };
}

function text(
  id: number,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  content: string,
  extra: Partial<TextContainerProperty> = {},
): TextContainerProperty {
  return new TextContainerProperty({
    xPosition: x,
    yPosition: y,
    width,
    height,
    containerID: id,
    containerName: name,
    content,
    isEventCapture: 0,
    ...extra,
  });
}

function textMenu(cursor: number): string {
  return MENU.map((item, i) => `${i === cursor ? ">" : " "} ${item}`).join("\n");
}

function cockpit(menu: "list" | "text"): Layout {
  const texts = [
    text(1, "head", 8, 4, 280, 36, "[P1] checkout-api  42 err/m"),
    text(2, "axis", 8, 196, 280, 36, "19:00            19:15"),
    text(3, "cause", 300, 4, 268, 64, "CAUSE  Null cart.items (v2.14.3)"),
    text(4, "fix", 300, 68, 268, 92, "FIX  PR #412  Tests 18/18\nGuard empty cart, return 400"),
  ];
  const image = new ImageContainerProperty({
    xPosition: 0,
    yPosition: 44,
    width: 288,
    height: 144,
    containerID: 5,
    containerName: "spark",
  });
  if (menu === "text") {
    texts.push(text(6, "menu", 300, 164, 268, 120, textMenu(textCursor), { isEventCapture: 1 }));
    return { containerTotalNum: 6, textObject: texts, imageObject: [image] };
  }
  const list = new ListContainerProperty({
    xPosition: 300,
    yPosition: 164,
    width: 268,
    height: 120,
    containerID: 6,
    containerName: "menu",
    isEventCapture: 1,
    itemContainer: new ListItemContainerProperty({
      itemCount: MENU.length,
      itemName: MENU,
      isItemSelectBorderEn: 1,
    }),
  });
  return { containerTotalNum: 6, textObject: texts, listObject: [list], imageObject: [image] };
}

function glyphs(): Layout {
  const rows = [
    "1 middot [·] bullet [•] dot [●] circle [○]",
    "2 check [✓] heavy [✔] sqrt [√] cross [×] x [✗]",
    "3 up [▲] down [▼] right [▶] tri [►] up2 [↑]",
    "4 cycle [⟳] [↻] arrow [→] [←] [»] [›]",
    "5 ellipsis […] dash [—] [–] deg [°] [±] [≥]",
    "6 box [─] [│] [┌] [┐] [└] [┘] [├] [┼] [━]",
    "7 blocks [▁] [▄] [█] [■] [□] [◆] [▪]",
    "8 ascii [>] [*] [-] [|] [#] [~] [^] [+] [=]",
  ];
  return {
    containerTotalNum: 2,
    textObject: [
      text(1, "glyphs", 8, 4, 560, 230, rows.join("\n"), { isEventCapture: 1 }),
      text(2, "emoji", 8, 236, 560, 48, "9 emoji [✅] [❌] [🚨] [⚠] [⚡] [⏳]"),
    ],
  };
}

function metrics(): Layout {
  return {
    containerTotalNum: 4,
    textObject: [
      text(1, "digits", 0, 0, 576, 40, "0123456789012345678901234567890123456789012345678901", {
        isEventCapture: 1,
      }),
      text(2, "wide", 0, 40, 576, 40, "MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM"),
      text(
        3,
        "narrow",
        0,
        80,
        576,
        40,
        "iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii",
      ),
      text(4, "lines", 0, 120, 576, 168, "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7"),
    ],
  };
}

function frames(): Layout {
  return {
    containerTotalNum: 5,
    textObject: [
      text(1, "title", 16, 8, 544, 36, "Frames: no padding, padding 8, border 1, radius 6", {
        isEventCapture: 1,
      }),
      text(2, "rule", 16, 48, 544, 1, "", { borderWidth: 1, borderColor: 15 }),
      text(3, "rule2", 16, 56, 544, 2, "", { borderWidth: 1, borderColor: 8 }),
      text(4, "boxed", 16, 72, 260, 100, "Boxed text\nborder 1 colour 15", {
        borderWidth: 1,
        borderColor: 15,
        borderRadius: 6,
        paddingLength: 8,
      }),
      text(5, "plain", 296, 72, 260, 100, "Plain text\nno frame, no padding"),
    ],
  };
}

async function show(next: Layout): Promise<{ call: string; result: unknown; ms: number }> {
  if (!started) {
    const r = await timed(() =>
      bridge.createStartUpPageContainer(new CreateStartUpPageContainer(next)),
    );
    started = true;
    layout = next;
    return { call: "createStartUpPageContainer", ...r };
  }
  const r = await timed(() => bridge.rebuildPageContainer(new RebuildPageContainer(next)));
  layout = next;
  return { call: "rebuildPageContainer", ...r };
}

function imageData(format: string, seriesKey: string): ImageRawDataUpdate["imageData"] {
  const pixels = renderSparkline(SERIES[seriesKey] ?? []);
  switch (format) {
    case "gray8":
      return Array.from(pixels);
    case "gray8-u8":
      return pixels;
    case "png":
      return Array.from(encodeGrayPng(pixels, 288, 144));
    case "gray4": {
      const packed: number[] = [];
      for (let i = 0; i < pixels.length; i += 2) {
        packed.push((((pixels[i] ?? 0) >> 4) << 4) | ((pixels[i + 1] ?? 0) >> 4));
      }
      return packed;
    }
    default:
      throw new Error(`unknown image format ${format}`);
  }
}

async function execute(command: Command): Promise<unknown> {
  const a = command.args;
  switch (command.op) {
    case "cockpit":
      menuKind = a.menu === "text" ? "text" : "list";
      textCursor = 0;
      return show(cockpit(menuKind));
    case "rebuild_same":
      if (layout === null) throw new Error("nothing shown yet");
      return show(layout);
    case "glyphs":
      return show(glyphs());
    case "metrics":
      return show(metrics());
    case "frames":
      return show(frames());
    case "image": {
      const data = imageData(String(a.format), String(a.series ?? "a"));
      const r = await timed(() =>
        bridge.updateImageRawData(
          new ImageRawDataUpdate({ containerID: 5, containerName: "spark", imageData: data }),
        ),
      );
      return { call: "updateImageRawData", format: a.format, ...r };
    }
    case "upgrade": {
      const r = await timed(() =>
        bridge.textContainerUpgrade(
          new TextContainerUpgrade({
            containerID: Number(a.id),
            containerName: String(a.name),
            content: String(a.content),
          }),
        ),
      );
      return { call: "textContainerUpgrade", ...r };
    }
    default:
      throw new Error(`unknown op ${command.op}`);
  }
}

async function moveTextCursor(delta: number): Promise<void> {
  textCursor = Math.max(0, Math.min(MENU.length - 1, textCursor + delta));
  const r = await timed(() =>
    bridge.textContainerUpgrade(
      new TextContainerUpgrade({
        containerID: 6,
        containerName: "menu",
        content: textMenu(textCursor),
      }),
    ),
  );
  log("cursor", { cursor: textCursor, ...r });
}

let bridge: EvenAppBridge;

async function loop(): Promise<void> {
  let after = 0;
  for (;;) {
    try {
      const response = await fetch(`${hub}/probe/next?after=${after}`);
      if (response.status === 200) {
        const command = (await response.json()) as Command;
        after = command.id;
        try {
          log("probe", { id: command.id, op: command.op, ok: true, value: await execute(command) });
        } catch (error) {
          log("probe", { id: command.id, op: command.op, ok: false, error: String(error) });
        }
        continue;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function start(): Promise<void> {
  bridge = await waitForEvenAppBridge();
  bridge.onEvenHubEvent((event) => {
    const { audioEvent: _audio, ...rest } = event;
    log("evt", { t: Math.round(performance.now()), ...rest });
    if (menuKind !== "text") return;
    const type = event.textEvent?.eventType ?? event.sysEvent?.eventType;
    if (type === OsEventTypeList.SCROLL_BOTTOM_EVENT) void moveTextCursor(1);
    if (type === OsEventTypeList.SCROLL_TOP_EVENT) void moveTextCursor(-1);
  });
  log("probe", { id: 0, op: "ready", ok: true });
  await loop();
}

void start();
