import { describe, expect, it } from "vitest";
import {
  bearer,
  formatPairingCode,
  hudSocketProtocols,
  PAIRING_CODE_ALPHABET,
  parsePairingCode,
  SECRET_PATTERN,
  tokenFromAuthorization,
  tokenFromProtocols,
} from "./hud-auth";

const TOKEN = "0123456789abcdef0123456789abcdef";

describe("device token transport", () => {
  it("offers the protocol name first and the token second", () => {
    expect(hudSocketProtocols(TOKEN)).toEqual([
      "oncall-hud",
      "oncall-hud-token.0123456789abcdef0123456789abcdef",
    ]);
  });

  it("reads the token back from the header a browser sends", () => {
    expect(tokenFromProtocols(`oncall-hud, oncall-hud-token.${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromProtocols("oncall-hud")).toBeUndefined();
    expect(tokenFromProtocols(undefined)).toBeUndefined();
  });

  it("reads a bearer header and nothing else", () => {
    expect(tokenFromAuthorization(bearer(TOKEN).Authorization)).toBe(TOKEN);
    expect(tokenFromAuthorization(`Basic ${TOKEN}`)).toBeUndefined();
    expect(tokenFromAuthorization(undefined)).toBeUndefined();
  });

  it("accepts 32 or more URL-safe characters", () => {
    expect(SECRET_PATTERN.test(TOKEN)).toBe(true);
    expect(SECRET_PATTERN.test(TOKEN.slice(1))).toBe(false);
    expect(SECRET_PATTERN.test(`${TOKEN.slice(1)},`)).toBe(false);
  });
});

describe("pairing codes", () => {
  it("leave out the characters that read alike", () => {
    for (const confusable of "0O1ILU") expect(PAIRING_CODE_ALPHABET).not.toContain(confusable);
  });

  it("show as two groups of four", () => {
    expect(formatPairingCode("K7QM4XHT")).toBe("K7QM-4XHT");
  });

  it("read back however they were typed", () => {
    expect(parsePairingCode("K7QM-4XHT")).toBe("K7QM4XHT");
    expect(parsePairingCode(" k7qm 4xht ")).toBe("K7QM4XHT");
    expect(parsePairingCode("K7QM-4XH")).toBeUndefined();
    expect(parsePairingCode("K7QM-4XH0")).toBeUndefined();
  });
});
