# OnCall HUD — Autonomous Incident Remediation & Eyes-Up War-Room Commander for Even G2

> **Tagline:** When a Sentry alert fires while you're away from your desk, a Claude agent diagnoses the bug and drafts a tested fix — you see the root cause, sparkline, and 1-line patch on your glasses and **Accept, Voice-Tweak, or Reject** with your R1 ring.

---

## 1. Product Overview & Differentiation

### The Problem
Production outages never wait until you're sitting in front of three monitors. When an alert fires while an on-call engineer is commuting, walking, or grabbing groceries:
* Reading raw stack traces and 40 panicked Slack messages on a phone screen is slow and error-prone.
* Meanwhile, fully autonomous coding agents merging directly to production without human approval are too risky.

### The Core Innovation: Human-in-the-Loop Autonomous Remediation on Glass
OnCall HUD pairs an **autonomous Claude fix agent** with a **glanceable, safety-locked approval gate on Even G2**:
1. **Sentry** catches a live production crash and fires a webhook.
2. A **Claude coding agent** automatically inspects the stack trace, recent commits, and your **Notion Runbook**, identifies the root cause, writes a minimal patch, runs tests, and opens a **Draft PR** (never auto-merging).
3. Your **Even G2 glasses** display a crisp monochrome cockpit: a **288×144 greyscale error sparkline**, the **1-line root cause**, and the **1-line proposed fix + test status**.
4. With one hand on your **Even R1 ring**, you **Accept** (2-second safety hold → approves PR, posts to Slack/Telegram, writes Notion Post-Mortem), **Voice-Tweak** (speak a 3-second revision to Claude), or **Reject** (closes PR and pages backup).

### Differentiation vs. Existing Even Hub Apps
| Existing App | What It Does | What's Missing (OnCall HUD's Edge) |
| :--- | :--- | :--- |
| `TapBack` (DoraHacks) | Filters urgent keywords in Telegram chats | No Sentry/agent diagnosis, no code fixes, no Notion runbooks/post-mortems |
| `Dive` (Enterprise) | Static step-by-step physical SOP viewer | Not connected to live incidents, Slack/Discord, or autonomous AI remediation |
| `ServiceNow P1 PoC` | Read-only ticket poller | Read-only; zero agent diagnosis or writeback |
| **OnCall HUD** | **Autonomous Agent + G2 Human Approval Gate** | **Zero direct competitors on Even Hub or DoraHacks; genuine Read→Write across Claude + Slack/Discord/Telegram + Notion** |

---

## 2. Hackathon Track & Judging Alignment

* **Primary Track:** **04 · AI Assistants & Work** *(wide open)*
* **Secondary Track:** **01 · Messaging & News** *(genuine cross-track workflow)*
* **Optional Bonus:** **Best Telegram Integration (\$1,000)** *(if mirroring P1 incident alerts & interactive backup paging to Telegram alongside Slack/Discord)*
* **In-Scope Listed APIs (Core Integration):** **Claude** (autonomous root-cause & patch agent), **Notion** (Runbook lookup + auto-generated Incident Log & Post-Mortem), **Slack** and/or **Discord** / **Telegram** (war-room alerting, thread updates, backup paging, `#status-updates` broadcast)
* **Supporting Infrastructure:** **Sentry** (webhook alert trigger), **GitHub API** (reading offending file/commit, opening/updating/approving/closing Draft PRs), streaming STT (Deepgram Nova / Groq Whisper).

> **Track Compliance Note:** Because Sentry and GitHub are supporting tools rather than listed track apps, **Claude + Notion + Slack/Telegram** must remain the visible, primary Read→Write backbone of the demo and architecture.

### Rubric Mapping
| Criterion | Weight | How OnCall HUD Scores High |
| :--- | :---: | :--- |
| **Usefulness on G2** | 30% | Solves high-stress, hands-full on-call moments away from a laptop where seconds of MTTR matter. |
| **Read & Write** | 25% | Reads Sentry trace + Notion Runbook + Slack thread; writes real **PR approval/tweaks**, **Slack/Telegram war-room updates**, and a **complete Notion Post-Mortem** with 1 gesture or a 3-sec voice tweak. |
| **Technical Execution** | 20% | Real end-to-end crash → Sentry → Claude Agent → GitHub Draft PR → WebSocket G2 HUD → Slack + Notion writes; zero OAuth friction (uses clean bot/integration tokens!). |
| **UX for Display & Voice** | 15% | Monochrome green naturally evokes an ops cockpit; features a live **288×144 greyscale error sparkline** (Image Container), 1-line root cause, 1-line fix, and R1 safety hold. |
| **Business Potential & Safety** | 10% | Clear B2B DevOps/SRE market. **Best-in-class safety model:** Draft-PR-only agent, test verification badge, 2-second R1 hold + 3-second undo bar before any merge or `#status` post. |

---

## 3. Handling the Even Hub Foreground / Wake Limitation (Critical Design Detail)

Even Hub plugins are **foreground-only** on G2 — a closed plugin cannot receive push notifications or force-open the glasses display. OnCall HUD solves this with **two seamless real-world modes**:

1. **Mode A — Active On-Call Shift Mode (WebSocket Push — Zero Clicks):**
   * Beta/Published Even Hub builds stay alive while your **phone is locked in your pocket** (Even Hub QA tests 5-minute locked sessions; iOS `WKWebView` keeps WebSockets alive, Android auto-reconnects on wake).
   * During an on-call shift or post-deploy window, you leave OnCall HUD open on a calm, minimal standby screen (`ON-CALL · ALL GREEN · 0 ACTIVE`).
   * The instant Sentry fires and Claude finishes diagnosing + drafting the PR (~10–15s), the backend pushes over **WebSocket** and **immediately repaints the lenses** with the P1 Root-Cause + Fix card.
2. **Mode B — Closed-Plugin Handoff via Native Slack / Telegram Notification:**
   * If OnCall HUD is closed, the Even Realities host app **natively mirrors phone Slack / Telegram notifications** onto the G2 lenses.
   * Once the agent finishes, the backend posts a crisp Slack/Telegram ping:
     `🚨 P1 checkout-api: Claude root-caused + PR #412 ready (18/18 tests ✓) -> Open OnCall HUD`
   * You see the native alert flash on glass, open **OnCall HUD**, and the Accept / Voice-Tweak / Reject card is already loaded and waiting.

---

## 4. End-to-End User Flows

### Step 1: Sentry Alert → Autonomous Claude Diagnosis (~10–15s)
1. A live crash hits your service (e.g., `TypeError: Cannot read properties of undefined (reading 'price')` in `checkout.ts:84`).
2. **Sentry** fires a webhook to the OnCall HUD backend (`POST /webhooks/sentry`).
3. Backend immediately:
   * Posts an initial `🚨 P1 Detected — Claude agent triaging...` message to **Slack `#incidents`** (and/or **Telegram**).
   * Creates an active incident row in **Notion (`Incident Log`)**.
   * Launches the **Claude Remediation Agent** with tools to:
     1. Read the Sentry stack trace + recent commit diff (GitHub API).
     2. Search **Notion Runbooks** for matching failure signatures.
     3. Generate a minimal code patch + 1-line root cause + 1-line fix summary.
     4. Run verification tests (unit test / typecheck) and open **Draft PR `#412`** on GitHub.

### Step 2: Glanceable Review on Even G2 (576 × 288)
The backend pushes the diagnosis over WebSocket (and mirrors a 1-line ready ping to Slack/Telegram):
* **Left panel:** Live **288×144 greyscale error-rate sparkline** + error count (`42 err/m`).
* **Right panel:**
  * `CAUSE`: 1 concise line (`Null cart.items in v2.14.3 · checkout.ts:84`)
  * `FIX`: 1 concise line + test badge (`PR #412 · Tests 18/18 ✓: Guard empty cart -> 400`)
  * `ACTIONS`: `Accept` / `Voice Tweak` / `Reject` (plus scroll to view matched Notion Runbook steps).

### Step 3: Human-in-the-Loop Actions (3 Paths)
* **Path A — `[ACCEPT]` (2-Second Long-Press Safety Gate + 3-Second Undo Bar):**
  1. Approves & merges Draft **PR `#412`** (or marks Ready-for-Merge in safe demo mode).
  2. Posts to **Slack `#incidents`** & **`#status-updates`** (and/or Telegram):
     `✅ @om approved Claude fix (PR #412) via Even G2 — deploying.`
  3. Writes a complete, timestamped **Notion Post-Mortem** (Sentry link, root cause, PR diff link, MTTR, and prevention follow-up tasks).
* **Path B — `[VOICE]` (3-Second Voice Steering — Killer Demo Twist):**
  1. Hold R1 and speak: *"Also log a warning to Sentry before returning 400."*
  2. Claude updates **PR `#412`**, re-runs tests, and pushes the updated 1-line fix summary back to your glasses in ~5 seconds for final 1-tap approval.
* **Path C — `[REJECT]` (Single Tap + Confirm):**
  1. Closes Draft **PR `#412`** with rejection note.
  2. Posts to **Slack `#incidents`** / **Telegram**: `❌ @om rejected AI fix (PR #412) — paging @maya for manual triage.`
  3. Updates **Notion Incident Log** (`Status: Escalated`).

---

## 5. Even G2 UI & Interaction Design (576 × 288 Monochrome Green)

### Screen 1: Standby Watch Mode (While Phone Is Locked)
```text
┌──────────────────────────────────────────────────────────┐
│ ONCALL HUD · SHIFT ACTIVE                  19:14  [WS ✓] │
│ ──────────────────────────────────────────────────────── │
│  ● ALL SYSTEMS NOMINAL                                   │
│  Services: checkout-api, auth-api, worker (0 active)     │
│                                                          │
│  [TAP] Sync Status          [2×TAP] Exit On-Call Shift   │
└──────────────────────────────────────────────────────────┘
```

### Screen 2: Agent Diagnosing (Live Progress, ~10s)
```text
┌──────────────────────────────────────────────────────────┐
│ [P1] SENTRY ALERT · checkout-api            42 err/m ▲▲▲ │
│ ──────────────────────────────────────────────────────── │
│  ✓ Pulled stack trace (checkout.ts:84)                   │
│  ✓ Matched Notion Runbook #4 (Null Cart Guard)           │
│  ⟳ Claude drafting fix & running test suite...           │
│                                     [TAP: View Runbook]  │
└──────────────────────────────────────────────────────────┘
```

### Screen 3: Root Cause & Proposed Fix Approval Cockpit
```text
┌───────────────────────┬──────────────────────────────────┐
│ [P1] checkout-api     │ CAUSE: Null cart.items (v2.14.3) │
│ 42 err/m   ▲▲▲        │ FIX (PR #412 · Tests 18/18 ✓):   │
│    ▄█                 │ Guard empty cart -> return 400   │
│  ▄███  (288×144       │ ──────────────────────────────── │
│ ▁████   sparkline)    │ > [ACCEPT] Merge PR + Post Slack │
│ 19:00       19:15     │   [VOICE]  Ask / Tweak Fix       │
│                       │   [REJECT] Close PR + Page @maya │
└───────────────────────┴──────────────────────────────────┘
```

### Screen 4: Safety Hold + 3-Second Undo Confirmation
```text
┌──────────────────────────────────────────────────────────┐
│ CONFIRM DEPLOY · PR #412 (checkout-api)                  │
│ ──────────────────────────────────────────────────────── │
│ 1. GitHub -> Approve & Merge PR #412 (Tests 18/18 ✓)     │
│ 2. Slack  -> Post resolved update to #incidents & #status│
│ 3. Notion -> Write timestamped Post-Mortem (INC-204)     │
│ [HOLD R1 2s: EXECUTE (3s undo)]         [SWIPE: CANCEL]  │
└──────────────────────────────────────────────────────────┘
```

### Control Mapping (G2 Temple + Even R1 Ring)
| Gesture | Standby Screen | Approval Cockpit | Voice Tweak Mode | Safety Confirm |
| :--- | :--- | :--- | :--- | :--- |
| **Single Tap** | Force-refresh status | Trigger highlighted item (`Voice` / `Reject` / open `Accept` confirm) | Stop recording & send | Cancel immediately |
| **Scroll Up / Down** | Browse recent resolved incidents | Move cursor (`Accept` / `Voice` / `Reject` / `Runbook`) | — | Cancel immediately |
| **Long Press (Hold)** | Voice status query (*"Any deploys today?"*) | Hold-to-speak directly to Claude agent | Hold-to-talk revision | Hold 2s → Execute with 3s undo |
| **Double Tap** | Exit (`shutDownPageContainer(1)`) | Toggle full Notion Runbook checklist | Cancel voice input | Back to Cockpit |

---

## 6. System Architecture & Technical Stack

```text
┌───────────────────────────┐       BLE 5.2        ┌──────────────────────────────┐
│   Even Realities G2 + R1  │ ◄──────────────────► │  Even Hub Plugin (WebView)   │
│  576×288 Green Display    │  LVGL Containers +   │  Vite + TypeScript +         │
│  4-Mic 16kHz PCM          │  Sparkline Image +   │  @evenrealities/even_hub_sdk │
└───────────────────────────┘  R1 / Touch Events   └──────────────┬───────────────┘
                                                                  │ HTTPS + WSS (CORS-enabled)
                                                                  ▼
┌───────────────────────────┐    Sentry Webhook    ┌──────────────────────────────┐
│  Sample Target App +      │ ───────────────────► │  OnCall HUD Orchestrator     │
│  Sentry Project (Live!)   │                      │  Node.js (Fastify / Hono)    │
└───────────────────────────┘                      │  + WebSocket Push Hub        │
                                                   └────┬─────────┬──────────┬────┘
                      ┌─────────────────────────────────┘         │          └──────────────────────────┐
                      ▼                                           ▼                                     ▼
        ┌──────────────────────────┐                ┌──────────────────────────┐          ┌──────────────────────────┐
        │  Claude Remediation      │                │  Slack / Discord / TG    │          │  Notion & GitHub         │
        │  Agent + Voice STT       │                │ • #incidents war-room    │          │ • Notion Runbooks (Read) │
        │ • Tool-use diagnosis     │                │ • #status-updates brief  │          │ • Notion Post-Mortem     │
        │ • Minimal patch gen      │                │ • Native phone push      │          │   & Incident Log (Write) │
        │ • Voice tweak loop       │                │   handoff when closed    │          │ • GitHub Draft PR API    │
        │ • Deepgram Nova STT      │                │ • Backup @maya paging    │          │   + Test Runner          │
        └──────────────────────────┘                └──────────────────────────┘          └──────────────────────────┘
```

### Key Backend Endpoints & WebSocket Messages
* `POST /webhooks/sentry` — Validates Sentry webhook, creates incident record, triggers Claude agent pipeline, broadcasts progress states over WebSocket.
* `POST /api/demo/trigger-crash` — Hits a real buggy endpoint in your demo microservice so Sentry fires a genuine live alert on demand during judging!
* `WSS /ws/hud` —
  * **Server → Client:** `STANDBY`, `AGENT_PROGRESS`, `INCIDENT_READY` (includes base64 288×144 greyscale sparkline PNG/raw bytes, 1-line cause, 1-line fix, test status, runbook steps), `INCIDENT_RESOLVED`.
  * **Client → Server:** `ACCEPT_FIX`, `REJECT_FIX`, `VOICE_TWEAK` (16 kHz PCM stream), `RUNBOOK_STEP_CHECK`.

---

## 7. Even Hub SDK Constraints & Mitigations

1. **Zero OAuth Headaches (Fast 4-Day Build):** Slack Bot Token, Telegram Bot Token, Notion Integration Token, Claude API key, Sentry webhook secret, and GitHub PAT all live securely on the backend — zero browser OAuth friction inside the Even Hub WebView!
2. **Locked-Phone & WebSocket Resilience:**
   * Persist active incident state in `bridge.setLocalStorage` immediately on receipt so Android WebView cold-starts restore the approval card instantaneously.
   * Implement automatic WebSocket reconnect with exponential backoff + `GET /api/incidents/active` hydration on `FOREGROUND_ENTER_EVENT`.
   * Never tear down WebSockets on `FOREGROUND_EXIT_EVENT` (OS menu overlay); clean up only on `SYSTEM_EXIT_EVENT` / `ABNORMAL_EXIT_EVENT`.
3. **Greyscale Sparkline Rendering:** Generate the 288×144 monochrome sparkline PNG/raw 4-bit greyscale buffer on the backend (or offscreen canvas in WebView) and push via `updateImageRawData` only when error metrics tick or incident state transitions.
4. **Clean Exit:** Double-tap on Standby root page invokes `bridge.shutDownPageContainer(1)` per Even Hub QA rules.

---

## 8. Data Models

```ts
export interface IncidentDiagnosis {
  incidentId: string;           // e.g. "INC-204"
  service: string;              // e.g. "checkout-api"
  severity: "P1" | "P2";
  sentryIssueUrl: string;
  errorRateSeries: number[];    // last 15 mins -> rendered to 288x144 sparkline
  rootCauseOneLiner: string;    // max ~38 chars for glass
  proposedFixOneLiner: string;  // max ~42 chars for glass
  matchedRunbook?: {
    title: string;
    notionPageId: string;
    steps: string[];
  };
  pullRequest: {
    number: number;
    url: string;
    branch: string;
    testsPassed: number;
    testsTotal: number;
    status: "DRAFT" | "APPROVED" | "MERGED" | "CLOSED";
  };
  slackThreadTs?: string;
  notionIncidentPageId?: string;
}
```

---

## 9. 4-Day Build Plan (Nov 25 – Nov 29)

* **Day 1 (Nov 25–26): Demo Target App + Sentry + Claude Agent Loop**
  * Build a tiny real Express/Node demo app (`checkout-api`) with a reproducible crash endpoint + real test suite, wired to a real **Sentry free-tier project** and a **GitHub repo**.
  * Build the **Claude agent** backend: receives Sentry webhook → fetches file + Notion Runbook → generates patch → runs tests → opens real GitHub Draft PR.
* **Day 2 (Nov 26–27): Even Hub Plugin + Greyscale Sparkline + WebSocket Push**
  * Scaffold Even Hub plugin (`@evenrealities/even_hub_sdk` + simulator) with Standby, Diagnosing, Approval Cockpit, and Safety Confirm screens.
  * Build the 288×144 greyscale sparkline generator (`updateImageRawData`) and live WebSocket push.
* **Day 3 (Nov 28): Accept / Voice-Tweak / Reject + Slack/Telegram & Notion Writes**
  * Wire 2-second R1 safety hold + 3-second undo bar → GitHub PR merge/approve + Slack `#incidents`/`#status-updates` + Telegram alert mirror + auto-generated **Notion Post-Mortem**.
  * Wire G2 16 kHz PCM stream → Deepgram Nova → **Claude Voice-Tweak loop** (updates the live PR and refreshes the 1-line summary on glass!).
* **Day 4 (Nov 29): Polish & 3-Minute Demo Video**
  * Run full live test: trigger real crash → watch Sentry fire → watch Claude diagnose & open real PR → show sparkline + 1-line root cause + 1-line fix on Even Hub simulator → speak a 3-second voice tweak → hold R1 to Accept → show live merged PR, live Slack/Telegram thread, and finished Notion Post-Mortem!
  * Package repo, setup README, optional `.ehpk`, and submit to **Track 04 + Track 01** (and optionally **Best Telegram Integration**).

---

## 10. Optional Hackathon Bonus: Even Hub API Feature Requests
1. **Priority Push-to-Launch / Critical Alert Overlay API** for on-call & safety plugins (with explicit user opt-in) so P1 alerts can wake the lens even when the plugin isn't foregrounded.
2. **Haptic pulse trigger for Even R1 ring** on critical P1 alerts and safety-confirm completion.
3. **Dashboard status pill widget** showing live system health (`ALL GREEN` / `1 P1 ACTIVE`) on head-up tilt.
