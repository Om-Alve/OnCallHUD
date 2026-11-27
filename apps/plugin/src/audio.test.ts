import { describe, expect, it } from "vitest";
import { toBase64 } from "./audio";

describe("toBase64 and pcmBytes", () => {
  it("encodes a 10 s recording in one string", () => {
    expect(toBase64(new Uint8Array(320_000))).toHaveLength(426_668);
  });
});
