import { describe, expect, it } from "vitest";
import { CrashTimeline, tunnelState } from "./demo-control";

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
  const board = (open: [string, string][], recent: [string, string][] = []) => ({
    incidents: open.map(([incidentId, phase]) => ({ incidentId, stage: { phase } })),
    recent: recent.map(([incidentId, phase]) => ({ incidentId, stage: { phase } })),
  });

  it("records each phase of the incident the crash opened once, relative to the trigger", () => {
    const timeline = new CrashTimeline();
    timeline.observe(board([["INC-203", "ready"]]), 500);
    timeline.trigger(1_000, board([["INC-203", "ready"]]));
    timeline.observe(null, 2_000);
    timeline.observe(board([["INC-203", "ready"]]), 3_000);
    timeline.observe(
      board([
        ["INC-203", "ready"],
        ["INC-204", "diagnosing"],
      ]),
      19_100,
    );
    timeline.observe(
      board([
        ["INC-204", "diagnosing"],
        ["INC-203", "ready"],
      ]),
      20_000,
    );
    timeline.observe(
      board([
        ["INC-204", "ready"],
        ["INC-205", "diagnosing"],
      ]),
      31_100,
    );
    timeline.observe(board([], [["INC-204", "resolved"]]), 90_000);
    expect(timeline.snapshot()).toEqual({
      triggeredAt: 1_000,
      entries: [
        { label: "crash triggered", afterMs: 0 },
        { label: "diagnosing", afterMs: 18_100 },
        { label: "ready", afterMs: 30_100 },
        { label: "resolved", afterMs: 89_000 },
      ],
    });
  });

  it("starts over on the next trigger and empties on clear", () => {
    const timeline = new CrashTimeline();
    timeline.trigger(0, null);
    timeline.observe(board([["INC-204", "ready"]]), 30_000);
    timeline.trigger(100_000, board([["INC-204", "ready"]]));
    timeline.observe(
      board([
        ["INC-204", "ready"],
        ["INC-205", "queued"],
      ]),
      120_000,
    );
    expect(timeline.snapshot().entries).toEqual([
      { label: "crash triggered", afterMs: 0 },
      { label: "queued", afterMs: 20_000 },
    ]);
    timeline.clear();
    expect(timeline.snapshot()).toEqual({ triggeredAt: null, entries: [] });
  });
});
