// The phone page at GET /oncall: the incidents on a second screen, for when the plugin is closed
// or a change is too large to read on the lens. It holds no secret. The browser pairs as a device
// through /pair/*, like a pair of glasses, and from then on presents its own device token.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  DEVICE_REVOKED_CLOSE_CODE,
  HOLD_TO_ACCEPT_MS,
  hudSocketProtocols,
  PAIR_CLAIM_PATH,
  PAIR_START_PATH,
} from "@oncall-hud/protocol";

export const ONCALL_PAGE_PATH = "/oncall";
/** The view the page draws, behind the device token like the rest of /api. */
export const ONCALL_VIEW_PATH = "/api/oncall";

/** The page's address for one incident, as a chat message links to it. */
export function oncallPageUrl(serverUrl: string, incidentId: string): string {
  return `${serverUrl}${ONCALL_PAGE_PATH}#${encodeURIComponent(incidentId)}`;
}

const [protocol, tokenProtocol] = hudSocketProtocols("");

const CONFIG = {
  pairStartPath: PAIR_START_PATH,
  pairClaimPath: PAIR_CLAIM_PATH,
  devicePath: "/api/device",
  viewPath: ONCALL_VIEW_PATH,
  socketPath: "/ws/hud",
  protocol,
  tokenProtocolPrefix: tokenProtocol,
  holdMs: HOLD_TO_ACCEPT_MS,
  revokedCloseCode: DEVICE_REVOKED_CLOSE_CODE,
};

const CLIENT = readFileSync(new URL("./oncall-client.js", import.meta.url), "utf8");

export const ONCALL_PAGE_SCRIPT = `(() => {
"use strict";
const CONFIG = ${JSON.stringify(CONFIG)};
${CLIENT}})();
`;

const STYLE = `
  :root { color-scheme: light dark; --ink: #111; --dim: #5c6370; --line: #d9dce1; --card: #fff; --page: #f3f4f6;
    --accent: #0b6bcb; --good: #0a6b2b; --bad: #b00020; --warn: #8a5a00; --add: #e6f6ea; --del: #fdecec; }
  @media (prefers-color-scheme: dark) {
    :root { --ink: #eceef2; --dim: #9aa3b2; --line: #2f343d; --card: #1b1e24; --page: #101216;
      --accent: #6cb0ff; --good: #5fd08a; --bad: #ff7b8a; --warn: #f0b95a; --add: #12301c; --del: #3a1a1d; }
  }
  * { box-sizing: border-box; }
  body { font: 16px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 40rem; padding: 0 .9rem 5rem;
    color: var(--ink); background: var(--page); }
  header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 .8rem; padding: .9rem 0 .5rem; }
  h1 { font-size: 1.15rem; margin: 0; } h2 { font-size: 1.05rem; margin: 0 0 .2rem; } h3 { font-size: 1rem; margin: 0; }
  p { margin: .3rem 0; } a { color: var(--accent); }
  #connection { color: var(--good); font-size: .85rem; margin: 0; } #connection.offline { color: var(--warn); }
  #pair, .card { background: var(--card); border: 1px solid var(--line); border-radius: .7rem; padding: .9rem; margin: .7rem 0; }
  .card.needs-you { border-color: var(--accent); border-width: 2px; }
  #pair-code { display: block; font: 600 2rem/1.3 ui-monospace, monospace; letter-spacing: .12em; margin: .6rem 0; min-height: 2.6rem; }
  #pair-reason, .warn { color: var(--warn); } code { font-size: .85em; overflow-wrap: anywhere; }
  .status { font-weight: 600; } .line, .tests, .effect, .waiting, .blocked, #standby, figcaption, #recent { color: var(--dim); }
  .blocked { font-style: italic; } .tests { color: var(--good); }
  .steps { list-style: none; padding: 0; margin: .4rem 0; } .steps .failed { color: var(--bad); }
  .rate { margin: .6rem 0; } .rate .bars { display: flex; align-items: flex-end; gap: 2px; height: 3rem; border-bottom: 1px solid var(--line); }
  .rate .bars span { flex: 1; background: var(--bad); min-width: 2px; border-radius: 2px 2px 0 0; } figcaption { font-size: .8rem; }
  .issue { display: inline-block; margin: 0 .8rem .2rem 0; font-size: .9rem; }
  .proposal { border-top: 1px solid var(--line); margin-top: .7rem; padding-top: .7rem; }
  .changes { margin: .4rem 0; } .changes summary { cursor: pointer; color: var(--accent); padding: .3rem 0; }
  .diff { font: 12.5px/1.5 ui-monospace, monospace; overflow-x: auto; border: 1px solid var(--line); border-radius: .4rem; }
  .diff div { white-space: pre; padding: 0 .5rem; min-width: max-content; }
  .diff .file { font-weight: 700; padding-top: .3rem; } .diff .hunk { color: var(--dim); }
  .diff .added { background: var(--add); } .diff .removed { background: var(--del); }
  button, input { font: inherit; color: inherit; }
  button { border: 1px solid var(--line); border-radius: .6rem; background: var(--card); padding: .7rem 1rem; min-height: 3rem; cursor: pointer; }
  button:disabled { opacity: .45; cursor: default; }
  .hold { position: relative; overflow: hidden; display: block; width: 100%; margin-top: .6rem; min-height: 3.6rem;
    font-weight: 600; color: #fff; background: var(--good); border-color: transparent;
    touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  @media (prefers-color-scheme: dark) { .hold { background: #1f7a3f; } }
  .hold .fill { position: absolute; inset: 0 auto 0 0; width: 0; background: rgba(0, 0, 0, .35); }
  .hold .label { position: relative; }
  .revise { display: flex; gap: .5rem; margin-top: .8rem; } .revise input { flex: 1; min-width: 0; padding: .6rem .7rem;
    border: 1px solid var(--line); border-radius: .6rem; background: var(--page); }
  .undo { display: block; width: 100%; margin-top: .6rem; font-weight: 600; border-color: var(--warn); color: var(--warn); }
  .reject { margin-top: .8rem; display: flex; flex-wrap: wrap; gap: .5rem; } .reject .effect { flex-basis: 100%; }
  .plain { color: var(--dim); } .danger { color: #fff; background: var(--bad); border-color: transparent; font-weight: 600; }
  @media (prefers-color-scheme: dark) { .danger { background: #a3263a; } }
  #recent { padding-left: 1.1rem; font-size: .9rem; } #recent-section h2 { margin-top: 1.4rem; }
  #notice { position: fixed; left: 0; right: 0; bottom: 0; margin: 0; padding: .8rem 1rem calc(.8rem + env(safe-area-inset-bottom));
    color: #fff; background: #8a5a00; } #notice.error { background: #b00020; }
  [hidden] { display: none !important; }
`;

export const ONCALL_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OnCall HUD</title>
<style>${STYLE}</style>
</head>
<body>
<header>
  <h1>OnCall HUD</h1>
  <p id="connection"></p>
</header>
<section id="pair" hidden>
  <p id="pair-reason" hidden></p>
  <h2>Pair this phone</h2>
  <p>The owner approves this code at <a href="/owner" target="_blank" rel="noopener">/owner</a> on this server, or with <code>pnpm --filter @oncall-hud/server pair &lt;code&gt; --name "My phone"</code>. Slack, Notion and the merge commit will show the name.</p>
  <output id="pair-code"></output>
  <p id="pair-status"></p>
  <button id="pair-again" type="button" hidden>Get a new code</button>
</section>
<main id="board" hidden>
  <p id="standby" hidden></p>
  <div id="incidents"></div>
  <section id="recent-section" hidden>
    <h2>Recent</h2>
    <ul id="recent"></ul>
  </section>
</main>
<p id="notice" role="status" hidden></p>
<script>${ONCALL_PAGE_SCRIPT}</script>
</body>
</html>
`;

const scriptHash = createHash("sha256").update(ONCALL_PAGE_SCRIPT).digest("base64");

// Only this script runs: the policy names it by its hash, so no injected script and no
// javascript: link does. The page talks to its own server and to nothing else.
export const ONCALL_PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
};
