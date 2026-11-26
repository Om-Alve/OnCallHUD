import { describe, expect, it } from "vitest";
import { CrashTimeline, LogTail, tunnelState } from "./demo-control";

describe("LogTail", () => {
  it("joins lines split across chunks and keeps the unfinished last line", () => {
    const tail = new LogTail();
    tail.push("first li");
    tail.push("ne\r\nsecond\nthi");
    expect(tail.lines()).toEqual(["first line", "second", "thi"]);
  });

  it("keeps only the last lines", () => {
    const tail = new LogTail(3);
    tail.push("1\n2\n3\n4\n5\n");
    expect(tail.lines()).toEqual(["3", "4", "5"]);
  });
});

describe("tunnelState", () => {
  it("reads the URL and whether Sentry was pointed at it", () => {
    const lines = [
      "$ tsx scripts/demo-tunnel.ts",
      "Tunnel: https://a-b-c.trycloudflare.com -> http://localhost:8793",
    ];
    expect(tunnelState(lines)).toEqual({
      url: "https://a-b-c.trycloudflare.com",
      webhookSet: false,
    });
    expect(
      tunnelState([
        ...lines,
        "Sentry integration oncall-hud-0089d2 now sends to https://a-b-c.trycloudflare.com/webhooks/sentry",
      ]),
    ).toEqual({ url: "https://a-b-c.trycloudflare.com", webhookSet: true });
  });

  it("knows nothing before the tunnel prints its URL", () => {
    expect(tunnelState(["$ tsx scripts/demo-tunnel.ts"])).toEqual({ url: null, webhookSet: false });
  });
});

describe("CrashTimeline", () => {
  it("records each phase of the first incident once, relative to the trigger", () => {
    const timeline = new CrashTimeline();
    timeline.observe({ incidentId: "INC-203", phase: "ready" }, 500);
    timeline.trigger(1_000);
    timeline.observe(null, 2_000);
    timeline.observe({ incidentId: "INC-204", phase: "triaging" }, 19_100);
    timeline.observe({ incidentId: "INC-204", phase: "triaging" }, 20_000);
    timeline.observe({ incidentId: "INC-205", phase: "triaging" }, 21_000);
    timeline.observe({ incidentId: "INC-204", phase: "ready" }, 31_100);
    expect(timeline.snapshot()).toEqual({
      triggeredAt: 1_000,
      entries: [
        { label: "crash triggered", afterMs: 0 },
        { label: "triaging", afterMs: 18_100 },
        { label: "ready", afterMs: 30_100 },
      ],
    });
  });

  it("starts over on the next trigger and empties on clear", () => {
    const timeline = new CrashTimeline();
    timeline.trigger(0);
    timeline.observe({ incidentId: "INC-204", phase: "ready" }, 30_000);
    timeline.trigger(100_000);
    timeline.observe({ incidentId: "INC-205", phase: "triaging" }, 120_000);
    expect(timeline.snapshot().entries).toEqual([
      { label: "crash triggered", afterMs: 0 },
      { label: "triaging", afterMs: 20_000 },
    ]);
    timeline.clear();
    expect(timeline.snapshot()).toEqual({ triggeredAt: null, entries: [] });
  });
});
