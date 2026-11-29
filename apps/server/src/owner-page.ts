// The owner's page at GET /owner. It holds no secret itself: it asks for OWNER_SECRET, keeps it in
// memory for as long as the tab is open, and sends it as a bearer header to /owner/api/*. Device
// names are set with textContent, never parsed as HTML.

export const OWNER_PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
};

export const OWNER_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OnCall HUD · Devices</title>
<style>
  body { font: 15px/1.45 system-ui, sans-serif; max-width: 42rem; margin: 2rem auto; padding: 0 1rem; color: #111; }
  h1 { font-size: 1.3rem; } h2 { font-size: 1.05rem; margin-top: 2rem; }
  label { display: block; margin: .6rem 0 .2rem; }
  input { font: inherit; padding: .35rem .5rem; width: 100%; box-sizing: border-box; }
  input#code { text-transform: uppercase; letter-spacing: .15em; font-family: ui-monospace, monospace; }
  button { font: inherit; padding: .35rem .9rem; margin-top: .7rem; cursor: pointer; }
  table { border-collapse: collapse; width: 100%; } td, th { text-align: left; padding: .35rem .4rem; border-bottom: 1px solid #ddd; }
  #message { min-height: 1.4rem; margin-top: 1rem; } .error { color: #b00020; } .ok { color: #0a6b2b; }
  [hidden] { display: none; }
</style>
</head>
<body>
<h1>OnCall HUD · Devices</h1>
<form id="unlock">
  <label for="secret">Owner secret (OWNER_SECRET in the server's .env)</label>
  <input id="secret" type="password" autocomplete="current-password" required>
  <button>Unlock</button>
</form>
<div id="owner" hidden>
  <h2>Approve a pairing code</h2>
  <p>The glasses, or the phone page at <a href="/oncall">/oncall</a>, show a code such as K7QM-4XHT. Approve it only if you are looking at it on your own lens or phone.</p>
  <form id="approve">
    <label for="code">Code</label>
    <input id="code" autocomplete="off" required maxlength="12" placeholder="K7QM-4XHT">
    <label for="name">Name for the glasses or the phone, as Slack and GitHub will show it</label>
    <input id="name" autocomplete="off" required maxlength="40" placeholder="Rahul's G2">
    <button>Approve</button>
  </form>
  <h2>Paired devices</h2>
  <table>
    <thead><tr><th>Name</th><th>Paired</th><th>Last seen</th><th></th></tr></thead>
    <tbody id="devices"></tbody>
  </table>
</div>
<p id="message"></p>
<script>
  let secret = "";
  const $ = (id) => document.getElementById(id);
  const say = (text, kind) => { $("message").textContent = text; $("message").className = kind; };
  const when = (ms) => ms === null ? "never" : new Date(ms).toLocaleString();
  async function call(method, path, body) {
    const response = await fetch(path, {
      method,
      headers: { Authorization: "Bearer " + secret, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || ("the server answered " + response.status));
    return json;
  }
  async function refresh() {
    const { devices } = await call("GET", "/owner/api/devices");
    const rows = devices.map((device) => {
      const row = document.createElement("tr");
      for (const value of [device.name, when(device.pairedAt), device.connected ? "connected now" : when(device.lastSeenAt)]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      const cell = document.createElement("td");
      const revoke = document.createElement("button");
      revoke.textContent = "Revoke";
      revoke.onclick = async () => {
        if (!confirm("Revoke " + device.name + "? Its socket closes at once and it must pair again.")) return;
        try { await call("POST", "/owner/api/devices/" + encodeURIComponent(device.deviceId) + "/revoke"); say("Revoked " + device.name + ".", "ok"); await refresh(); }
        catch (error) { say(error.message, "error"); }
      };
      cell.append(revoke);
      row.append(cell);
      return row;
    });
    $("devices").replaceChildren(...rows);
    if (rows.length === 0) $("devices").innerHTML = "<tr><td colspan=4>No paired devices.</td></tr>";
  }
  $("unlock").onsubmit = async (event) => {
    event.preventDefault();
    secret = $("secret").value;
    try { await refresh(); $("unlock").hidden = true; $("owner").hidden = false; say("", ""); }
    catch (error) { secret = ""; say(error.message, "error"); }
  };
  $("approve").onsubmit = async (event) => {
    event.preventDefault();
    try {
      const { approved } = await call("POST", "/owner/api/pairings/approve", { code: $("code").value, name: $("name").value });
      say("Approved " + approved.code + " as " + approved.name + ". It connects within a few seconds.", "ok");
      $("code").value = "";
      setTimeout(() => refresh().catch(() => {}), 3000);
    } catch (error) { say(error.message, "error"); }
  };
  setInterval(() => { if (secret) refresh().catch(() => {}); }, 10000);
</script>
</body>
</html>
`;
