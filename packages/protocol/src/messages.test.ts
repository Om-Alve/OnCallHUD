import { describe, expect, it } from "vitest";
import { parseClientMessage } from "./messages";
import { SHA } from "./test-fixtures";

describe("parseClientMessage", () => {
  it.each([
    [{ type: "ACCEPT", incidentId: "INC-204", headSha: SHA.fixHead }],
    [{ type: "ACCEPT", incidentId: "INC-204", proposal: "hotfix", headSha: SHA.fixHead }],
  ])("rejects %o", (message) => {
    expect(parseClientMessage(message)).toMatchObject({ ok: false });
  });

  describe("VOICE_TWEAK", () => {
    // Zero bytes in base64: "AAAA" per three bytes, then the padded tail.
    const pcm = (bytes: number) =>
      "AAAA".repeat(Math.floor(bytes / 3)) + ["", "AA==", "AAA="][bytes % 3];
    const voice = (pcmBase64: string, sampleRate = 16000) => ({
      type: "VOICE_TWEAK",
      incidentId: "INC-204",
      take: 1,
      sampleRate,
      pcmBase64,
    });

    it("accepts exactly 10.5 s and rejects one sample more", () => {
      expect(parseClientMessage(voice(pcm(336_000))).ok).toBe(true);
      const over = parseClientMessage(voice(pcm(336_002)));
      expect(over.ok).toBe(false);
      expect(!over.ok && over.error).toContain("longer than 10.5 s of audio");
    });

    it("rejects a payload that is not base64 or not whole samples", () => {
      expect(parseClientMessage(voice("not base64!")).ok).toBe(false);
      expect(parseClientMessage(voice(pcm(3)))).toMatchObject({ ok: false });
    });
  });
});
