// The shared secret the paired plugin presents. A browser WebSocket cannot set headers, so on
// /ws/hud it travels as a second WebSocket subprotocol; the server answers with HUD_SUBPROTOCOL
// alone and never echoes the token. HTTP requests carry it as `Authorization: Bearer <token>`.

export const HUD_SUBPROTOCOL = "oncall-hud";
const TOKEN_PREFIX = "oncall-hud-token.";

/** Letters, digits, "-" and "_": valid in a subprotocol and a header without escaping. */
export const HUD_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,}$/;

/** The subprotocols a client offers: the protocol name, then the token. */
export function hudSocketProtocols(token: string): string[] {
  return [HUD_SUBPROTOCOL, `${TOKEN_PREFIX}${token}`];
}

/** The token offered in a Sec-WebSocket-Protocol header, or undefined. */
export function tokenFromProtocols(header: string | undefined): string | undefined {
  const offered = (header ?? "").split(",").map((entry) => entry.trim());
  const entry = offered.find((p) => p.startsWith(TOKEN_PREFIX));
  return entry?.slice(TOKEN_PREFIX.length);
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

/** The token in an Authorization header, or undefined. */
export function tokenFromAuthorization(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return match?.[1];
}
