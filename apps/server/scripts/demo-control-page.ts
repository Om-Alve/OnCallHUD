// The single page scripts/demo-control.ts serves. It polls /api/status once a second.
export const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OnCall HUD · demo control</title>
<style>
  :root {
    --bg: #0d0f12; --panel: #15181d; --line: #252a31; --text: #e6e8eb; --dim: #8a929c;
    --green: #3ecf8e; --amber: #f0b429; --red: #f25f5c; --blue: #5aa9ff;
    font-family: ui-sans-serif, -apple-system, "Segoe UI", sans-serif;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); }
  header { display: flex; align-items: center; gap: 16px; padding: 18px 28px;
    border-bottom: 1px solid var(--line); }
  header h1 { font-size: 17px; font-weight: 600; margin: 0; letter-spacing: .2px; }
  header h1 span { color: var(--dim); font-weight: 400; }
  #banner { margin-left: auto; font-size: 13px; color: var(--dim); max-width: 60%;
    text-align: right; }
  #banner.ok { color: var(--green); } #banner.err { color: var(--red); }
  #banner.busy { color: var(--amber); }
  main { display: grid; grid-template-columns: 340px 1fr; gap: 20px; padding: 20px 28px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    padding: 16px 18px; }
  .card h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: var(--dim);
    margin: 0 0 12px; font-weight: 600; }
  .actions { display: grid; gap: 10px; }
  button { font: inherit; font-size: 14px; font-weight: 600; padding: 11px 14px; border-radius: 8px;
    border: 1px solid var(--line); background: #1d2128; color: var(--text); cursor: pointer;
    text-align: left; }
  button:hover:not(:disabled) { border-color: #3a414b; background: #222730; }
  button:disabled { opacity: .45; cursor: default; }
  button small { display: block; font-weight: 400; color: var(--dim); font-size: 12px;
    margin-top: 2px; }
  button.primary { background: #3a1416; border-color: #6b2124; }
  button.primary:hover:not(:disabled) { background: #4a181b; border-color: var(--red); }
  label.check { font-size: 13px; color: var(--dim); display: flex; gap: 8px; align-items: center;
    margin: -2px 0 4px 2px; }
  .procs { list-style: none; margin: 0; padding: 0; display: grid; gap: 9px; font-size: 13.5px; }
  .procs li { display: flex; align-items: center; gap: 10px; }
  .procs .port { margin-left: auto; color: var(--dim); font-variant-numeric: tabular-nums; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #3a414b; flex: none; }
  .dot.running { background: var(--green); box-shadow: 0 0 8px #3ecf8e66; }
  .dot.starting { background: var(--amber); }
  .dot.external { background: var(--blue); }
  .note { color: var(--amber); font-size: 12px; margin: 2px 0 0 19px; }
  .procs .owner { color: var(--dim); font-size: 12.5px; }
  .tunnel { font-size: 12px; color: var(--dim); margin-top: 12px; word-break: break-all; }
  .right { display: grid; gap: 20px; align-content: start; }
  .incident { display: grid; grid-template-columns: 1fr 260px; gap: 24px; }
  .phase { font-size: 30px; font-weight: 700; letter-spacing: .5px; margin: 2px 0 6px; }
  .phase.standby { color: var(--dim); } .phase.queued, .phase.diagnosing, .phase.undo_window,
  .phase.merging, .phase.regressed { color: var(--amber); }
  .phase.ready, .phase.watching { color: var(--blue); }
  .phase.resolved { color: var(--green); } .phase.escalated, .phase.failed { color: var(--red); }
  .board > div + div { border-top: 1px solid #2a3038; margin-top: 18px; padding-top: 14px; }
  .meta { color: var(--dim); font-size: 13.5px; }
  dl { display: grid; grid-template-columns: 96px 1fr; gap: 7px 12px; margin: 16px 0 0;
    font-size: 14px; }
  dt { color: var(--dim); } dd { margin: 0; }
  a { color: var(--blue); text-decoration: none; } a:hover { text-decoration: underline; }
  .timeline { list-style: none; margin: 0; padding: 0; font-size: 14px; display: grid; gap: 8px; }
  .timeline li { display: flex; justify-content: space-between; border-bottom: 1px dashed var(--line);
    padding-bottom: 6px; }
  .timeline .t { font-variant-numeric: tabular-nums; color: var(--dim); }
  .elapsed { font-size: 40px; font-weight: 700; font-variant-numeric: tabular-nums; margin: 4px 0 10px; }
  .tabs { display: flex; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; }
  .tabs button { padding: 5px 10px; font-size: 12.5px; font-weight: 500; }
  .tabs button.on { border-color: var(--blue); color: var(--blue); }
  pre { margin: 0; background: #0a0c0f; border: 1px solid var(--line); border-radius: 8px;
    padding: 12px; height: 300px; overflow: auto; font-size: 12px; line-height: 1.45;
    color: #c5cbd3; white-space: pre-wrap; word-break: break-word; }
  .empty { color: var(--dim); font-size: 14px; }
</style>
</head>
<body>
<header>
  <h1>OnCall HUD <span>· demo control</span></h1>
  <div id="banner">Connecting…</div>
</header>
<main>
  <div class="right" style="align-content:start">
    <section class="card">
      <h2>Demo</h2>
      <div class="actions">
        <button id="start">Start demo<small>App, server, tunnel, plugin and simulator</small></button>
        <label class="check"><input type="checkbox" id="withSim" checked> open the simulator</label>
        <button id="trigger" class="primary">Trigger crash<small>12 empty-cart checkouts → Sentry</small></button>
        <button id="reset">Reset demo<small>Buggy release, close PRs, resolve the issue</small></button>
        <button id="simulator">Open simulator<small>If you closed its window</small></button>
        <button id="stop">Stop the demo<small>Also a stack started with pnpm demo:up</small></button>
      </div>
    </section>
    <section class="card">
      <h2>Processes</h2>
      <ul class="procs" id="procs"></ul>
      <div class="tunnel" id="tunnel"></div>
    </section>
  </div>
  <div class="right">
    <section class="card incident">
      <div>
        <h2>Incident</h2>
        <div id="incident" class="empty">Server not running.</div>
      </div>
      <div>
        <h2>Since the crash</h2>
        <div class="elapsed" id="elapsed">–</div>
        <ul class="timeline" id="timeline"></ul>
      </div>
    </section>
    <section class="card">
      <h2>Logs</h2>
      <div class="tabs" id="tabs"></div>
      <pre id="log"></pre>
    </section>
  </div>
</main>
<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const LABEL = { standby: "STANDBY", queued: "WAITING FOR AGENT", diagnosing: "DIAGNOSING",
  ready: "READY", undo_window: "UNDO WINDOW", merging: "MERGING", watching: "WATCHING",
  regressed: "ERRORS BACK", resolved: "RESOLVED", escalated: "ESCALATED", failed: "NEEDS A HUMAN" };
let logTab = "server";
let last = null;
let stickToBottom = true;

async function act(action, body = {}) {
  const res = await fetch("/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json", "x-demo-control": "1" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({}));
    banner(error || "Refused", "err");
  }
  refresh();
}
$("start").onclick = () => act("start", { simulator: $("withSim").checked });
$("trigger").onclick = () => act("trigger");
$("reset").onclick = () => {
  if (confirm("Reset the demo? This closes open fix PRs, and restarts the server if an incident is open.")) act("reset");
};
$("simulator").onclick = () => act("simulator");
$("stop").onclick = () => act("stop");
$("log").addEventListener("scroll", (e) => {
  const el = e.target;
  stickToBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
});

function banner(text, kind) {
  $("banner").textContent = text;
  $("banner").className = kind || "";
}

function seconds(ms) { return (ms / 1000).toFixed(1) + " s"; }

function slotText(name, slot) {
  if (!slot) return null;
  const p = slot.proposal;
  const parts = p ? ['<a target="_blank" href="' + esc(p.pullRequest.url) + '">#' +
    p.pullRequest.number + "</a>", esc(p.summary)] : [];
  parts.push(slot.status);
  if (p) parts.push("tests " + (p.tests.kind === "counted" ? p.tests.passed + "/" + p.tests.total : "passed"));
  if (slot.reason) parts.push(esc(slot.reason));
  return [name, parts.join(" · ")];
}

function incidentHtml(i) {
  const stage = i.stage;
  const under = stage.accepted ? stage.accepted.before : stage;
  const rows = [];
  if (under.rootCause) rows.push(["Root cause", esc(under.rootCause)]);
  for (const row of [slotText("Fix", under.fix), slotText("Revert", under.revert),
    slotText("Rollback", under.rollback)]) if (row) rows.push(row);
  if (stage.merged) rows.push(["Merged", esc(stage.merged.kind) + ' <a target="_blank" href="' +
    esc(stage.merged.proposal.pullRequest.url) + '">#' + stage.merged.proposal.pullRequest.number +
    "</a>" + (stage.eventsSinceMerge !== undefined ? " · " + stage.eventsSinceMerge + " errors since" : "")]);
  if (under.notice) rows.push(["Notice", esc(under.notice)]);
  if (i.runbook) rows.push(["Runbook", esc(i.runbook.title)]);
  if (stage.steps) rows.push(["Agent", stage.steps.map((st) =>
    (st.status === "done" ? "√ " : st.status === "failed" ? "× " : "… ") + esc(st.label)).join("<br>")]);
  rows.push(["Sentry", i.issues.map((issue) => '<a target="_blank" href="' + esc(issue.url) + '">' +
    esc(issue.issueId) + "</a> ×" + issue.events).join(", ")]);
  return '<div><div class="phase ' + stage.phase + '">' + (LABEL[stage.phase] || stage.phase) +
    '</div><div class="meta">' + esc(i.incidentId) + " · " + esc(i.severity) + " · " +
    esc(i.service) + "</div><dl>" + rows.map(([k, v]) => "<dt>" + k + "</dt><dd>" + v + "</dd>").join("") +
    "</dl></div>";
}

function render(s) {
  last = s;
  const running = Object.fromEntries(s.processes.map((p) => [p.name, p.state]));
  const serverUp = running.server === "running";
  if (s.busy) banner({ start: "Starting the demo…", stop: "Stopping…", reset: "Resetting the demo…",
    trigger: "Firing the crash…", simulator: "Opening the simulator…" }[s.busy] || s.busy, "busy");
  else if (s.lastAction) banner(s.lastAction.message, s.lastAction.ok ? "ok" : "err");
  else banner(serverUp ? "Demo is running." : "Demo is stopped.", "");

  $("start").disabled = !!s.busy;
  $("stop").disabled = !!s.busy;
  $("reset").disabled = !!s.busy;
  $("simulator").disabled = !!s.busy || running.plugin !== "running" || running.simulator === "running";
  $("trigger").disabled = !!s.busy || !serverUp;

  $("procs").innerHTML = s.processes.map((p) =>
    '<li><span class="dot ' + p.state + '"></span>' + esc(p.label) +
    '<span class="port">' + (p.port ? ":" + p.port : "") + " " +
    (p.state === "external" ? "in use" : p.state) + "</span></li>" +
    (p.state === "external" ? '<div class="note">Not started by the demo stack</div>' : "")).join("") +
    (s.owner ? '<li class="owner">Started by ' + esc(s.owner.by) + " (pid " + s.owner.pid + ")" +
      (s.owner.alive ? "" : ", which has exited") + "</li>" : "");
  $("tunnel").innerHTML = s.tunnel.url
    ? esc(s.tunnel.url) + (s.tunnel.webhookSet ? " · Sentry → here √" : " · pointing Sentry…")
    : "";

  const snap = s.snapshot;
  if (!snap) {
    $("incident").innerHTML = '<div class="empty">Server not running.</div>';
  } else if (snap.incidents.length === 0) {
    const recent = (snap.recent || [])[0];
    $("incident").innerHTML = '<div class="phase standby">STANDBY</div><div class="meta">' +
      esc((snap.services || []).join(", ")) + " · no open incident" +
      (recent ? " · last " + esc(recent.incidentId) + " " + esc(recent.stage.phase) : "") + "</div>";
  } else {
    $("incident").innerHTML = '<div class="board">' + snap.incidents.map(incidentHtml).join("") +
      "</div>";
  }

  const tl = s.timeline;
  const settled = tl.entries.some((e) => ["ready", "resolved", "escalated", "failed"].includes(e.label));
  const end = settled ? tl.entries[tl.entries.length - 1].afterMs : tl.triggeredAt ? s.now - tl.triggeredAt : null;
  $("elapsed").textContent = end === null ? "–" : seconds(end);
  $("timeline").innerHTML = tl.entries.map((e) =>
    "<li><span>" + esc(e.label === "crash triggered" ? e.label : (LABEL[e.label] || e.label).toLowerCase()) +
    '</span><span class="t">+' + seconds(e.afterMs) + "</span></li>").join("") ||
    '<li class="empty">Trigger a crash to time it.</li>';

  const tabs = [...s.processes.map((p) => p.name), "reset"];
  $("tabs").innerHTML = tabs.map((t) =>
    '<button data-tab="' + t + '" class="' + (t === logTab ? "on" : "") + '">' + t + "</button>").join("");
  for (const b of $("tabs").querySelectorAll("button")) b.onclick = () => { logTab = b.dataset.tab; stickToBottom = true; render(last); };
  const lines = logTab === "reset" ? s.resetLog : (s.processes.find((p) => p.name === logTab) || {}).log || [];
  const pre = $("log");
  pre.textContent = lines.join("\\n") || "(nothing yet)";
  if (stickToBottom) pre.scrollTop = pre.scrollHeight;
}

async function refresh() {
  try {
    render(await (await fetch("/api/status")).json());
  } catch {
    banner("Lost the control panel process.", "err");
  }
}
refresh();
setInterval(refresh, 1000);
</script>
</body>
</html>
`;
