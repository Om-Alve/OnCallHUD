import { describe, expect, it } from "vitest";
import { buildPorts } from "./compose";
import { loadConfig } from "./config";
import { DeepgramTranscriber } from "./deepgram";
import {
  FakeChatChannel,
  FakeFixer,
  FakeIncidentLog,
  FakeMetrics,
  FakeRunbooks,
  FakeSourceControl,
  FakeTranscriber,
  tweakedFixLine,
} from "./fakes";

describe("buildPorts", () => {
  it("uses every fake and says so in one line when no credentials are set", () => {
    const logged: string[] = [];
    const ports = buildPorts(loadConfig({ SENTRY_WEBHOOK_SECRET: "x" }), (message) =>
      logged.push(message),
    );
    expect(ports.fixer).toBeInstanceOf(FakeFixer);
    expect(ports.sourceControl).toBeInstanceOf(FakeSourceControl);
    expect(ports.chat).toHaveLength(1);
    expect(ports.chat[0]).toBeInstanceOf(FakeChatChannel);
    expect(ports.incidentLog).toBeInstanceOf(FakeIncidentLog);
    expect(ports.runbooks).toBeInstanceOf(FakeRunbooks);
    expect(ports.metrics).toBeInstanceOf(FakeMetrics);
    expect(logged).toEqual([
      "adapters: fixer=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake transcriber=fake",
    ]);
  });
});

describe("FakeRunbooks", () => {
  it.each(["TypeError: reading 'price'", "NULL CART", "cart.items is undefined"])(
    "returns the Null Cart Guard runbook for %s",
    async (query) => {
      expect(await new FakeRunbooks().search(query)).toEqual([
        {
          title: "Null Cart Guard",
          notionPageId: "fake-runbook-4",
          steps: [
            "Confirm errors started with the last deploy",
            "Guard empty cart and return 400",
            "Watch the error rate return to baseline",
          ],
        },
      ]);
    },
  );

  it("returns nothing for an unrelated query", async () => {
    expect(await new FakeRunbooks().search("Redis connection refused")).toEqual([]);
  });
});

describe("the voice group", () => {
  it("picks Deepgram when DEEPGRAM_API_KEY is set and names it in the adapters line", () => {
    const logged: string[] = [];
    const ports = buildPorts(
      loadConfig({ SENTRY_WEBHOOK_SECRET: "x", DEEPGRAM_API_KEY: "dg" }),
      (message) => logged.push(message),
    );
    expect(ports.transcriber).toBeInstanceOf(DeepgramTranscriber);
    expect(logged[0]?.endsWith(" transcriber=deepgram")).toBe(true);
  });

  it("refuses DEEPGRAM_MODEL without a key", () => {
    expect(() => loadConfig({ SENTRY_WEBHOOK_SECRET: "x", DEEPGRAM_MODEL: "nova-3" })).toThrow(
      "DEEPGRAM_API_KEY is required when DEEPGRAM_MODEL is set.",
    );
  });

  it("hears FAKE_TRANSCRIPT, the default sentence, or fails when it is empty", async () => {
    const pcm = new Uint8Array(4);
    const fake = (env: Record<string, string>) =>
      buildPorts(loadConfig({ SENTRY_WEBHOOK_SECRET: "x", ...env }), () => {}).transcriber;
    expect(fake({})).toBeInstanceOf(FakeTranscriber);
    expect(await fake({}).transcribe(pcm, 16000)).toBe("Also log a warning before returning 400");
    expect(await fake({ FAKE_TRANSCRIPT: "Return 422 instead" }).transcribe(pcm, 16000)).toBe(
      "Return 422 instead",
    );
    await expect(fake({ FAKE_TRANSCRIPT: "" }).transcribe(pcm, 16000)).rejects.toThrow(
      "FAKE_TRANSCRIPT is empty",
    );
  });
});

describe("FakeFixer tweaks", () => {
  it("derive the fix line from the instruction within 42 characters", () => {
    expect(tweakedFixLine("Also log a warning before returning 400.")).toBe(
      "Log a warning before returning 400",
    );
    expect(tweakedFixLine("please return 422 with a clear message for an empty cart")).toBe(
      "Return 422 with a clear message for an em…",
    );
  });
});
