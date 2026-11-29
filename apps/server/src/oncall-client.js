// The script of the phone page at /oncall. oncall-page.ts serves it inline, after a line that
// defines CONFIG. It pairs this browser as a device, keeps a socket on /ws/hud and draws the view
// the server computes at /api/oncall. It holds no rule about incidents: every button comes from
// that view, and text goes in with textContent, never as HTML.

const STORE_KEY = "oncall-hud.device";
const RECONNECT_MAX_MS = 15_000;

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- State -------------------------------------------------------------------------------

function loadPairing() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
    return stored && typeof stored.token === "string" && stored.device ? stored : null;
  } catch {
    return null;
  }
}

/** The device this browser was paired as, {token, device}, or null. */
let paired = loadPairing();
let socket = null;
/** The view came from the open socket's session, so its buttons may send. */
let live = false;
let view = null;
/** The server's clock minus this one's. */
let clockOffset = 0;
let requests = 0;
let reconnects = 0;
let pairingRun = 0;
/** The press on an accept button: {key, incidentId, kind, headSha, since, sent}. */
let hold = null;
/** The incident whose reject is asking to be confirmed. */
let confirming = null;
/** What was sent for an incident and not yet answered, by incident id. */
const waiting = new Map();
const drafts = new Map();
const openChanges = new Set();
let notice = null;
/** The incident the link named, until its card has been scrolled to. */
let wanted = hashIncident();

function hashIncident() {
  try {
    return decodeURIComponent(location.hash.slice(1)) || null;
  } catch {
    return null;
  }
}

function savePairing(value) {
  paired = value;
  try {
    if (value === null) localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, JSON.stringify(value));
  } catch {
    // Private browsing: the pairing lasts as long as the tab.
  }
}

function show(mode) {
  $("pair").hidden = mode !== "pair";
  $("board").hidden = mode !== "board";
}

function say(text, kind) {
  notice = { text, kind };
  drawNotice();
}

function quiet() {
  notice = null;
  drawNotice();
}

// --- Pairing -----------------------------------------------------------------------------

function pairFailed(run, text) {
  if (run !== pairingRun) return;
  $("pair-code").textContent = "";
  $("pair-status").textContent = text;
  $("pair-again").hidden = false;
}

async function pair(reason) {
  const run = ++pairingRun;
  show("pair");
  $("connection").textContent = "Not paired";
  $("connection").classList.add("offline");
  $("pair-reason").textContent = reason ?? "";
  $("pair-reason").hidden = reason === null;
  $("pair-code").textContent = "";
  $("pair-again").hidden = true;
  $("pair-status").textContent = "Asking the server for a code…";
  let started;
  try {
    const response = await fetch(CONFIG.pairStartPath, { method: "POST" });
    if (response.status === 429) {
      pairFailed(run, "Too many pairing attempts. Wait a minute, then get a new code.");
      return;
    }
    if (!response.ok) {
      pairFailed(run, `The server answered ${response.status}.`);
      return;
    }
    started = await response.json();
  } catch {
    pairFailed(run, "Cannot reach the server.");
    return;
  }
  if (run !== pairingRun) return;
  $("pair-code").textContent = `${started.code.slice(0, 4)}-${started.code.slice(4)}`;
  $("pair-status").textContent = "Waiting for the owner to approve this code…";
  while (run === pairingRun) {
    await sleep(started.pollMs);
    if (run !== pairingRun) return;
    let answer;
    try {
      const response = await fetch(CONFIG.pairClaimPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pairingId: started.pairingId }),
      });
      if (!response.ok) continue;
      answer = await response.json();
    } catch {
      continue;
    }
    if (run !== pairingRun) return;
    if (answer.status === "approved") {
      savePairing({ token: answer.token, device: answer.device });
      start();
      return;
    }
    if (answer.status === "expired") {
      pairFailed(run, "That code expired before it was approved.");
      return;
    }
  }
}

function unpair(reason) {
  savePairing(null);
  view = null;
  live = false;
  const open = socket;
  socket = null;
  open?.close();
  pair(reason);
}

// --- The socket and the view -------------------------------------------------------------

function start() {
  pairingRun += 1;
  show("board");
  draw();
  connect();
}

/** Why the server refuses this device's token, or null when it does not, or cannot be asked. */
async function tokenRefusal() {
  try {
    const response = await fetch(CONFIG.devicePath, {
      headers: { Authorization: `Bearer ${paired.token}` },
      cache: "no-store",
    });
    if (response.status !== 401) return null;
    const body = await response.json().catch(() => ({}));
    return body.error ?? "unknown_device";
  } catch {
    return null;
  }
}

function connect() {
  const scheme = location.protocol === "https:" ? "wss://" : "ws://";
  const ws = new WebSocket(`${scheme}${location.host}${CONFIG.socketPath}`, [
    CONFIG.protocol,
    `${CONFIG.tokenProtocolPrefix}${paired.token}`,
  ]);
  socket = ws;
  ws.onopen = () => {
    if (socket !== ws) return;
    reconnects = 0;
    drawConnection();
  };
  ws.onmessage = (event) => {
    if (socket !== ws) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type === "BOARD") refresh(ws);
    else if (message.type === "ERROR") refused(message);
  };
  ws.onclose = async (event) => {
    if (socket !== ws) return;
    socket = null;
    live = false;
    hold = null;
    confirming = null;
    waiting.clear();
    draw();
    if (event.code === CONFIG.revokedCloseCode) {
      unpair("The owner revoked this phone. Pair it again.");
      return;
    }
    // A refused upgrade looks like a lost network to the WebSocket API, so the token is asked about.
    const refusal = await tokenRefusal();
    if (socket !== null || paired === null) return;
    if (refusal !== null) {
      unpair(
        refusal === "device_revoked"
          ? "The owner revoked this phone. Pair it again."
          : "The server no longer knows this phone. Pair it again.",
      );
      return;
    }
    const wait = Math.min(RECONNECT_MAX_MS, 1000 * 2 ** reconnects);
    reconnects += 1;
    setTimeout(() => {
      if (socket === null && paired !== null) connect();
    }, wait);
  };
}

/** Fetches the view for the board the socket just announced. */
async function refresh(ws) {
  requests += 1;
  const request = requests;
  let next;
  try {
    const response = await fetch(CONFIG.viewPath, {
      headers: { Authorization: `Bearer ${paired.token}` },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(String(response.status));
    next = await response.json();
  } catch {
    // The socket is still open, so the server is there: ask again.
    setTimeout(() => {
      if (socket === ws && request === requests) refresh(ws);
    }, 1000);
    return;
  }
  if (socket !== ws || request !== requests) return;
  view = next;
  clockOffset = next.serverTime - Date.now();
  live = true;
  waiting.clear();
  settleHold();
  if (confirming !== null && !incidentOf(confirming)?.reject) confirming = null;
  draw();
}

function refused(message) {
  hold = null;
  if (message.incidentId === undefined) waiting.clear();
  else waiting.delete(message.incidentId);
  say(message.message, "error");
  draw();
}

/** Sends a command, but only while the view on the page is the open socket's. */
function send(message) {
  if (!live || socket === null || socket.readyState !== WebSocket.OPEN) {
    say("Not connected. Nothing was sent.", "error");
    return false;
  }
  socket.send(JSON.stringify(message));
  return true;
}

function incidentOf(incidentId) {
  return view?.incidents.find((incident) => incident.incidentId === incidentId);
}

// --- The hold that accepts ---------------------------------------------------------------

function startHold(key, incidentId, proposal) {
  if (!live || hold !== null) return;
  quiet();
  hold = {
    key,
    incidentId,
    kind: proposal.kind,
    headSha: proposal.accept.headSha,
    since: performance.now(),
    sent: false,
  };
  requestAnimationFrame(holdFrame);
}

function holdFrame() {
  if (hold === null || hold.sent) return;
  if (performance.now() - hold.since < CONFIG.holdMs) {
    paintHold();
    requestAnimationFrame(holdFrame);
    return;
  }
  const { incidentId, kind, headSha } = hold;
  if (send({ type: "ACCEPT", incidentId, proposal: kind, headSha })) hold.sent = true;
  else hold = null;
  paintHold();
}

function releaseHold() {
  if (hold === null || hold.sent) return;
  hold = null;
  say(
    `Released early. Nothing was sent. Hold for the full ${CONFIG.holdMs / 1000} seconds.`,
    "warn",
  );
  paintHold();
}

/** After a new view: a hold goes on only while the view still offers the head it started on. */
function settleHold() {
  if (hold === null) return;
  const offered = incidentOf(hold.incidentId)?.proposals.find(
    (proposal) => proposal.kind === hold.kind,
  )?.accept;
  if (!hold.sent && offered?.ok && offered.headSha === hold.headSha) return;
  if (!hold.sent) say("The proposal changed while you held. Nothing was sent.", "warn");
  hold = null;
}

function paintHold() {
  for (const button of document.querySelectorAll("[data-hold]")) {
    const mine = hold !== null && hold.key === button.dataset.hold;
    const held = !mine
      ? 0
      : hold.sent
        ? CONFIG.holdMs
        : Math.min(CONFIG.holdMs, performance.now() - hold.since);
    button.classList.toggle("holding", mine);
    button.querySelector(".fill").style.width = `${(held / CONFIG.holdMs) * 100}%`;
    button.querySelector(".label").textContent = !mine
      ? button.dataset.label
      : hold.sent
        ? "Accepted · waiting for the server…"
        : `Keep holding… ${(held / 1000).toFixed(1)} s of ${(CONFIG.holdMs / 1000).toFixed(1)} s`;
  }
}

window.addEventListener("pointerup", releaseHold);
window.addEventListener("pointercancel", releaseHold);
window.addEventListener("keyup", releaseHold);
window.addEventListener("blur", releaseHold);
window.addEventListener("pointermove", (event) => {
  if (hold === null || hold.sent) return;
  const under = document.elementFromPoint(event.clientX, event.clientY);
  if (under?.closest("[data-hold]")?.dataset.hold !== hold.key) releaseHold();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    releaseHold();
    return;
  }
  if (paired === null) return;
  // A phone may have frozen the page: reconnect now, or ask for the board again.
  if (socket === null) connect();
  else if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "SYNC" }));
});
window.addEventListener("hashchange", () => {
  wanted = hashIncident();
  scrollToWanted();
});

// --- Drawing -----------------------------------------------------------------------------

function drawConnection() {
  const name = paired?.device.name ?? "";
  $("connection").textContent = live
    ? `Connected as ${name}`
    : view === null
      ? `Connecting as ${name}…`
      : "Reconnecting… The buttons are off until the server answers.";
  $("connection").classList.toggle("offline", !live);
}

function drawNotice() {
  const bar = $("notice");
  bar.hidden = notice === null;
  bar.textContent = notice?.text ?? "";
  bar.className = notice === null ? "" : notice.kind;
}

function holdButton(incident, proposal) {
  const key = `${incident.incidentId}/${proposal.kind}`;
  const button = el("button", "hold");
  button.type = "button";
  button.disabled = !live;
  button.dataset.hold = key;
  button.dataset.label = proposal.accept.label;
  button.append(el("span", "fill"), el("span", "label", proposal.accept.label));
  const begin = (event) => {
    event.preventDefault();
    startHold(key, incident.incidentId, proposal);
  };
  button.addEventListener("pointerdown", (event) => {
    if (event.button === 0) begin(event);
  });
  button.addEventListener("keydown", (event) => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) begin(event);
  });
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  return button;
}

function changes(key, proposal) {
  const details = el("details", "changes");
  details.open = openChanges.has(key);
  details.addEventListener("toggle", () => {
    if (details.open) openChanges.add(key);
    else openChanges.delete(key);
  });
  const added = proposal.files.reduce((sum, file) => sum + file.additions, 0);
  const removed = proposal.files.reduce((sum, file) => sum + file.deletions, 0);
  const files = `${proposal.files.length} file${proposal.files.length === 1 ? "" : "s"}`;
  details.append(el("summary", null, `${files} · +${added} −${removed} · show the diff`));
  const diff = el("div", "diff");
  for (const line of proposal.diff) diff.append(el("div", line.kind, line.text || " "));
  if (proposal.omittedLines > 0) {
    diff.append(el("div", "hunk", `… ${proposal.omittedLines} more lines on GitHub`));
  }
  details.append(diff);
  return details;
}

function proposalBlock(incident, proposal) {
  const block = el("section", "proposal");
  const heading = el("h3", null, proposal.name);
  const pr = proposal.pullRequest;
  if (pr !== undefined) {
    heading.append(" · ");
    if (pr.url === undefined) heading.append(`PR #${pr.number}`);
    else {
      const link = el("a", null, `PR #${pr.number}`);
      link.href = pr.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      heading.append(link);
    }
  }
  block.append(heading);
  if (proposal.summary !== "") block.append(el("p", "summary", proposal.summary));
  if (proposal.tests !== undefined) block.append(el("p", "tests", proposal.tests));
  if (proposal.files.length > 0) {
    block.append(changes(`${incident.incidentId}/${proposal.kind}`, proposal));
  }
  block.append(
    proposal.accept.ok
      ? holdButton(incident, proposal)
      : el("p", "blocked", proposal.accept.reason),
  );
  return block;
}

function reviseForm(incident) {
  const id = incident.incidentId;
  const form = el("form", "revise");
  const input = el("input");
  input.type = "text";
  input.maxLength = 500;
  input.autocomplete = "off";
  input.enterKeyHint = "send";
  input.placeholder = "Ask Claude to change the fix";
  input.setAttribute("aria-label", "A change to ask Claude for");
  input.dataset.draft = id;
  input.value = drafts.get(id) ?? "";
  input.addEventListener("input", () => drafts.set(id, input.value));
  const button = el("button", null, "Ask");
  button.disabled = !live;
  form.append(input, button);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const instruction = input.value.trim();
    if (instruction === "") return;
    quiet();
    if (!send({ type: "TWEAK_TEXT", incidentId: id, instruction })) return;
    drafts.delete(id);
    waiting.set(id, "Sent to Claude…");
    draw();
  });
  return form;
}

function undoButton(incident) {
  const id = incident.incidentId;
  const button = el("button", "undo", "Undo");
  button.type = "button";
  button.disabled = !live || waiting.has(id);
  button.addEventListener("click", () => {
    quiet();
    if (!send({ type: "UNDO_ACCEPT", incidentId: id })) return;
    waiting.set(id, "Undo sent…");
    draw();
  });
  return button;
}

function rejectBlock(incident) {
  const id = incident.incidentId;
  const block = el("div", "reject");
  if (confirming !== id) {
    const open = el("button", "plain", incident.reject.label);
    open.type = "button";
    open.disabled = !live;
    open.addEventListener("click", () => {
      quiet();
      confirming = id;
      draw();
    });
    block.append(open);
    return block;
  }
  const confirm = el("button", "danger", incident.reject.label);
  confirm.type = "button";
  confirm.addEventListener("click", () => {
    confirming = null;
    if (send({ type: "REJECT", incidentId: id })) waiting.set(id, "Sent…");
    draw();
  });
  const back = el("button", "plain", "Back");
  back.type = "button";
  back.addEventListener("click", () => {
    confirming = null;
    draw();
  });
  block.append(el("p", "effect", incident.reject.effect), confirm, back);
  return block;
}

function rateChart(series) {
  const peak = Math.max(0, ...series);
  const chart = el("figure", "rate");
  const bars = el("div", "bars");
  for (const value of series) {
    const bar = el("span");
    bar.style.height = `${peak === 0 ? 0 : Math.max(4, (value / peak) * 100)}%`;
    bars.append(bar);
  }
  chart.append(bars, el("figcaption", null, `Errors per minute · peak ${Math.round(peak)}`));
  return chart;
}

const STEP_MARK = { done: "√", running: "…", failed: "×" };

function incidentCard(incident) {
  const id = incident.incidentId;
  const card = el("article", incident.needsYou ? "card needs-you" : "card");
  card.dataset.incident = id;
  card.append(el("h2", null, incident.title));
  const status = el("p", "status", incident.status);
  if (incident.undo !== undefined) {
    const clock = el("span");
    clock.dataset.undo = String(incident.undo.deadline);
    status.append(clock);
  }
  card.append(status);
  if (incident.notice !== undefined) card.append(el("p", "warn", incident.notice));
  for (const line of incident.lines) card.append(el("p", "line", line));
  if (incident.watchUntil !== undefined) {
    const clock = el("p", "line");
    clock.dataset.watch = String(incident.watchUntil);
    card.append(clock);
  }
  if (incident.steps.length > 0) {
    const steps = el("ul", "steps");
    for (const step of incident.steps) {
      steps.append(el("li", step.status, `${STEP_MARK[step.status] ?? ""} ${step.label}`));
    }
    card.append(steps);
  }
  if (incident.errorRateSeries.length > 0) card.append(rateChart(incident.errorRateSeries));
  for (const { label, url } of incident.links) {
    const link = el("a", "issue", label);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    card.append(link);
  }
  for (const proposal of incident.proposals) card.append(proposalBlock(incident, proposal));
  if (incident.canRevise) card.append(reviseForm(incident));
  if (incident.undo !== undefined) card.append(undoButton(incident));
  if (incident.reject !== undefined) card.append(rejectBlock(incident));
  if (waiting.has(id)) card.append(el("p", "waiting", waiting.get(id)));
  return card;
}

function paintClocks() {
  const now = Date.now() + clockOffset;
  for (const clock of document.querySelectorAll("[data-undo]")) {
    const seconds = Math.ceil((Number(clock.dataset.undo) - now) / 1000);
    clock.textContent = seconds > 0 ? ` in ${seconds}…` : "…";
  }
  for (const clock of document.querySelectorAll("[data-watch]")) {
    const seconds = Math.ceil((Number(clock.dataset.watch) - now) / 1000);
    clock.textContent =
      seconds > 0
        ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left of the watch`
        : "The watch is ending…";
  }
}

function scrollToWanted() {
  if (wanted === null) return;
  for (const card of document.querySelectorAll("[data-incident]")) {
    if (card.dataset.incident !== wanted) continue;
    card.scrollIntoView({ block: "start" });
    wanted = null;
    return;
  }
}

function draw() {
  drawConnection();
  drawNotice();
  const incidents = view?.incidents ?? [];
  const active = document.activeElement;
  const typing = active?.dataset?.draft;
  const caret = typing === undefined ? null : [active.selectionStart, active.selectionEnd];
  $("incidents").replaceChildren(...incidents.map(incidentCard));
  if (typing !== undefined) {
    for (const input of document.querySelectorAll("[data-draft]")) {
      if (input.dataset.draft !== typing) continue;
      input.focus({ preventScroll: true });
      input.setSelectionRange(caret[0], caret[1]);
    }
  }
  const services = view?.services ?? [];
  $("standby").hidden = view === null || incidents.length > 0;
  $("standby").textContent =
    services.length === 0 ? "All clear." : `All clear. Watching ${services.join(", ")}.`;
  const recent = view?.recent ?? [];
  $("recent-section").hidden = recent.length === 0;
  $("recent").replaceChildren(
    ...recent.map((closed) =>
      el("li", null, `${closed.incidentId} · ${closed.service} · ${closed.outcome}`),
    ),
  );
  const decisions = incidents.filter((incident) => incident.needsYou).length;
  document.title = decisions === 0 ? "OnCall HUD" : `(${decisions}) OnCall HUD`;
  paintHold();
  paintClocks();
  scrollToWanted();
}

setInterval(paintClocks, 250);
$("pair-again").addEventListener("click", () => pair(null));
if (paired === null) pair(null);
else start();
