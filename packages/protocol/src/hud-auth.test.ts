import { describe, expect, it } from "vitest";
import {
  bearer,
  HUD_TOKEN_PATTERN,
  hudSocketProtocols,
  tokenFromAuthorization,
  tokenFromProtocols,
} from "./hud-auth";

const TOKEN = "0123456789abcdef0123456789abcdef";

describe("HUD token transport", () => {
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
    expect(HUD_TOKEN_PATTERN.test(TOKEN)).toBe(true);
    expect(HUD_TOKEN_PATTERN.test(TOKEN.slice(1))).toBe(false);
    expect(HUD_TOKEN_PATTERN.test(`${TOKEN.slice(1)},`)).toBe(false);
  });
});
