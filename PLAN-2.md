# OnCall HUD plan 2: more than one incident

> **Status: implemented.** Both apps run on this model and the old one is deleted (section 10). The `v2/` modules moved to the package root in the deleting commit, so `@oncall-hud/protocol` is the only import path and the files in section 0 are now `packages/protocol/src/<name>.ts`.

This is the design for a server that holds several incidents at once and a lens that moves between them. It is written for two implementers who start from it at the same time: one rewrites the server's incident service (`apps/server`), one rewrites the plugin's reducer and screens (`apps/plugin`). The model is already encoded and tested in `packages/protocol/src/v2/`. Where this document and that code disagree, the code is the contract and this document is the bug.

Read in this order: the model (sections 1 to 4), then your half: the server rules (section 6) or the lens (section 7). Sections 8 to 10 are the persistence format, the decisions and the cleanup after migration.

## 0. Where the code is

Import everything from `@oncall-hud/protocol/v2` (a subpath export in `packages/protocol/package.json`). The old model at `@oncall-hud/protocol` keeps working until both apps have moved; section 10 lists what is deleted then. Do not import old and new incident types into the same module.

| File | Holds |
| --- | --- |
| `v2/incident.ts` | zod schemas and types: `Incident`, `Stage` (one variant per phase), `Issue`, `AlertFacts`, `Proposal`, `TestRun`, the slots, `MergedChange`, `DeviceIdentity`; `severityOf`, `testsPassed`, `isOpen` |
| `v2/transition.ts` | `transition(incident, event)`, the per-incident machine; `IncidentEvent`; `takes(phase, type)`; `acceptedProposal`; `HOLD_TO_ACCEPT_MS`, `UNDO_WINDOW_MS` |
| `v2/accept.ts` | `acceptable(incident, kind)`: may this proposal be accepted now, and if not, the reason the lens shows |
| `v2/board.ts` | Functions over all incidents: `inbox`, `compareInbox`, `inboxTier`, `needsYou`, `agentsRunning`, `agentsToStart`, `mainMovedEvents`, `pendingWork`, `workKey`, `restoreAfterRestart`; the defaults `DEFAULT_MAX_AGENTS`, `DEFAULT_WATCH_MS`, `DEFAULT_WATCH_GRACE_MS` |
| `v2/grouping.ts` | `groupKey(alert)`, `normalizeFramePath` |
| `v2/messages.ts` | `ServerMessageSchema` (`BOARD`, `ERROR`), `ClientMessageSchema`, `parseServerMessage`, `parseClientMessage`, `commandEvent` |
| `v2/persist.ts` | `PersistedStateSchema`, `parsePersistedState`, `alertsToKeep` |
| `v2/__golden__/board.json` | A complete `BOARD` message with six incidents, in inbox order. Use it as the fixture for the plugin's screens and the server's snapshot tests. `UPDATE_GOLDEN=1 pnpm test` rewrites it. |
| `v2/test-fixtures.ts` | One sample incident per phase, the proposals and shas the tests use. Test-only; not exported. |

## 1. The model

### 1.1 One incident per suspect, not per alert

An incident is the unit the engineer decides on. It covers one or more Sentry issues (`issues`, at least one). The first issue is the one the agent diagnoses; the others are listed and counted.

- **A repeat of a known issue** (a regression alert, or a count from polling) updates that issue: `issue_seen` with the absolute event count and last-seen time. Counts never go down, so a repeated or reordered report is harmless. It never opens a second incident.
- **A new issue with the same group key** as an open incident joins it: `issue_joined`. The severity rises to P1 if the new issue is `fatal` or `error`. The card's title then says `· 2 errors`.
- **Anything else** opens a new incident, `queued`.
- **A repeat of an issue whose incident has closed** opens a new incident with `previousIncidentId` naming the closed one, so the agent and the post-mortem can see that the earlier fix did not hold.

### 1.2 The group key

`groupKey(alert)` is computed from what a Sentry `event_alert` actually carries (read `apps/server/fixtures/sentry-event-alert.json`):

```
suspect|<service>|<release>|<frame path>|<function>
suspect|checkout-api|checkout-api@2.14.3|/srv/checkout-api/src/checkout.ts|firstItemPromotion
```

- `service` is the Sentry project, from the event's API URL, as today.
- `release` is `event.release` (`checkout-api@2.14.3` in the fixture). The payload names no commit; the release is the deploy, and a deploy holds one set of commits, so the same release stands in for "the same commit".
- The frame is the innermost in-app frame (`in_app: true`) of the thrown exception. In the fixture that is `checkout.ts`, `firstItemPromotion`, above `priceCart` and the anonymous route handler in `app.ts`.
- The path is the frame's `filename` with only a URL scheme, backslashes, query and hash removed. It is not cut to a basename: within one release every host runs the same build, so full paths agree, and two files named `index.ts` must not merge.
- An anonymous function (`<anonymous>`, `?`) adds its line, because every closure in a file has that name. A named function does not, so two errors at different lines of `firstItemPromotion` group.
- `environment` is not in the key. The same code failing in staging and production is one bug with one fix.
- With no release or no in-app frame there is no suspect to share, and the key is `issue:<issueId>`: the alert is never grouped.

The server's webhook parser must add `environment` and `release` to what it extracts; `AlertFacts` is the type it produces (it replaces `Alert` and `StackFrame` in `apps/server/src/ports.ts`).

Grouping is a guess, and the design makes a wrong guess cheap. A wrongly grouped issue is listed on the card, and its errors count in the watch after the merge, so if the fix did not cover it the watch fails and the incident comes back (section 2.6).

### 1.3 Common fields and the stage

`Incident` is a set of common fields plus `stage`, a discriminated union on `stage.phase`. The common fields stay valid whatever happens: `incidentId`, `service`, `severity`, `repository` (owner/name of the repository the fix goes to), `groupKey`, `issues`, `errorRateSeries`, `openedAt`, `notionIncidentPageId?`, `runbook?`, `main?`, `previousIncidentId?`.

The runbook moved from the diagnosis to the incident: it is matched from the alert, not from the fix, and its steps can be checked in any open phase.

`main` is the main branch of `repository` as this incident last heard of it: `{ sha, mergedBy? }`. It is what makes "re-test after another merge" a pure function (section 2.4).

### 1.4 Proposals and slots

A **proposal** is one change on its own Draft PR with its own test result:

```ts
Proposal = {
  summary: string            // ≤ 42 chars: "Guard empty cart → return 400", "Revert 3f2a1c9 Add first-item promotion"
  pullRequest: { number, url, branch, status, headSha, detail? }   // no test numbers here
  tests: TestRun
  testedOn: sha              // the main commit the tests ran on
  appliedTweaks?: AppliedTweak[]   // fix only
}
```

There are three kinds: `fix` (the agent's change), `revert` (a revert of the commit the agent blamed, offered beside the fix) and `rollback` (a revert of what was merged, offered when errors continue after the merge).

Each proposal lives in a **slot** that says where it is. The slot, not the incident, is what is busy, so the revert can be accepted while the fix is being revised.

| Slot status | Meaning | Has a PR | Fix | Revert | Rollback |
| --- | --- | --- | --- | --- | --- |
| `preparing` | The server is making the revert: git revert, test command, push, Draft PR | no | | yes | yes |
| `tested` | Ready to accept if its tests passed | yes | yes | yes | yes |
| `revising` | The agent is applying the engineer's tweak; `proposal` is the version still on the PR | yes | yes | | |
| `retesting` | Main moved past `testedOn`; the branch is being brought up to main and tested again. `mergedBy` names the incident whose merge moved it | yes | yes | yes | yes |
| `failed` | Preparing or re-testing failed; `reason` says why. A failed fix keeps its PR and can be revised | fix: yes; others: only after a re-test | yes | yes | yes |

There is no `preparing` fix: a fix exists only once the agent has submitted one. The revert slot also carries the blamed `commit` (`{ sha, subject }`) in every status.

### 1.5 Test results

```ts
TestRun =
  | { kind: "counted";   command: string; passed: number; total: number }
  | { kind: "uncounted"; command: string }
```

A repository's policy file can name its own test command, and its `exit-code` reporting mode judges only whether the command exited 0. Such a run is `uncounted`: it passed and has no count. It is not `0 of 0`, which as a counted run means nothing ran and is refused. `testsPassed(tests)` is true for `uncounted` and for `counted` with `total > 0` and `passed === total`. `command` is the command as run (`npm test`, `make check`), at most 200 characters.

The fixer's rule that a submission must have more tests than before the edits cannot hold for an uncounted run. For that mode the server must rely on the other `checkSubmit` conditions (tests run after the last edit and passed, a non-test source file differs from main). That is a weaker gate and the card says so by naming the command instead of a count.

### 1.6 Who approved

`DeviceIdentity = { deviceId, name }`, the paired device and the name the owner gave it. Every client command has an optional `device`, which the server stamps from the socket's device token, replacing whatever the client sent. The `accept` and `reject` events carry it as `by`; it is stored on the undo window and merging stages, on the merged change (`acceptedBy`, which the resolved stage carries) and on the escalated stage (`by`). The Slack, Notion and merge-commit texts name it.

## 2. The per-incident machine

Every change to an incident goes through `transition(incident, event)`. It is pure: time arrives on events. It returns `{ ok: true, incident }` or an error that changes nothing:

- `illegal_transition` when the phase does not take the event, or the payload does not apply (an unknown issue, a runbook step out of range, a revision while one runs);
- `not_acceptable` with a lens-safe `reason` when an accept is refused (section 3).

`takes(phase, type)` says whether a phase takes an event type at all; the server uses it to tell "wrong phase" from "wrong payload" in its refusals.

### 2.1 Phases

```
queued ──agent_started──▶ diagnosing ──diagnosed──▶ ready ──accept──▶ undo_window ──elapsed──▶ merging ──merged──▶ watching ──watch_passed──▶ resolved
                              │                       │  ▲                │  │                     │  │                   │
                              └─agent_failed─▶ failed │  └──undo──────────┘  │                     │  └─merge_failed─▶ ready (notice)
                                                      │  ▲                   └─main_moved─▶ ready   └─main_moved─▶ ready
                                                      │  └─(slot events: revise, prepare, re-test)                       errors_continued
                                                      └─reject─▶ escalated (rejected)                                         │
                                                                                                                              ▼
            escalated (kept_after_regression) ◀──reject── regressed ──accept rollback──▶ undo_window ─▶ merging ──merged──▶ escalated (rolled_back)
```

| Phase | Stage fields | Why it exists |
| --- | --- | --- |
| `queued` | `queuedAt` | The agent limit is reached. The card says it waits for an agent, so the engineer knows nothing is wrong with it |
| `diagnosing` | `startedAt`, `steps` | An agent is running on the first issue. Renamed from `triaging` |
| `ready` | `rootCause` (≤ 38), `fix?`, `revert?` (at least one), `notice?` | Proposals exist. Accept availability is per slot |
| `undo_window` | `accepted`, `undoDeadline`, `by?` | The 3 s the server waits before it merges. `accepted` is `{ kind, before }`: the accepted kind and the whole stage to return to |
| `merging` | `accepted`, `by?` | The merge call is in flight |
| `watching` | `merged`, `watchUntil`, `eventsSinceMerge` | Merged; the server watches the error rate before declaring it resolved |
| `regressed` | `merged`, `rollback` (slot), `eventsSinceMerge`, `notice?` | Errors continued after the merge; the engineer chooses between rolling back and keeping it |
| `resolved` | `merged`, `resolvedAt` | Errors stopped for the watch |
| `escalated` | `reason`, `escalatedAt`, `by?`, `merged?`, `rollback?` | A person takes over: `rejected` (proposals rejected, every PR closed), `kept_after_regression` (errors continued, merge kept), `rolled_back` (errors continued, merge rolled back) |
| `failed` | `reason`, `failedAt` | The agent gave up with nothing to offer, or the only proposal was a revert and it failed |

`queued`, `diagnosing`, `ready`, `undo_window`, `merging`, `watching` and `regressed` are open (`OPEN_PHASES`, `isOpen`). The rest are closed and take no events.

### 2.2 Events, phase by phase

Events every open phase takes: `annotated` (`errorRateSeries?`, `notionIncidentPageId?`, `runbook?`), `issue_seen`, `issue_joined`, `runbook_step_checked`, `main_moved`.

| Phase | Event | Result | Why |
| --- | --- | --- | --- |
| queued | `agent_started {at}` | diagnosing, no steps | An agent slot came free (section 4.2) |
| diagnosing | `progress {step}` | replaces the step with the same id, else appends | As today |
| diagnosing | `diagnosed {rootCause, fix?, suspectCommit?}` | ready with `fix: tested` if a fix came, `revert: preparing` if a commit was blamed. Refused if neither | The agent may blame a commit without managing a fix; a revert is then the only offer |
| diagnosing | `agent_failed {reason, at}` | failed | Nothing to offer; a person is paged |
| ready | `revise_requested {instruction, via}` | fix `revising`, notice cleared. Only from a `tested` or `failed` fix | A failed re-test is fixed by asking the agent, so revising a failed fix is allowed |
| ready | `proposal_ready {proposal, value, at}` | fix revising → tested, the tweak appended to `appliedTweaks`; fix retesting → tested; revert preparing or retesting → tested | A revision, re-test or revert finished |
| ready, regressed | `proposal_recovered {proposal, value, notice?}` | the slot holding `value`'s PR becomes `tested` with `value` (settled against main, so a stale one re-tests), from any status that has that PR; `notice` replaces the stage's notice when given | The PR holds a commit the workshop recorded as tested before it pushed it, and the server stopped before saving the result (section 6.9) |
| ready | `proposal_failed {proposal, reason, at}` | fix revising → tested with the old version and notice `Revision failed: …`; fix retesting → failed (PR kept); revert preparing → failed; revert retesting → failed (PR kept). If no fix exists and the revert failed: failed | A failed revision leaves the PR at the old version, which stays acceptable, as today |
| ready | `accept {proposal, headSha, at, by?}` | undo_window, `undoDeadline = at + 3000` | Refused unless `acceptable` and `headSha` equals the slot's PR head (section 3) |
| ready | `reject {at, by?}` | escalated `rejected` | Closes every PR the incident holds |
| undo_window | `undo` | the stage before the accept, notice cleared | |
| undo_window | `undo_window_elapsed` | merging | The server's timer, as today |
| undo_window, merging | `proposal_ready`, `proposal_failed` | applied to the stage underneath; the accept stands | A revert finishing during the fix's undo window is there after an undo |
| undo_window, merging | `main_moved` | if the accepted proposal is no longer tested on the new main: back to the stage underneath, re-testing, notice `Main moved before the merge · re-testing`; otherwise stays | Never merge a proposal tested on an old main |
| merging | `merged {at, mergeSha, watchUntil}` | fix or revert: watching with `merged` (PR status `MERGED`, `acceptedBy`). Rollback: escalated `rolled_back` with both changes | `watchUntil` is ignored for a rollback |
| merging | `merge_failed {reason}` | the stage before the accept, with the reason as notice | As today's `execute_failed` |
| watching | `watch_progress {eventsSinceMerge}` | updates the count | |
| watching | `watch_passed {at}` | resolved | |
| watching | `errors_continued {at, eventsSinceMerge}` | regressed, rollback `preparing` | |
| regressed | `proposal_ready`, `proposal_failed` for `rollback` | as for the revert | |
| regressed | `accept` with `proposal: "rollback"` | undo_window, `accepted.kind: "rollback"` | Same hold, same undo |
| regressed | `reject {at, by?}` | escalated `kept_after_regression` | The engineer judges the merge right and the errors something else |
| regressed | `watch_progress` | updates the count | The server keeps counting while the engineer decides |

### 2.3 Revising

Only the fix can be revised; a revert is a revert. The revising slot keeps the previous proposal, which is still on the PR, so the card can show what is being changed. The revert, if tested, stays acceptable throughout.

### 2.4 Two fixes that touch the same code

When incident A merges, main moves. Every other open incident on the same repository with a proposal tested on the old main must test again before it can be accepted.

- The server calls `mainMovedEvents(incidents, { incidentId: A, repository, mergeSha })` and dispatches each returned `main_moved` event. A's own incident and incidents on other repositories are left out.
- `main_moved` records `incident.main` and turns every `tested` or `retesting` slot whose `testedOn` differs into `retesting` with `mergedBy: A`. `preparing` and `revising` slots are left alone.
- Whenever a slot becomes `tested` (a diagnosis, a revision, a revert, a re-test), the transition compares its `testedOn` with `incident.main.sha`, and if they differ it goes straight to `retesting`. So a proposal that was being made while main moved can never become acceptable on the old main.
- The card says why accept is unavailable: `Re-testing: INC-207 merged first` (section 3).
- A re-test that passes is `proposal_ready` with a new `headSha` and `testedOn`. One that fails (a conflict, a failing test) is `proposal_failed`: the PR stays, accept stays off, and the engineer can revise or reject.
- A push to main that no incident made has no `mergedBy`; the card says `Re-testing on the new main`. The server learns of it when it reads main before a merge (section 6.6).

### 2.5 The revert beside the fix

The fixer already shows the agent the latest commit that touched the crashing file (`latest_commit_touching_crash_file` in `apps/server/src/fixer/prompt.ts`). The agent's submission gains an optional `suspectCommit: { sha, subject }`. When present, the incident offers a second proposal: the server reverts that commit on a branch from main, runs the same test command, pushes and opens its own Draft PR. No agent runs for this.

The engineer chooses on the cockpit: the menu shows `FIX` and `REVERT` instead of `ACCEPT`, and the right-hand panel shows the proposal under the cursor (section 7.4). The accept command names the proposal (`proposal: "fix" | "revert"`) and the PR head the lens showed. Whichever merges, the server closes the other PR with a note.

### 2.6 After the merge: the watch

"Resolved" no longer means "merged". After a fix or revert merges the incident is `watching` until `watchUntil`.

- `watchUntil = mergedAt + WATCH_MS` (default `DEFAULT_WATCH_MS`, 5 minutes).
- Events in the first `WATCH_GRACE_MS` (default `DEFAULT_WATCH_GRACE_MS`, 60 s) do not count: the merge is not deployed yet. The server reports them as `watch_progress` so the card can show them.
- Errors continue when, after the grace period, any of the incident's issues has a new event (from polling the issue, from `events-stats`, or a regression alert for one of its issues). The server then dispatches `errors_continued`. The threshold is one event; a configurable threshold is a later refinement.
- If the watch reaches `watchUntil` with no counted event, the server dispatches `watch_passed`, and only then posts "resolved" and writes the post-mortem.
- After `errors_continued` the incident is `regressed` and the server prepares a rollback: a revert of `merged.mergeSha` (the squash commit), tested like any proposal. The engineer accepts it with the same 2 s hold, or rejects to keep the merge. A merged rollback escalates as `rolled_back`: the original bug is back, and a person takes over rather than a second automatic attempt.

## 3. Accepting

`acceptable(incident, kind)` returns `{ ok: true, proposal }` or `{ ok: false, reason }`. The server refuses an accept for exactly this reason and the lens shows exactly this reason, so they cannot disagree. Reasons (`NOT_ACCEPTABLE`), all lens-safe and under the 414 px hint field:

| Situation | Reason |
| --- | --- |
| queued, diagnosing | `Nothing to accept yet` |
| undo window, merging; a fix or revert while regressed | `Already accepted` |
| closed | `This incident is closed` |
| rollback outside a regression, or while watching | `Nothing to roll back` |
| no such slot | `No fix for this incident`, `No revert for this incident` |
| preparing | `Still preparing and testing` |
| revising | `The fix is being revised` |
| re-testing | `Re-testing: INC-207 merged first`, or `Re-testing on the new main` |
| failed | `Failed: <reason>` |
| tested but not a full pass | `Not every test passed` |

The `accept` event also carries `headSha`. If the slot's PR head differs from the one the lens showed (a re-test or revision landed between the lens drawing and the hold ending), the accept is refused with `The PR changed since the lens showed it`. This is the old "merge only the tested commit" rule extended to the moment of the hold.

## 4. The board

### 4.1 Order

`inbox(incidents)` returns the open incidents in inbox order; `compareInbox` is the comparator. The server sends `BOARD.incidents` already in this order, and the plugin shows rows in the order received.

1. Tier (`inboxTier`), in this order:
   - `acting`: undo window or merging. The engineer just acted; it stays on top until it settles.
   - `decide`: something only the engineer can do: a ready incident with an acceptable proposal, a regressed incident, or a ready incident with nothing acceptable and nothing running (every slot failed: revise or reject).
   - `waiting`: a ready incident whose proposals are all busy (revising, re-testing, preparing).
   - `diagnosing`.
   - `queued`.
   - `watching`: nothing to do unless errors continue.
2. P1 before P2.
3. Higher peak of `errorRateSeries` first.
4. Older `openedAt` first.
5. `incidentId`, so the order is total and rows never swap on equal data.

`needsYou(incident)` is tier `decide`; the inbox title counts these.

### 4.2 The agent limit

At most `MAX_AGENTS` agents diagnose at once (server config, default `DEFAULT_MAX_AGENTS` = 2). After every change, and at boot, the server calls `agentsToStart(incidents, MAX_AGENTS)` and dispatches `agent_started` to each id it returns, most urgent first (same order as the inbox, so a P1 waits less than a P2). `agentsRunning` counts `diagnosing` incidents; `BOARD.agents` is `{ running, max }`.

Revisions are not counted and never wait. The engineer asked for one and is looking at the card; a revision waiting behind two diagnoses would be the worst place for a delay. Mechanical work (revert, rollback, re-test) runs no model and is not counted either.

### 4.3 Work that must be running

`pendingWork(incident)` lists what the server must have running for an incident in its current state: `diagnose`, `revise`, `prepare` (revert or rollback, with the sha to revert), `retest`, `undo_timer`, `merge`, `watch`. After every transition the server compares `pendingWork` before and after by `workKey`, starts what appeared and cancels what disappeared. At boot it starts all of it. This one rule replaces the per-phase effect timers in today's service and makes a restart the same code path as a transition.

One-shot side effects (Slack posts, Notion rows, closing PRs) are not work; they stay in the server's per-phase effect table (section 6.8).

## 5. Messages

### 5.1 Server to plugin

```ts
{ type: "BOARD", serverTime, services, agents: { running, max }, incidents: Incident[], recent: RecentIncident[] }
{ type: "ERROR", code, message, incidentId? }
```

`BOARD` replaces both `STANDBY` and `INCIDENT_UPDATE`. It is the whole truth: every open incident in inbox order, plus the last closed ones in `recent` (`{ incidentId, service, stage }`, where `stage` is the closed stage the incident ended in: resolved, escalated or failed, with its merged change, reason and time; `closedAt(stage)` gives the time; newest first, at most 10). The closed card and the recent list are drawn from it, so they are right even when the lens was not watching as the incident closed. An empty `incidents` is the standby status. The server sends it on connect, on `SYNC`, and after every change to any incident. The plugin replaces its copy each time and never merges partial updates.

The cost is size: a board with five incidents each holding a fix and a revert with full diffs (120 lines of 160 characters each) is roughly 200 KB. That crosses the internet to the phone, not Bluetooth to the glasses, and arrives a few times a minute at most. Deltas were rejected (section 9).

`ERROR` gains `incidentId` so the plugin shows a refusal on the card it belongs to and ignores it elsewhere.

### 5.2 Plugin to server

| Message | Fields | Becomes |
| --- | --- | --- |
| `SYNC` | | a fresh `BOARD` |
| `ACCEPT` | `incidentId`, `proposal: fix \| revert \| rollback`, `headSha`, `device?` | `accept` |
| `UNDO_ACCEPT` | `incidentId`, `device?` | `undo` |
| `REJECT` | `incidentId`, `device?` | `reject` |
| `TWEAK_TEXT` | `incidentId`, `instruction`, `device?` | `revise_requested` via `text` |
| `VOICE_TWEAK` | `incidentId`, `sampleRate`, `pcmBase64`, `device?` | `revise_requested` via `voice`, after transcription, as today |
| `RUNBOOK_STEP_CHECK` | `incidentId`, `stepIndex`, `checked`, `device?` | `runbook_step_checked` |

`commandEvent(command, at)` does the mapping for every command but `SYNC` and `VOICE_TWEAK`. `ACCEPT_FIX` and `REJECT_FIX` are gone: accept now names a proposal, and reject applies to a regression too.

### 5.3 Flows

New alert, nothing open:

1. `POST /webhooks/sentry` → signature check → parse to `AlertFacts` → `groupKey`.
2. No open incident covers the issue or the key → new incident `queued` (`queuedAt = openedAt = now`, `main` = the server's known main of the repository) → `BOARD`.
3. `agentsToStart` names it → `agent_started` → `diagnosing` → `pendingWork` starts `diagnose` → `progress` events → `BOARD` each time.
4. `diagnosed` with a fix and a commit → `ready`, fix tested, revert preparing → `pendingWork` starts `prepare revert` → `proposal_ready revert` → `BOARD`.

Accept and watch:

5. Plugin `ACCEPT {proposal: "fix", headSha}` → `accept` → `undo_window` → `undo_timer` work → `undo_window_elapsed` → `merging` → `merge` work.
6. The merge succeeds → `merged` → `watching`; the server closes the revert PR, posts "merged, watching" to Slack, and dispatches `mainMovedEvents` to the other incidents.
7. The other incidents' tested slots go `retesting` → `retest` work → `proposal_ready` with a new head → acceptable again.
8. `watch` work: `watch_progress` during the grace period, then `watch_passed` → `resolved` → "resolved" post and post-mortem.

Errors continue:

8'. `errors_continued` → `regressed`, rollback preparing → `prepare rollback` work → `proposal_ready rollback` → the card shows the rollback.
9'. `ACCEPT {proposal: "rollback"}` → undo window → merging → `merged` → `escalated rolled_back` → Slack page to the backup, Notion marked.

A second alert for the same suspect while the first is open: `groupKey` matches an open incident → `issue_joined` → `BOARD`. The lens shows it as a count; the card the engineer is on does not change (section 7.2).

## 6. Server rules

These are the rules the pure functions cannot enforce. The server implementer owns all of them.

### 6.1 Alert intake

For each parsed alert, in order: if an open incident's `issues` contains the issue id → `issue_seen` (events + 1, last seen = event time); else if an open incident has the same `groupKey` → `issue_joined`; else open a new incident. Store the `AlertFacts` for every issue of every open incident (they are persisted, section 8). A webhook for a closed incident's issue opens a new incident with `previousIncidentId`.

### 6.2 Config

`MAX_AGENTS` (default 2), `WATCH_MS` (default 300000), `WATCH_GRACE_MS` (default 60000). Use the protocol's defaults. Validate them at config load: integers, `MAX_AGENTS ≥ 1`, `WATCH_GRACE_MS < WATCH_MS`.

### 6.3 The agent

`diagnose` runs on `issues[0]`'s stored `AlertFacts`. The submission gains `suspectCommit?` and the fixer returns a `Proposal` with `tests` and `testedOn` (the main sha the workspace was cloned at). With an exit-code policy it returns `{ kind: "uncounted", command }`. `revise` returns a new fix proposal or throws. The fixer should bring the branch up to main before a revision so `testedOn` is current.

### 6.4 Mechanical work

`prepare` and `retest` run no model. `prepare`: clone at main, `git revert --no-edit <revertOf>`, run the repository's test command, push a branch, open a Draft PR. A revert that conflicts or fails its tests is `proposal_failed` with a one-line reason. `retest`: merge main into the PR branch (a merge commit, not a rebase, so the PR's history and review comments survive), run the test command, push; the pushed sha is the new `headSha`. Both run under the same environment stripping as the agent's test runs.

### 6.5 The undo window

As today: the server's timer from `undoDeadline`, cancelled by `pendingWork` when the stage leaves `undo_window`.

### 6.6 Merging, one at a time per repository

Merges on one repository are serialized with a mutex. Inside it, before calling GitHub, the server reads main's head. If it differs from the accepted proposal's `testedOn`, it does not merge: it dispatches `main_moved` with that sha (no `mergedBy`) to every open incident on the repository, which sends this one back to ready with its proposal re-testing. Otherwise it marks the PR ready and merges with the head sha, as today (`HeadMovedError` → `merge_failed`). After a successful merge it dispatches `merged`, then `mainMovedEvents`. An incident whose phase left `merging` while it waited for the mutex is not merged.

Before a `HeadMovedError` becomes `merge_failed`, the server compares the PR's head with the push it recorded for that branch (section 6.9). If the head is that push, it dispatches `merge_failed` and then `proposal_recovered` with the notice `PR got a tested update. Review it again.`: the engineer sees the version on the PR and accepts it with a new hold. Any other head is someone else's, and the refusal stands.

**`ACCEPT_MODE=ready`.** The server marks the PR ready for review and merges nothing; a person merges it on GitHub. The truthful state until then is `merging`: the engineer has accepted, the undo window is over, and the change is not on main. So the incident stays `merging` (the lens says `Merging PR #41…`), the server posts once to the incident's thread that the PR waits for a merge on GitHub, and every `MERGE_POLL_MS` (10 s), outside the mutex, it asks GitHub whether the PR merged. When it has, the server dispatches `merged` with GitHub's merge commit, as after its own merge: the watch starts then, and `mainMovedEvents` follow. A PR closed without a merge is `merge_failed` with `PR #41 was closed on GitHub without a merge`. A merge by someone else while it waits sends it back to re-test like any accepted proposal; the PR stays marked ready on GitHub. It was rejected to treat a PR marked ready as merged (the old behaviour): the lens said merged, the watch watched a change that was not deployed, and a rollback would have reverted a commit that was not on main.

### 6.7 The watch

`watch` work polls the incident's issues, or `events-stats` for them, once every few seconds, counts events after `mergedAt + WATCH_GRACE_MS`, and dispatches `watch_progress`, `errors_continued` or `watch_passed`. A regression alert for one of its issues after the grace period is `errors_continued` at once. Because `watchUntil` is absolute, a restarted watch whose time has passed decides immediately from the counts.

`eventsSinceMerge`, the number on the lens, is Sentry's count of the incident's events since the merge, the count the watch decides on. Alerts are never added to it: an alert's event is in Sentry's count once Sentry has ingested it, and the poller and the webhook report the same event. Until Sentry has counted them, the events alerts reported since the merge (one per event time) stand in, so the number is the larger of the two and never their sum.

### 6.8 One-shot effects on entering a phase

| Entering | Effects |
| --- | --- |
| queued | Slack triage post (it says "waiting for an agent" if the incident did not start at once); Notion incident row; runbook search → `annotated {runbook}`; the error series timer |
| ready (first time) | Slack ready ping, naming both proposals when there are two |
| watching | Close the unchosen proposal's PR with a note; Slack "merged, watching for N min" |
| regressed | Slack "errors continued after PR #N", mentioning the on-call |
| resolved | Slack resolved (incidents and status channels); Notion post-mortem, which now includes the watch result and `acceptedBy` when present |
| escalated | Close every PR still open; Slack message mentioning the backup; Notion needs-human with the reason |
| failed | As today |
| any closed phase | Release the fixer's workspaces; move the incident to `recent`; drop its stored alerts (`alertsToKeep`); close and delete every branch its attempts pushed; keep the chat message, post-mortem and needs-human mark as owed until done (section 6.9) |

### 6.9 Restart

At boot: `parsePersistedState`; for each open incident, the pushes it never took up (below); `restoreAfterRestart` on each incident; the owed effects are retried; what earlier attempts left on GitHub is closed; then `pendingWork` starts for each, then `agentsToStart`. `restoreAfterRestart` is the policy for work that was running:

| Stored phase | After restart | Why |
| --- | --- | --- |
| queued | unchanged | |
| diagnosing | queued, `queuedAt = openedAt` | The agent run is lost; the incident keeps its place in the queue |
| ready with a revising fix | the fix back to `tested` at the old version; notice `Restarted · revision lost · speak again`, unless the revision had already been pushed (below) | The agent run is lost; the PR still holds the old version |
| ready with preparing or re-testing slots | unchanged; the work restarts, unless a re-test had already been pushed (below) | Mechanical work can be redone from stored inputs |
| undo_window | the stage before the accept, notice `Restarted before the merge · accept again` | The timer is gone and the engineer may have looked away. Nothing merges without a live undo window |
| merging | unchanged; the `merge` work first asks GitHub whether the PR is already merged and, if so, dispatches `merged` with its merge sha | The merge call may have completed before the crash |
| watching, regressed | unchanged; the work restarts | |

Before restarting work the server reads main's head for each repository and dispatches `main_moved` to incidents whose `main` differs, so a push made while it was down is caught.

**The server and GitHub disagree when the process stops between a call to GitHub and the save of its result.** The rules that keep them agreeing:

- *Every push is recorded before it is made.* The workshop calls `beforePush({ branch, headSha, proposal? })` once the commit is made and its tests passed; the server writes a branch record (`branches` in the state file) and only then does the push go ahead. For a push to an open PR (a revision, a re-test), the record holds the proposal the slot would become, tweak included. `beforePush` throws when the work is no longer wanted (cancelled, the incident closed, the server stopping), and then nothing is pushed.
- *A tested push is taken up; anyone else's is not.* At boot, for each proposal whose branch has a record with a different head, the server reads the PR's head from GitHub. If it is the recorded commit, the server dispatches `proposal_recovered` with the recorded proposal: on the stage as stored when it takes it (so a recovered revision lands as it would have), else after `restoreAfterRestart`. The recorded sha is the commit the workshop made and tested, and git's sha covers the tree, the parents and the message, so nobody else's push can match it; a commit message alone is not trusted. Any other head is someone else's push and is never taken up, tested or merged: the accept is refused at the merge (section 6.6). If GitHub cannot be reached at boot, the record stays and the merge does the same check.
- *What an interrupted attempt created is closed, then the work runs again.* A record whose branch no proposal of an open incident holds (a diagnosis or revert cut off after it pushed or opened its PR, an unchosen PR the watch had not closed yet) is discarded at boot, before any work starts: every open PR from the branch is closed with a note and the branch is deleted. The repeated work then opens the only PR for its slot.
- *Closing an incident closes everything its attempts made.* Entering a closed phase discards every branch the incident holds or has a record of (the PRs closed with the rejection note, the merged ones only deleted). A record is dropped only once GitHub has done it, so a close the process did not outlive is finished at the next boot.
- *A close's effects are owed until done.* The last chat message (resolved, the page to the backup), the post-mortem and the needs-human mark are kept in the state file (`owed`) with the close, and dropped once done; the next boot retries what remains. A retried one may be done twice if the process stopped after the service did it and before the save.

## 7. The lens

### 7.1 What the platform gives

Six inputs reach the plugin: tap, double tap, scroll up, scroll down, hold start and hold end (`apps/plugin/src/input.ts`). There is no left or right swipe. A page has at most 8 text containers, one of which captures input; brightness is per container; the lens holds about 8 lines of 27 px (`docs/even-hub-notes.md`). Widths below were measured with `apps/plugin/src/text.ts`: a full line holds 544 px, the cockpit's right panel 250 px, the hint text 414 px before the clock.

### 7.2 Navigation

The plugin's local state gains `focus: incidentId | null` (the card shown), `inboxCursor: incidentId` and `seen: Set<incidentId>` (incidents that have appeared on the inbox screen).

- No open incidents: standby, as today.
- Exactly one open incident and no focus: focus it. This is today's behaviour: an alert on an empty board brings up its diagnosing card.
- Two or more open and no focus: the inbox.
- **A new alert never moves the focus.** With a card open, the board update changes only that card's own content and the title's count. Nothing the engineer is in the middle of (a hold, the undo window, the voice recording, the PR screen) is rebuilt or left. The count reads `+N` for the other open incidents, with ` NEW` added while any of them is not in `seen`.
- The focused incident's own changes do change its card, as today: diagnosing becomes the cockpit, the undo window becomes merging.
- The inbox cursor follows an incident id, not a row index, so a row inserted above it does not move the cursor to another incident. If the incident under the cursor closes, the cursor moves to the row now at that position.
- When the focused incident closes, its closed card stays until the engineer taps; then the inbox, or standby if nothing is open.
- Leaving a card discards its sub-screen state (cockpit cursor, PR page). Returning opens it fresh.

### 7.3 Gesture rules

1. **Double tap from a card's top screen goes to the inbox.** This is the one new binding. Sub-screens keep their double tap (voice, runbook and PR screens go back; the accept confirm opens the PR screen), so on every screen double tap still means one thing.
2. The cockpit's double tap used to open the runbook. The runbook stays reachable as the `RUNBOOK` menu item, which tap opens, so nothing that worked is lost; only the shortcut moves.
3. Passive cards (queued, diagnosing, merging, watching) had no bindings; tap and double tap both go to the inbox there. Holds and scrolls do nothing.
4. The undo screen is unchanged: tap or scroll undoes, holds are ignored, there is no way out but the 3 s ending. Its double tap stays an undo.
5. Holds only ever do two things: speak on the cockpit, accept on a confirm screen. The inbox ignores holds, so a hold that slips across a screen change never accepts anything.

### 7.4 Screens

Each mock-up is the whole lens: the title line, the rule, the body, and the hint line with the clock and connection mark. `▶` is the cursor; text between the rule and the hint is the body.

**Inbox** (new). Each incident is a row of two lines, so it can be told from the others without opening it: the first line says which incident it is and what it shows now, the second what broke. Each row is its own text container, so the row under the cursor is drawn at full brightness and the others at level 2; with title, input, rule and hint that is 7 of the 8 text containers. Three rows fit between the rule and the hint, with a few pixels between rows to keep each pair of lines together.

```
INBOX · 7 OPEN · 3 NEED YOU                               ▼ 4 below
────────────────────────────────────────────────────
▶ P1  INC-212 · checkout-api ×2                    Fix + revert √
           Empty cart reaches firstItemPromotion           61/min
   P1  INC-219 · orders-api                             Fix ready √
           Order total skips the gift card                12/min ▲
   P1  INC-213 · billing-worker                     Fix + revert √
           Retry charges twice on gateway timeout          9/min ▲
SCROLL move · TAP open                  14:05   WS √
```

| Input | Does |
| --- | --- |
| scroll up / down | moves the cursor |
| tap | opens the card under the cursor |
| double tap, hold | nothing |

The first line: the cursor, the severity, the incident id, the service and `×N` when the incident covers N Sentry issues, and the status at the right end. The second line, indented under the id: what broke, and the peak error rate at the right end.

What broke depends on what is known:

| Phase | Second line |
| --- | --- |
| queued, diagnosing | The alert: the error's title, then ` · ` and the culprit if the culprit fits whole: `RangeError: Invalid array length · POST /inventory/reserve`. A title too long for the line keeps its error class and its last whole words, which usually name what differs: `TypeError: …of null (reading 'zip')` |
| ready, and the undo window and merge of a fix or revert | The agent's one-line cause (`rootCause`, at most 38 characters) |
| watching, regressed, and the undo window and merge of a rollback | The summary of the change that was merged: `Guard empty cart → return 400`. The cause is not kept past the merge (section 2.1) |

What is cut first when a line is too long: on the first line the service (`checkout-api-eu-west…`), on the second the description (the culprit is dropped, then the title loses its middle, a cause or summary its end). The id, the `×N`, the severity, the status and the rate are never cut. Widths are measured with `apps/plugin/src/text.ts` against 532 px, the title line's budget; the status and the rate are placed at the right end with spaces, which the width table puts within a few pixels.

Status words, by phase and slot: `Fix ready √`, `Revert ready √`, `Fix + revert √`, `Revising fix`, `Preparing revert`, `Re-testing`, `Needs you ×` (every slot failed), `Undo 2 s`, `Merging`, `Diagnosing ▶`, `Waiting for agent`, `Watching 3:12`, `Errors back ×`, `Rollback ready √`. The widest is 155 px.

With more than three incidents the window scrolls with the cursor, one row at a time, as before: the cursor moves through the rows shown and the window moves when the cursor passes its first or last row; it never shows past the last incident. The title's right end says what is out of view: `▼ 4 below`, `▲ 1 above · ▼ 3 below`, `▲ 4 above`. The order and the title's counts are section 4.1's.

The count in a card's title (`+4 NEW`) also names the service of the most urgent incident the wearer has not yet seen on the inbox: `+2 NEW · inventory-api`. The name is cut first, and left out when fewer than 100 px would remain; the card's own title is never cut for it.

**Cockpit, one proposal.** Unchanged except the title count and the hint. The test badge depends on the test result:

```
[P1] checkout-api · INC-212 · 2 errors        +4 NEW
────────────────────────────────────────────────────
 ╭ sparkline 280×128 ╮    Empty cart reaches
 │                   │    firstItemPromotion
 │                   │    PR #41 · Tests 18/18 √
 ╰───────────────────╯    Guard empty cart →
peak 61/min ▲ · 13:59–14:05  return 400
▶ ACCEPT        VOICE        REJECT        RUNBOOK
HOLD speak · TAP open · 2×TAP inbox     14:05   WS √
```

The badge line for an uncounted run reads `PR #41 · Tests passed √` (214 px; counted is 193 px; the panel holds 250). The command is not on the cockpit, which has no room; it is on the accept confirm. A counted run that is not a full pass keeps today's `×`, but such a proposal is never `tested`.

| Input | Does |
| --- | --- |
| scroll up / down | moves the menu cursor |
| tap | opens the item: accept confirm, voice, reject confirm, runbook |
| double tap | inbox (was: runbook) |
| hold | voice, as today |

**Cockpit, fix and revert.** The menu shows `FIX` and `REVERT` in place of `ACCEPT`. The right-hand panel shows the proposal under the cursor; with the cursor on `VOICE`, `REJECT` or `RUNBOOK` it shows the fix, which is what voice revises. Changing the panel is a `textContainerUpgrade`, so the sparkline never blinks. With five items the gap between items shrinks from eight spaces to three; the widest line is 498 px.

Cursor on FIX:

```
[P1] checkout-api · INC-212 · 2 errors        +4 NEW
────────────────────────────────────────────────────
 ╭ sparkline ╮            Empty cart reaches
 │           │            firstItemPromotion
 │           │            Fix #41 · 18/18 √
 ╰───────────╯            Guard empty cart →
peak 61/min ▲ · 13:59–14:05  return 400
▶ FIX        REVERT        VOICE        REJECT        RUNBOOK
HOLD speak · TAP open · 2×TAP inbox     14:05   WS √
```

Cursor on REVERT:

```
     FIX   ▶ REVERT        VOICE        REJECT        RUNBOOK
...       (right panel)   Empty cart reaches
                          firstItemPromotion
                          Revert #42 · 17/17 √
                          Revert 3f2a1c9 Add
                          first-item promotion
```

The badge line names the kind and the PR (`Fix #41`, `Revert #42`, `Rollback #44`) followed by the test result: `18/18 √`, `passed √` for an uncounted run (`Revert #42 · passed √`, 200 px), or the slot status when it is not tested: `preparing…`, `revising…`, `re-testing…`, `failed ×`. With only a revert, the menu is `REVERT  REJECT  [RUNBOOK]`: no voice, because a revert is not revised.

Tap on `FIX` or `REVERT` opens the accept confirm for that proposal if `acceptable` says so. Otherwise the cockpit stays and the hint line shows the reason loudly, for example `× Re-testing: INC-207 merged first`. While a slot is re-testing and nothing else has happened, the hint shows `▲ Re-testing: INC-207 merged first` without a tap, so the reason accept is unavailable is on the card before the engineer asks.

**Accept confirm.** As today, for the proposal chosen. The title names the kind; the GitHub row names the test command and its result. The command is cut with `…` to leave room for the result (the action column is 436 px).

```
CONFIRM REVERT · PR #42 · checkout-api        +4
────────────────────────────────────────────────────
GitHub    Merge revert PR #42 · npm test 17/17 √
Slack     Post the fix to Slack
Notion    Write the INC-212 post-mortem after the watch

████████████████████▁▁▁▁▁▁▁▁▁▁
Holding… 1.4 s of 2.0 s
HOLD 2 s merge · 2×TAP PR · TAP back    14:06   WS √
```

For an uncounted run the GitHub row reads `Merge PR #41 · make check passed √` (333 px). The title is `CONFIRM MERGE · PR #41 · …` for the fix, `CONFIRM REVERT · …` for the revert, `CONFIRM ROLLBACK · …` for the rollback. The hold sends `ACCEPT { incidentId, proposal, headSha }` with the head of the proposal the screen shows. Gestures unchanged: hold accepts, double tap opens the PR screen, tap or scroll goes back.

If the proposal stops being acceptable while this screen is open (a re-test started), the plugin cancels a hold in progress, returns to the cockpit and shows the reason, as it does today when the socket drops during a hold.

**PR screen, voice, runbook, reject confirm.** Unchanged, apart from the title count. The reject confirm lists every PR it closes: `Close PR #41 and #42 with a rejection note`.

**Queued** (new). Passive. Same layout as diagnosing.

```
[P1] SENTRY ALERT · search-api                  +5
────────────────────────────────────────────────────
○ Waiting for a free agent
  2 of 2 agents busy: INC-210 cart-api, INC-215 c…
  Next in line

TimeoutError: query exceeded 5000 ms · GET /search
INC-216 · opened 14:02 · peak 3/min
Nothing to do · 2×TAP inbox             14:05   WS √
```

`Next in line` becomes `3rd in line` from the incident's position among queued incidents in `BOARD` order. Each busy agent is named by its incident's id and service, so the engineer knows what holds it; a long list is cut at the line's end.

**Diagnosing.** Unchanged apart from the title count, the hint `Claude is on it · 2×TAP inbox`, and the alert's line above the facts, as on the queued card and the inbox row. The steps keep four lines; older steps scroll off the top.

**Undo, merging.** Unchanged apart from the title count. The undo headline names the kind: `Merging revert PR #42 in 2…`, `Rolling back via PR #44 in 2…`. The merging detail line reads `Then: close PR #42 · watch for 5 min` instead of promising a post-mortem.

**Watching** (new). Passive. The sparkline keeps updating; the panel says what was merged and how long the watch has left.

```
WATCHING · INC-212 · checkout-api               +2
────────────────────────────────────────────────────
 ╭ sparkline ╮            Merged fix PR #41
 │           │            at 14:03
 │           │            3:12 left
 ╰───────────╯            No errors since
peak 61/min · 13:59–14:06    the merge
Nothing to do · 2×TAP inbox             14:06   WS √
```

During the grace period with events the last block reads `4 errors · not deployed yet?`; they do not count.

**Regressed** (new). Errors continued after the merge.

```
[P1] ERRORS BACK · INC-212 · checkout-api       +2
────────────────────────────────────────────────────
 ╭ sparkline ╮            Errors after the
 │           │            merge: 12
 │           │            Rollback #44 · 18/18 √
 ╰───────────╯            Revert of PR #41
peak 14/min ▲ · 14:04–14:10  on main
▶ ROLLBACK        KEEP
TAP open · SCROLL move · 2×TAP inbox    14:10   WS √
```

| Input | Does |
| --- | --- |
| scroll up / down | moves between ROLLBACK and KEEP |
| tap | ROLLBACK: the accept confirm for the rollback, if acceptable, else the reason in the hint. KEEP: the keep confirm |
| double tap | inbox |
| hold | nothing (no voice: the rollback is not revised) |

The rollback is one 2 s hold away, on the same confirm screen as every other accept, so the hold keeps meaning one thing. While the rollback is preparing, the badge line reads `Rollback #44 · preparing…`, and before it has a PR, `Rollback · preparing…`.

**Keep confirm** (new; the reject confirm for a regression).

```
KEEP MERGE · PR #41 · checkout-api
────────────────────────────────────────────────────
GitHub    Keep PR #41 on main, close rollback #44
Page      The backup on-call, for manual triage
Notion    Mark INC-212 escalated

TAP keep and page · SCROLL back         14:10   WS √
```

Gestures as the reject confirm: tap sends `REJECT`, scroll or double tap goes back.

**Closed cards.** The resolved card now says what the watch saw: `√ Fix PR #41 merged · no errors for 5 min`. A new rolled-back card, titled `ROLLED BACK · INC-212 · checkout-api`, reads `× Errors continued · PR #41 rolled back` and `Backup on-call paged`. The hint on every closed card is `TAP back`, which goes to the inbox or standby.

**Standby.** Unchanged; shown only when `BOARD.incidents` is empty.

### 7.5 What the plugin no longer does

- It no longer sorts: rows come in `BOARD` order.
- It no longer works out accept availability: it calls `acceptable` from the protocol.
- A restored snapshot is now a saved `BOARD`; the not-live rule is unchanged, and applies to every command.

## 8. Persistence

The state file (`.data/state.json` or `STATE_FILE`) is:

```json
{
  "version": 3,
  "nextIncidentNumber": 219,
  "incidents": [ /* open incidents exactly as last transitioned */ ],
  "alerts": [ /* AlertFacts for every issue of every open incident */ ],
  "recent": [ /* the last closed incidents, newest first, at most 10 */ ],
  "notes": [ /* per open incident: the root cause and its chat threads */ ],
  "closedIssues": [ /* { issueId, incidentId } of closed incidents, newest first, at most 200 */ ],
  "branches": [ /* every branch the workshop pushed, recorded before the push, until deleted */ ],
  "owed": [ /* chat messages, post-mortems and needs-human marks a close still owes */ ]
}
```

- Written after every transition, and after every branch record, atomically (write a temporary file, then rename), as `FileStateStore` does. A failed write is logged and does not stop the incident.
- `parsePersistedState` validates it: every incident open, every incident's first issue has a stored alert. A version 2 file (the first five fields) is read as version 3 with no notes, closed issues, branches or owed effects, so the counter and the open incidents survive the upgrade; a version 1 file (`{ nextIncidentNumber }`) is read with no incidents. An invalid file is logged and the server starts empty from `FIRST_INCIDENT_NUMBER`.
- Incidents are stored as transitioned, not restored; `restoreAfterRestart` runs on load (section 6.9).
- `notes` keeps what the incident does not carry: the agent's root cause, which the stage drops after the accept and the post-mortem needs, and the chat thread of each channel, so a restart continues the incident's own thread. `closedIssues` gives a repeat of a closed incident's issue its `previousIncidentId` after a restart.
- Not stored: timers, the fixer's checkouts, the error series cache, the alerts counted since a merge (Sentry's count replaces them at the next watch read).
- In fake mode the fake repository (main, branches, PR heads, PR numbers) is kept beside the state file as `<name>.fake-github.json`, so a fake-mode restart finds GitHub as it left it.

## 9. Decisions and the alternatives rejected

| Decision | Rejected | Why |
| --- | --- | --- |
| One incident per suspect, grouped by release, file and function | One incident per Sentry issue | Two issues thrown in the same function of the same deploy want one fix; two agents would write two conflicting PRs for one function |
| Full frame path in the key | Basename only | Within one release paths agree across hosts; basenames collide (`index.ts`) |
| No grouping without a release | Group by frame alone | Without a release the same function could hold an old bug and a new one |
| Stage nested under common fields | Today's flat union | An undo window must hold the stage to return to; nesting makes that a field, not a copy of every phase's fields |
| Busy state per proposal slot | Incident-level `revising` and `retesting` phases | The revert should stay acceptable while the fix is revised, and the fix and revert re-test independently |
| `retesting` as a stored slot status, set by `main_moved` | Deriving staleness from a board-level main sha | Explicit states give the card a reason to show and the server work to start, and keep the machine testable per incident |
| Accept names the proposal and its head sha | Accept names only the incident | With two proposals the accept must say which; the sha closes the gap between what the lens drew and what is merged |
| One `BOARD` message with everything | Per-incident updates or deltas | The plugin never has to merge state or detect a missed update; the size is acceptable on the phone's connection |
| Double tap to the inbox, runbook only via the menu | A hold or a new menu item for the inbox | Holds are reserved for speak and accept; a menu item would not exist on passive cards |
| No inbox with one incident | Always show the inbox | Today's single-incident flow stays exactly as it is |
| An inbox row of two lines, three to a page, naming the incident and what broke | One line per incident, six to a page, naming the service, status and rate (this section's first version) | Two incidents in one service read alike (`checkout-api ×2` above `checkout-api`, same status, same rate) until one is opened. A one-line row has no room for a cause beside the status: 38 characters of cause are about 400 px of the 532 |
| | Only the row under the cursor on two lines, the others on one | The rows jump at every scroll, and a glance still does not tell the others apart |
| | Columns as containers (cursor, id and service, cause, status), as the first version had | Brightness is per container, so the row under the cursor could not be brighter than the others; rows as containers give the cursor row full brightness |
| | Page-at-a-time scrolling | Section 7.3 fixes scroll as moving the cursor; jumping the window by a page would move rows the cursor did not leave |
| Before the diagnosis the alert's title first, the culprit after it if it fits whole | The culprit first, capped at part of the line | Culprits often share a prefix (`POST /checkout`, `POST /checkout/shipping`) and the cap cut them to stubs, leaving room for only the start of the title, which is the runtime's boilerplate (`TypeError: Cannot read properties of…`) |
| After the merge the merged change's summary | The alert's title | The engineer last saw the incident by its cause and its fix, and accepted the fix; the alert's title would be a third name for the same row. Keeping the cause itself past the merge needs it on the watching and regressed stages |
| `+N NEW · service` in a card's title | `+N NEW` alone; or a toast | The count said something arrived but not what; the name says whether to leave the card. A toast would cover the card the engineer is reading |
| New alerts are a count in the title | Auto-switching or a toast | The engineer may be mid-hold or mid-undo |
| Revisions do not count against the agent limit | Revisions wait for a slot | The engineer is waiting on the card for it |
| Watch, then resolve; a regression offers a rollback and then escalates | Resolve at merge; or retry automatically after a rollback | A merge is not a fix until errors stop; an automatic retry loop on a production regression is worse than a person |
| The rollback needs the same confirm and hold | A hold directly on the regressed card | Every merge goes through one confirm screen, so a hold on a card means only "speak" |
| Restart reopens the stage before an undo window | Resume the timer | The engineer may have looked away; never merge without a live undo window |
| Record every push before it is made, with the commit and the proposal it makes | Trust the PR's head after a restart; or tell our commits by their message or author | A head the server tested and pushed is adopted; a commit message or author anyone can write. The worst case of the record is a re-test, never a merge of something untested |
| Close and delete what an interrupted attempt left, then run the work again | Adopt a half-finished diagnosis | The agent's run is not resumable; one PR per slot is what the engineer and GitHub must agree on |
| `ACCEPT_MODE=ready` stays `merging` until GitHub merges the PR | Count marking ready as a merge; or escalate | The lens must not say merged for a change that is not on main, and the watch must start when it is |
| `uncounted` test result | `0/0` or a nullable count | `0/0` already means "nothing ran" and must stay refused |

## 10. After migration: what to delete

When both apps import only from `@oncall-hud/protocol/v2`, one commit deletes these exports. No re-exports or aliases stay behind.

- `src/incident.ts`: `PullRequestSchema`, `PullRequest`, `DiagnosisSchema`, `Diagnosis`, `IncidentSchema`, `Incident`, `Phase`, `IncidentIn`.
- `src/transition.ts`: the whole file (`transition`, `IncidentEvent`, `IncidentEventType`, `IncidentEventOf`, `TransitionResult`, `HOLD_TO_ACCEPT_MS`, `UNDO_WINDOW_MS`; the last two live on in `v2/transition.ts`) and `src/transition.test.ts`.
- `src/messages.ts`: `ServerMessageSchema`, `ServerMessage`, `ClientMessageSchema`, `ClientMessage`, `ParseResult`, `parseServerMessage`, `parseClientMessage`, and their cases in `src/messages.test.ts`.
- `src/index.ts`: the `./transition` line.

They stay, because v2 builds on them: `ProgressStepSchema`, `PullRequestStatusSchema`, `PullRequestDetailSchema`, `ChangedFileSchema`, `PR_DETAIL_MAX_LINES`, `PR_DETAIL_LINE_MAX_CHARS`, `MatchedRunbookSchema`, `TweakSourceSchema`, `AppliedTweakSchema`, the voice constants, `base64DecodedLength`, `PcmBase64Schema`, and everything in `glass.ts`, `hud-auth.ts`, `png.ts`, `sparkline.ts`.

Whether `v2/` then moves to the package root (and the `./v2` export becomes `.`) is the deleting commit's choice; do it in that commit or not at all.

## 11. Open points

- The watch threshold is one event after the grace period. A rate-based threshold (back under the pre-incident baseline) is better for noisy services and needs a baseline the series does not yet keep.
- A merge does not tell the server when it is deployed. The grace period stands in for that. A deploy signal (a GitHub deployment status, or a new Sentry release) would make the watch exact.
- `repository` is one configured repository today. When services map to their own repositories, `mainMovedEvents` already filters by it.
- The engineer cannot dismiss a queued or diagnosing incident from the lens. Reject could be extended to those phases if noise turns out to be common.
