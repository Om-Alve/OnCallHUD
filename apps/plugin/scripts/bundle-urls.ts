// The Even Hub review rejects a build whose bundle mentions a URL that is not in app.json's
// network whitelist. These find such URLs before a reviewer does.

interface Origin {
  scheme: string;
  /** Host with its port, as written. */
  host: string;
}

function originOf(url: string): Origin | null {
  const match = /^(\w+):\/\/([^/?#]*)/.exec(url);
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : { scheme: match[1], host: match[2] };
}

/** Whether a whitelist `entry` covers `url`. An entry names one origin, or with a "*." host every
 * subdomain of it: "https://*.ts.net" covers "https://mac.tailnet.ts.net/owner". */
export function covers(entry: string, url: string): boolean {
  const allowed = originOf(entry);
  const asked = originOf(url);
  if (allowed === null || asked === null || allowed.scheme !== asked.scheme) return false;
  if (!allowed.host.startsWith("*.")) return allowed.host === asked.host;
  return asked.host.endsWith(allowed.host.slice(1));
}

/** Every http(s) and ws(s) URL written out in `text`, including a bare scheme. */
export function urlsIn(text: string): string[] {
  return [...text.matchAll(/\b(?:https?|wss?):\/\/[^\s"'`)<>\\,]*/g)].map((match) => match[0]);
}

/** The URLs in `text` that no whitelist entry covers. */
export function outsideWhitelist(text: string, whitelist: string[]): string[] {
  return [...new Set(urlsIn(text))].filter((url) => !whitelist.some((e) => covers(e, url)));
}
