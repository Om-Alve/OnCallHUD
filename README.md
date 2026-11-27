# OnCall HUD

**Demo video:** [On Call HUD, Even Realities Heads Up Hackathon](https://youtu.be/a02BT1VoLOs)

OnCall HUD turns a production crash into a reviewed fix that an on-call engineer approves from Even G2 glasses. A Sentry alert starts a Claude agent that finds the cause, edits the code, runs the tests and opens a GitHub Draft PR. The glasses show the error rate, the cause and the fix on one card, and the engineer accepts, revises by voice or rejects it with the ring.

From crash to merged PR:

1. A request crashes `checkout-api`, and the Sentry SDK in that app reports the error.
2. The OnCall HUD server learns of it by polling Sentry's issue list once a second, and again from Sentry's issue alert at `POST /webhooks/sentry` about 15 s later, whose signature it checks. Both go through one intake: an alert for an issue an open incident already covers counts one more event on it; a new issue thrown in the same function of the same release joins that incident; anything else opens a new incident.
3. The server posts a triage message in a Slack thread, adds a row to the Notion incident log and looks for a matching Notion runbook. At most `MAX_AGENTS` agents (default 2) diagnose at once; a further incident waits in the queue, most urgent first.
4. The Claude agent reads the stack trace and the repository, edits the code, adds a test, runs the suite and pushes a branch, and the server opens a Draft PR. If the agent names the commit that introduced the bug, the server also reverts that commit on a branch of its own, runs the suite and opens a second Draft PR, with no model.
5. The glasses show the incident's card, the cockpit: a sparkline of errors per minute from the Sentry stats API, a one-line cause, and the fix and the revert with their test results. With more than one incident open, a double tap leads to the inbox, which lists them by what needs the engineer first; a new alert only changes a count on the card being read.
6. Optionally, the engineer holds the ring and speaks a change. Deepgram transcribes it, the agent revises the same PR and reruns the tests, and the card updates.
7. The engineer picks the fix or the revert, opens the accept screen and holds for 2 seconds. A 3-second undo window follows. A double tap on the accept screen first opens the PR screen: the changed files and the diff, six lines at a time.
8. Merges on a repository run one at a time. The server checks that `main` has not moved past the commit the tests ran on, marks the PR ready for review, squash-merges it, closes the other proposal's PR and posts to Slack. Every other open incident whose proposals were tested on the old `main` re-tests them before they can be accepted.
9. The server then watches the incident's errors for `WATCH_MS` (default 5 minutes, the first `WATCH_GRACE_MS`, default 1 minute, not counted). If none come it resolves the incident and writes a Notion post-mortem. If errors continue it offers a rollback of the merge, with the same hold; a rollback, or keeping the merge, hands the incident to the backup on-call.

## What is real

These services are called for real when their credentials are set. Each one has a fake adapter that the tests and the no-credential mode use.

| Service | What the server does with it | Code |
| --- | --- | --- |
| Sentry | Polls the project's unresolved issues and reads the latest event of a new or regressed one, receives the issue alert webhook (HMAC-checked), reads errors per minute from `events-stats` for the sparkline and, for the watch, the count of errors since a time to the second from the Discover events endpoint, resolves open issues on `demo:reset` | `apps/server/src/sentry.ts`, `sentry-api.ts`, `sentry-poller.ts` |
| Claude | Runs the remediation agent through the Anthropic Messages API (`messages.create` with tools) | `apps/server/src/fixer/` |
| GitHub | Pushes the fix, revert and rollback branches and opens a Draft PR for each, merges `main` into a PR branch to re-test it, marks a PR ready and squash-merges it, or closes it with a note. Authenticates as a GitHub App installation with one-hour tokens, or with a personal token | `apps/server/src/github.ts` |
| Notion | Searches runbooks, writes the incident log row, marks it as needing a human, writes the post-mortem page | `apps/server/src/notion/` |
| Slack | Posts the triage message, then threads the ready, tweaked, merged-and-watching, errors-back, resolved and escalated messages under it. With one channel for incidents and status, each update is a plain reply in that thread; with two channels, the status updates are also posted at the top of the status channel | `apps/server/src/slack.ts` |
| Deepgram | Transcribes the voice tweak (pre-recorded API, model `nova-3` unless `DEEPGRAM_MODEL` says otherwise) | `apps/server/src/deepgram.ts` |

The glasses side runs on the Even Hub simulator 0.9.5, not on G2 hardware. Every screen, gesture and timing in this repository comes from the simulator. There is no Telegram or Discord adapter.

The board has run against the real services on 2026-11-27, driven on the simulator lens by `sim:live` and `sim:live-board` (see [Measured numbers](#measured-numbers) for the runs): one incident from the crash to resolved with a voice revision and the merge naming the paired glasses; the agent naming the commit that brought in the bug, its revert prepared, tested and accepted in place of the fix; two different crashes at once with one agent, the second waiting for it; one merged and the other re-tested on the new `main` and then accepted; the same crash again after the grace period, the watch seeing it in Sentry's counts, and the rollback tested and merged; the server stopped with an incident ready, and killed just after the agent pushed, then started again; and reject, with every PR closed and every branch the server pushed deleted. The live runs posted to one Slack channel used for both incidents and status, so the two-channel posting was not exercised. What did not run live is listed under [Simulator limits and what was not verified](#simulator-limits-and-what-was-not-verified).

## Safety model

This is what the code enforces, with the file that enforces it.

- The agent has five tools: `read_file`, `replace_in_file`, `write_file`, `run_tests` and `submit`. It has no shell tool and no network tool (`apps/server/src/fixer/agent.ts`).
- `submit` is refused in code unless the last `run_tests` came after the last edit, every test passed, the suite has more tests than before the edits (a revision may not have fewer), a non-test source file differs from `main`, the change stays within the repository's file and line limits if its policy file sets them, and the cause and fix lines fit their 38 and 42 character limits (`agent.ts`, `checkSubmit`).
- The agent may name the commit that introduced the bug, and the server then offers a revert of it beside the fix. The name is dropped unless the commit is on `main` and `git blame` of `main` credits it with a line the fix changes (for a fix that only adds lines, a line next to the addition); the oldest commit of the shallow clone, which blame credits with all older history, never counts (`apps/server/src/fixer/suspect.ts`). The agent sees the recent log and the blame of the lines around the crash in its prompt; it has no git tool.
- A revert, a rollback and a re-test after `main` moved run no model (`apps/server/src/fixer/claude-workshop.ts`). The server runs `git revert` of one commit, or merges `main` into the PR branch with a merge commit, then the policy's install and test commands in the same stripped environment as the agent's runs. The change must stay off the protected paths below and within the policy file's limits, and the suite must pass; a revert is not required to add a test. A conflict, a refused path or a failing suite gives one line on the lens and pushes nothing. The server pushes only to a new branch or to a PR branch still at the commit it last pushed (`--force-with-lease`), so it never overwrites someone else's push; an aborted call deletes or resets what it pushed and removes its checkout.
- The agent may not edit package manifests, lockfiles or package-manager config: `package.json`, `.npmrc`, the npm, pnpm, yarn and bun lockfiles, `go.mod`, `go.sum`, `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements*.txt`, `Pipfile`, `poetry.lock`, `uv.lock`, `Cargo.toml`, `Cargo.lock`, `Gemfile` and their locks (`apps/server/src/fixer/workspace.ts`). It also may not edit the policy file, any tracked file named as an argument of the install or test command (such as `run-tests.sh` in `["sh", "run-tests.sh"]`), or a path the policy file protects. The check applies to the path asked for and to the file a symlink there points to.
- The agent only ever opens a Draft PR. Nothing merges without the engineer's accept.
- Accept needs a 2-second hold on the accept screen. The plugin measures the hold, because only it sees the press and release. The server then owns a 3-second undo window: it holds the incident in `undo_window` and merges only when its own timer fires (`packages/protocol/src/transition.ts`, `apps/server/src/incident-service.ts`). A restart during the window returns the incident to the stage before the accept; nothing merges without a live window.
- Accept merges only the commit that was tested, on the `main` it was tested on. The workshop records the SHA it pushed after its last passing test run, and again after each revision or re-test (`headSha` on the pull request, `apps/server/src/fixer/claude-workshop.ts`), and the accept names the head the lens showed, so a proposal that changed since is refused. Merges on the repository run one at a time; before each the server reads `main`, and if it moved past the commit the tests ran on, it re-tests the proposal instead of merging (`apps/server/src/incident-service.ts`). Before marking the draft ready, the server checks that the PR's head is still that SHA, and it passes the SHA to GitHub's merge call, so GitHub refuses if the branch moved in between (`apps/server/src/github.ts`). Either refusal returns the incident to ready with "PR changed after tests ran. Review it again." on the lens; nothing is posted as resolved and no post-mortem is written. A push that lands between the check and the merge leaves the PR marked ready for review but unmerged. If the PR's head is a revision or re-test the server itself tested and pushed but never saved (it stopped in between), the lens shows that version instead, with "PR got a tested update. Review it again.", and it merges only after a new hold.
- The server and GitHub agree after the server stops at any moment (`apps/server/src/incident-service.ts`, PLAN-2.md section 6.9). Before every push the workshop reports the branch, the commit and, for a push to an open PR, the proposal it makes, and the server writes that to the state file before the push goes ahead. At the next start a PR whose head is a recorded commit is taken up as tested; one at any other commit is someone else's push and is never taken up, tested or merged. The record is the commit's sha, which nobody else's push can match, not its message. A branch or Draft PR that no open incident holds (a diagnosis or revert cut off after it pushed, a PR the server did not finish closing) is closed with a note and deleted at the next start, before the work runs again, so each proposal has one PR. The page to the backup, the resolved message, the post-mortem and the needs-human mark of a closing incident are kept in the state file until done; a close on GitHub or one of these that fails is tried again while the server runs, after 5 s and then twice as long each time up to 5 minutes, and at the next start. A retried one can be done twice. What a stop can still lose: a Slack message of an open incident (ready, tweaked, merged and watching, errors back, waiting for a merge), since the lens shows that state anyway; the Notion row of an incident whose creation answered after the stop, which the first later Notion write creates again, so the log can hold two rows for it; the agent's run, and a revision not yet pushed; and the checkouts of a killed process, left in the temp directory.
- Reject closes every PR the incident holds with a note, deletes every branch its attempts pushed, posts a Slack message that mentions the backup on-call handle (`BACKUP_HANDLE`), and marks the Notion incident as needing a human. The page is a Slack mention; nothing places a call.
- The alert, stack trace, file contents and commit messages go into the prompt inside tags labelled untrusted, and the system prompt tells the model not to follow instructions in them (`apps/server/src/fixer/prompt.ts`). This is an instruction to the model, not an enforced boundary.
- The test run is not sandboxed. The default `npm ci` runs with `--ignore-scripts`, and the install and test commands, the default ones or those a policy file names, run with environment variables stripped to `PATH`, `HOME`, `TMPDIR` and `LANG` plus `CI=1`, so no token or key reaches the code under test through its environment (`workspace.ts`, `sandboxEnv`). Files and the network are not isolated: the test process runs as the server's user and can read any file that user can, including the project's `.env` and other credential files on the host, and it can reach the network. That is acceptable only for a demo repository the operator controls, where every commit the agent tests is one the operator or the agent wrote.
- The repository being fixed may carry `.oncall-hud.json` at its root; see [The repository's policy file](#the-repositorys-policy-file) for what it can and cannot change.
- Every string the server sends, including the PR diff from the repository the agent wrote to, is mapped to glyphs the lens draws before it is shown (`packages/protocol/src/glass.ts`, `apps/plugin/src/lens-text.ts`). Diff lines keep their indentation, tabs become two spaces, and a glyph the lens cannot draw becomes `?`.
- Only paired glasses can drive or read an incident. Each pair holds its own device token: 32 random bytes the server issues once at pairing and keeps only as a SHA-256 hash in `.data/devices.json` (`DEVICES_FILE`), with the name the owner gave it, when it was paired and when it was last seen (`apps/server/src/devices.ts`). Unless a request presents a token of a paired, unrevoked device, `/ws/hud` answers the upgrade with 401 before it sends or reads a frame, and every `/api/*` route answers 401 with the reason (`missing_token`, `unknown_device` or `device_revoked`); the token's hash is compared with every device's in constant time (`apps/server/src/server.ts`). `/webhooks/sentry` keeps its own signature check and `/healthz` stays open. So the public tunnel address that `demo:up` gives Sentry does not let anyone accept, undo, reject, tweak, check a runbook step, read the incident or fire the demo crash.
- Pairing (`apps/server/src/pairing.ts`, `auth-routes.ts`): glasses without a token call `POST /pair/start` and get an 8-character code from an alphabet without `0 O 1 I L U`, valid for 10 minutes, and a pairing id only they know. They show the code and poll `POST /pair/claim` with the pairing id. The owner approves the code, typed, on `/owner` or with `pnpm --filter @oncall-hud/server pair <code> --name "Rahul's G2"`, both of which need `OWNER_SECRET` from the server's `.env`; the next poll creates the device and returns its token once, and the pairing is gone. A code is single-use, unique among those waiting, worth nothing unapproved, and alone cannot collect a token. One address may start 5 pairings a minute and at most 8 wait at once; after 10 wrong owner secrets in a minute an address gets 429 on the owner routes for the rest of the minute, even with the right one. Behind the tunnel every request has the tunnel's address, so these limits are shared there. The pairing routes answer with a code, a status or a token, never anything about incidents, and pairings in progress do not survive a restart. The server logs neither codes, tokens nor the owner secret.
- The owner's routes (`/owner/api/*`) take only `OWNER_SECRET` as a bearer header, and `/api` and `/ws/hud` never accept it. They approve a code, list the devices with their name, pairing time, last seen and open sockets, and revoke a device. A revoke closes that device's sockets at once with close code 4401, and its token is refused from then on; the glasses go back to the pairing screen with `× The owner revoked these glasses. Pair them again.` and forget their token and saved board. `/owner` is a page that holds no secret: it asks for `OWNER_SECRET`, keeps it in the tab's memory, sends it as a bearer header, and is served with a content security policy that allows only its own inline script and requests to the same server.
- How the glasses present their token: the browser WebSocket API cannot set headers, so the plugin offers it as a second WebSocket subprotocol (`oncall-hud`, `oncall-hud-token.<token>`) and the server answers with `oncall-hud` alone, never echoing the token. HTTP requests carry `Authorization: Bearer <token>`. Neither puts the token in a URL, so it stays out of the request lines the tunnel and proxies log, and no server error message includes it. The trade-off: a subprotocol header is not meant for secrets, and a proxy that logs request headers would record it, where a query parameter would have been simpler but lands in every access log. The plugin keeps its token in the bridge's storage and the WebView's `localStorage`, with the server's origin; nothing secret is compiled into the build (`packages/protocol/src/hud-auth.ts`, `apps/plugin/src/persist.ts`). A relaunched plugin with a stored token connects without pairing; when the socket closes, it asks `GET /api/device` whether the token still holds, because a refused upgrade looks like a lost network to the WebSocket API.
- Who approved: the server stamps every command with the identity of the device whose socket sent it, replacing any the client claims. An accept carries it through the undo window and the merge to the merged change (`acceptedBy`), a reject to the escalation, and the Slack messages (`approved the fix … from Rahul's G2`), the Notion post-mortem and incident log, and the squash commit's message on GitHub (`Approved on OnCall HUD from Rahul's G2 (device dev_…).`) name it.
- What the token does not protect: it identifies a pair of glasses by the name the owner gave them, not the person wearing them. The 2-second hold is measured by the plugin; the server cannot verify that a hold happened, only that `ACCEPT` arrived over a socket a paired device opened. The 3-second undo window is the server's own timer.
- CORS on `/api/*` allows `GET` and `POST` with the `Authorization` header from any origin. The phone WebView's origin cannot be known without hardware, so the origin stays open; no browser attaches the bearer token by itself, so a page on another site gains nothing from it. `/pair/*` allows `POST` with `Content-Type` from any origin for the same reason; `/owner/api/*` sends no CORS headers, so only the server's own page can read its answers.
- Every incident change goes through one pure function, `transition(incident, event)`. A command that the current phase does not accept returns an error and changes nothing (`packages/protocol/src/transition.ts`).
- The plugin sends no command other than `SYNC` unless its socket is open and it holds a board the server sent in this session. A board restored from storage after a restart is shown, marked `Saved HH:MM`, and the wearer can move through its inbox and cards, but accept, reject, undo, runbook checks and voice are refused until the server confirms it (`apps/plugin/src/reduce.ts`).

### The repository's policy file

`.oncall-hud.json` at the root of the fixed repository tells the agent how to work there (`apps/server/src/fixer/repo-policy.ts`). `demo/checkout-api/.oncall-hud.json` is an example:

```json
{
  "install": { "command": ["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], "timeoutSeconds": 120 },
  "test": { "command": ["npm", "test"], "report": "tap", "timeoutSeconds": 60 },
  "protectedPaths": ["src/instrument.ts", "tsconfig.json", ".github"],
  "limits": { "maxFiles": 4, "maxLines": 80 }
}
```

- Where it is read from: the base branch (`main`) as the remote holds it at clone time (`refs/remotes/origin/main`), never the working copy. A revision or re-test that clones the PR branch again reads it from `main` again, and one that reuses a kept checkout fetches `main` and reads it again first, so neither the agent nor a commit on the fix branch can change the rules for its own run (`workspace.ts`, `readPolicy`).
- Without the file, the rules are the ones above: `npm ci --ignore-scripts --no-audit --no-fund --prefer-offline`, then `npm test` read as TAP, no extra protected paths, no size limit.
- A malformed file fails the incident; nothing falls back to npm. Invalid JSON, an unknown key, a missing or out-of-range field, a file larger than 64 KiB, or a symlink or directory in its place each give one line naming the problem, such as `.oncall-hud.json on main is invalid: test.report: Invalid option: ...`, which the lens shows on the failed screen.
- What it can set: the install command, or none when `install` is left out, with a time limit of at most 900 s; the test command with a time limit of at most 600 s; how to read the test count from the output (`report`); extra paths the agent may not edit, as globs relative to the root where a directory protects everything under it; and the most files and added plus removed lines the whole change, tests included, may have. Commands are argument lists run without a shell.
- What it cannot change: the five tools, the stripped environment, the path rules above, the other `submit` rules, the agent's turn limit and time budget, the Draft PR, the hold and the undo window. No field can unprotect a file or give the agent a tool.
- The commands it names run unsandboxed as the server's user, like the test run. Whoever can push to `main` of the repository can therefore run any program on the server host the next time an alert fires. Point the server only at a repository whose `main` you trust as much as the server's own code.
- How `report` counts: `tap` reads the `# tests` and `# pass` lines node:test prints; `unittest` reads Python's `Ran N tests` line and the `OK` or `FAILED (...)` line after it, counting errors as failures; `go-test` counts each `--- PASS`, `--- FAIL` and `--- SKIP` line of `go test -v`, subtests included; `vitest` reads its final `Tests` line. A skipped test counts as not passed, so a suite with skips cannot be submitted, as with node:test. Output a parser cannot count fails the run. These four were checked against the real runners on this machine (Python 3.15, Go 1.27, vitest 5.1); jest and pytest were not, so use `exit-code` for them.
- `exit-code` is the fallback for a runner the server cannot count: the run passes when the command exits 0. The server then cannot know whether the suite grew, so a diagnosis must instead change or add a test file, and a revision is not checked for removed tests. The PR body says the run gave no count; the cockpit shows `Tests passed √` (or `passed √` beside a revert) instead of a count, and the accept screen names the command.
- Files the test run writes into the checkout and the repository does not ignore, such as `__pycache__/` without a `.gitignore` entry, count as changed files and are committed with the fix.

## Measured numbers

The live numbers come from runs against real Sentry, Claude, GitHub, Slack, Notion and Deepgram. The **board series** of 2026-11-27 is the only one measured on the board; every older series was measured on the single-incident server it replaced (one incident at a time, a fix with no revert beside it, resolved at the merge with no watch), and its rows are kept as they were. Each row names the runs it came from:

- **Board series**: ten live runs on 2026-11-27 (INC-204 to INC-217, PRs #53 to #77), each after `pnpm demo:reset` on a fresh `pnpm demo:up`, on the board server with the Sentry poller on and one Slack channel. Six `pnpm sim:live` runs: the first stopped on a fault in the script (fixed) and is not in the table; then one accepting the fix after a voice revision with the default 5-minute watch; one accepting the revert (`--accept-revert --skip-voice`, `WATCH_MS` 2 min); two `--restart` runs with a voice revision (the first stopped at a check of the offline mark, which was then dropped; the second passed); and one `--reject` with the server killed just after the agent's push. Four `pnpm sim:live-board` runs with `MAX_AGENTS=1`, `WATCH_MS=300000` and `WATCH_GRACE_MS=30000`: the first never queued the second incident and is not in the table; the second exposed the watch missing errors (fixed); the third stopped at a check of the last screen (fixed) after the rollback had merged; the fourth passed. Times on the lens come from polling the simulator's console every 0.5 s. The voice audio was speech synthesized with `say` and sent by the rig, so the revision is timed from when the rig sent it, which is when the plugin sends it after the ring's release. Server times are from the server's log, stamped as each line arrived. With two to eight values a row gives no typical value; read it as the values it lists.
- **Final series**: `pnpm sim:live` run from `main` on 2026-11-26, three accept runs and one `--reject` run, driven on the simulator lens. The voice audio in these runs was speech synthesized on the Mac with `say`, not a person at a microphone. Read from the console; not in this repository.
- **run1.log**: one run on 2026-11-25 whose log is kept outside version control (`artifacts/live/run1.log`, git-ignored).
- **Poll series**: six runs of `pnpm demo:up` and the crash trigger on 2026-11-27, three with `SENTRY_POLL` on and three with it off, `pnpm demo:reset` and a fresh stack before each. The clock starts when the trigger request is sent and stops when `/api/incidents/active` first shows the incident. Each run posted to Slack and opened a Draft PR.
- **Earlier console runs**: live runs on 2026-11-25 and 2026-11-26 before the final series, read from the console and not kept.

| What | Measured | Runs |
| --- | --- | --- |
| Crash to incident opened by the poller, one crash | 7.2, 8.3, 7.3, 6.6 and 7.6 s (INC-205, 206, 215, 216, 217) | Board series, five `sim:live` runs |
| Crash to incident opened by the poller, two crashes 2 s apart | first 7.5, 8.2 and 7.9 s; second about 7.8, 8.7 and 7.9 s after its own trigger (INC-209 to 214) | Board series, three `sim:live-board` runs |
| Crash to Sentry's alert at the webhook, one crash (each time the poller had opened the incident and the alert counted as a repeat) | 24.5, 17.6, 19.1 and 17.7 s | Board series, four `sim:live` runs with stamped logs |
| Crash to the cockpit on the lens, with a real Draft PR and the sparkline | 20.0, 21.5, 21.0 and 21.5 s (PRs #54, #56, #72, #74) | Board series, four `sim:live` runs; the `--reject` run with the kill took 41.6 s and is left out |
| Incident opened to the Draft PR (the agent's run, the push and the PR) | 13.0, 13.5 and 14.4 s (PRs #56, #72, #74) | Board series, three `sim:live` runs with stamped logs |
| Spoken revision sent to the changed fix line on the lens | 13.5 and 16.0 s | Board series, two `sim:live` runs |
| Hold released to the merge on GitHub (the server's `mergedAt`, after the 3 s undo window) | fix 8.2, 8.3, 8.2, 7.9, 7.9, 8.6, 9.0 and 8.6 s; revert 8.7 s | Board series, three `sim:live` and three `sim:live-board` runs |
| Hold released to the rolled-back card on the lens | 9.0 s (rollback PR #71) | Board series, the passing `sim:live-board` run |
| Merge on `main` to the other incident's fix re-tested and pushed | about 4.1 and 4.1 s (PRs #66, #70, 19/19 tests) | Board series, two `sim:live-board` runs |
| The watch with no further crash, merge to resolved | 5 min 1 s (`WATCH_MS` 5 min) and 2 min 1 s (`WATCH_MS` 2 min) | Board series, two `sim:live` runs |
| The same crash again after the grace period to the incident regressed, then to its rollback tested | 18.1 s, then 24.1 s; and 18.1 s, then 24.1 s (12 errors each time) | Board series, two `sim:live-board` runs |
| Crash to cockpit on the lens, accept runs | 25.0, 28.0 and 30.0 s (PRs #40, #41, #42) | Final series |
| Crash to resolved on the lens, accept runs, each with a voice tweak | 52.9, 52.9 and 58.0 s; each PR merged with two commits, the fix and the tweak | Final series |
| Crash to cockpit, then to escalated, reject run | 27.5 s, then 30.1 s (PR #43, closed) | Final series |
| Time to resolve from the alert, as Notion recorded it | 38, 37 and 38 s | Final series |
| Crash to incident opened, polling on (the poller opened each one) | 7.7, 7.6 and 6.4 s; the webhook arrived at 20.5, 22.2 and 16.8 s and was ignored as a duplicate | Poll series |
| Crash to incident opened, polling off (the webhook) | 16.7, 25.6 and 22.9 s | Poll series |
| Crash to Sentry alert at the webhook | 24.2 s | run1.log |
| Alert to Draft PR on the lens (agent run) | 11.7 s | run1.log |
| Crash to cockpit card | 35.9 s | run1.log |
| Undo window | 3.0 s (`undo_window` at 69.8 s, `executing`, the old name of `merging`, at 72.8 s) | run1.log |
| Crash to Sentry alert at the webhook | about 16 to 25 s, median about 19 s | Earlier console runs |
| Alert to Draft PR on the lens (agent run) | about 11 to 13 s | Earlier console runs |
| Crash to cockpit card | about 30 s | Earlier console runs |
| Trigger to cockpit card on the lens | 25.0, 27.0 and 32.5 s | An earlier `sim:live` series of three runs |
| Spoken tweak sent to the changed fix line on the lens | 12.4 s | One earlier `sim:live` run |
| Undo bar to the resolved screen: the 3 s undo window, then the merge, Slack and Notion | 7.9 s | One earlier `sim:live` run |
| Voice tweak, ring release to the updated card, real model | about 12 s | Earlier console runs |
| Deepgram transcription of one spoken sentence | about 1.5 s | `stt:smoke` |
| Accept hold, press to `ACCEPT_FIX` (now `ACCEPT`) at the hub | 2005 to 2009 ms | Simulator, `sim:restore` (`docs/even-hub-notes.md`) |

The spec hoped for about 15 s from crash to cockpit; most of the gap is Sentry's alert. The server polls Sentry's issue list once a second, which opened the incident 6.4 to 8.7 s after the crash in every run, against 16.7 to 25.6 s for the webhook; with polling on, crash to cockpit on the lens was 20.0 to 21.5 s in four runs, of which incident opened to Draft PR (the agent's run and the PR) took 13.0 to 14.4 s in the three runs with stamped logs. Sentry's rate limit, read from the `X-Sentry-Rate-Limit-*` headers of real calls on 2026-11-27, is per endpoint in a window of 1 second (the reset header moves on each second): 20 requests on the organization issue list the poller uses, 15 on an issue's latest event, 5 on the project issue list, with at most 25 concurrent; one list call takes about 0.5 s. One poll a second uses a twentieth of the list's limit, and the poller backs off, doubling up to 30 s, on 429 and on any other failure.

Not yet measured: any of these on G2 hardware, Bluetooth latency between phone and glasses, and how long the phone keeps the plugin alive while locked.

## How it differs from spec.md

- The server sends one `BOARD` message carrying every open incident in inbox order and the latest closed ones, plus `ERROR`, instead of separate `AGENT_PROGRESS`, `INCIDENT_READY` and `INCIDENT_RESOLVED` messages (`packages/protocol/src/messages.ts`).
- The plugin draws the sparkline from the error series with `renderSparkline`; the server sends numbers, not an image.
- The sparkline is 280x128, not 288x144, so it fits beside the right-hand panel (`apps/plugin/src/screens/cockpit.ts`).
- The cockpit shows the cause line without a `CAUSE:` label.
- `demo:reset` resolves the open Sentry issues in the demo project instead of deleting them, so the next crash regresses the issue and the alert fires again.
- Accept marks the Draft PR ready for review and merges it. It does not submit an approving review, because GitHub refuses an approval from the PR's own author. With `ACCEPT_MODE=ready` the server only marks it ready, says so in the incident's Slack thread, and keeps the incident merging (`Merging PR #41…` on the lens) until someone merges the PR on GitHub; the watch starts then. A PR closed on GitHub instead returns the incident to ready with that reason.
- The lens names Slack without a channel name; the channels are configured on the server.
- The accept screen leads to a PR screen with the diff (double tap). spec.md has no such screen. Its title line, a gutter with `■`, `+` and `-`, and three brightness levels (headings and added lines brightest, context dimmer, removed lines dimmest) mark the diff, because the lens has one colour.
- The incident phases are `queued`, `diagnosing`, `ready`, `undo_window`, `merging`, `watching`, `regressed`, `resolved`, `escalated` and `failed` (PLAN-2.md section 2). The first build plan's `confirming_accept` became `undo_window` and `merging`.

## Architecture

| Path | Holds |
| --- | --- |
| `packages/protocol` | Incident types, the per-incident `transition` state machine, `acceptable`, the board's functions (inbox order, agent limit, the work each incident needs, restart policy), grouping, the WebSocket message schemas (zod), the state file's schema, glass text limits and the sparkline renderer. No I/O. One import path, `@oncall-hud/protocol`. |
| `apps/server` | Hono HTTP server, the `/ws/hud` WebSocket hub, the incident service (the board), ports with fake and real adapters, and the workshop: the Claude agent and the mechanical revert, rollback and re-test (`src/fixer/`). |
| `apps/plugin` | The Even Hub plugin: Vite and TypeScript, a pure reducer from events to state, and screens as pure functions from state to SDK containers. |
| `demo/checkout-api` | The crash target, an Express app with a test suite and the Sentry SDK. It is pushed to its own GitHub repository. |

The incident state machine, as `packages/protocol/src/transition.ts` implements it. A ready incident holds a fix, a revert of the commit the agent blamed, or both, each on its own Draft PR; a revision, a re-test after `main` moved and the preparing of a revert happen inside `ready` (PLAN-2.md sections 1.4 and 2):

```
queued -> diagnosing                   (an agent came free)
diagnosing -> ready                    (the agent submitted a fix, a suspect commit or both)
diagnosing -> failed                   (agent gave up; a human is paged)
ready -> escalated                     (reject; every PR is closed)
ready -> undo_window                   (accept of the fix or the revert after the 2 s hold)
undo_window -> ready                   (undo inside 3 s, or main moved: re-test first)
undo_window -> merging -> watching     (the server's 3 s timer fired, then the merge)
merging -> ready                       (the merge failed or main moved; the cockpit shows why)
watching -> resolved                   (no errors for the watch after the grace period)
watching -> regressed                  (errors continued; a rollback is prepared)
regressed -> undo_window -> merging -> escalated   (the rollback was accepted and merged)
regressed -> escalated                 (the engineer kept the merge)
```

The incident service holds every open incident. After each transition it compares the work `pendingWork` lists (diagnose, revise, prepare a revert or rollback, re-test, the undo timer, the merge, the watch) with what is running, starts what appeared and cancels what went away; at boot it does the same from the state file, so a restart is the same code path as a transition. After every change it writes the state file and sends every plugin one `BOARD` with all open incidents in inbox order and the ten latest closed ones. The plugin keeps only what the wearer is doing (the card in focus, the inbox cursor, which incidents it has seen) and draws everything else from the last `BOARD`.

Ports and adapters. Config picks the real adapter when all of its credentials are set, otherwise the fake (`apps/server/src/compose.ts`).

| Port | Real adapter | Needs |
| --- | --- | --- |
| `Workshop` | Claude agent, git and the test runner on a checkout | Anthropic key and model, and GitHub |
| `SourceControl` | GitHub | `GITHUB_REPO` with the GitHub App group or `GITHUB_TOKEN` |
| `ChatChannel` | Slack | `SLACK_BOT_TOKEN` and both channel ids |
| `IncidentLog`, `Runbooks` | Notion | `NOTION_TOKEN`, `NOTION_PARENT_PAGE_ID` |
| `Metrics` | Sentry stats | the Sentry group (see below) |
| `AlertSource` | Sentry issue poller | the Sentry group, unless `SENTRY_POLL=off` |
| `Transcriber` | Deepgram | `DEEPGRAM_API_KEY` |

Ports in use:

| Port | What |
| --- | --- |
| 8787 | The OnCall HUD server (`PORT`) |
| 5183 | The plugin's Vite server |
| 8781 | The demo app (`DEMO_APP_PORT`) |
| 9911 | Simulator automation API in the scenario scripts |
| 8795 | The scripted hub in `sim:standby`, `sim:screens`, `sim:restore` and `sim:build` |
| 8796 | The real server with fake adapters in `sim:e2e`'s single-incident run |
| 8798 | The real server with fake adapters in `sim:e2e`'s board run (`sim:e2e-board`) |
| 8799 | The real server with fake adapters in `sim:pair` |
| 8790 | The demo control panel (`DEMO_CONTROL_PORT`) |
| 5193 | The plugin's Vite server when the control panel starts it (`DEMO_PLUGIN_PORT`) |
| 8797 | The local page of `github:app-setup` while it runs (`--port`) |

## Setup from zero

Prerequisites: Node 22 or later, pnpm 11.24.0, git and npm. The live demo also needs `cloudflared` for the tunnel and the `sentry` CLI logged in as an owner of the organization (or `SENTRY_OWNER_TOKEN`) for `sentry:setup`. All commands run from the repository's root.

```
pnpm install
(cd demo/checkout-api && npm ci)   # the demo app's dependencies; needs the network
cp .env.example .env
```

Without the demo app's dependencies, `pnpm check` skips the demo stack test (`apps/server/src/demo-stack.test.ts`), because installing them needs the network and the check must not. Vitest prints it as skipped and the file warns `SKIPPED demo stack`; check the count before trusting a pass.

`.env.example` describes every variable. The groups are all-or-nothing:

- Server: `PORT`, `SENTRY_WEBHOOK_SECRET` (required even in fake mode; any value works there), `OWNER_SECRET` (required; generate it with `openssl rand -hex 32`; it approves and revokes glasses, see [Pairing the glasses](#pairing-the-glasses)), `DEVICES_FILE` (default `devices.json` beside the state file), `SERVICES`, `STATE_FILE`, `MAX_AGENTS`, `WATCH_MS`, `WATCH_GRACE_MS`. The server keeps the open incidents with their root cause and Slack thread, the ten latest closed ones, the closed incidents' Sentry issues, every branch the workshop pushed and the next incident number in `.data/state.json` (or `STATE_FILE`), rewritten after every change, so a restart picks the open incidents up again, continues each one's Slack thread and the numbering instead of starting again at INC-204, and names the closed incident a repeat came from. After a restart a diagnosis that was running starts over; a revision is dropped with a note on the card unless it had already been pushed, and then it is on the card; an accept in its undo window must be made again. A file from before version 3 keeps its counter and open incidents. The file belongs to one checkout; another checkout starts at INC-204.
- GitHub: `GITHUB_REPO` (owner/name of the demo repository) with either the GitHub App group (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`, `GITHUB_APP_INSTALLATION_ID`; `github:app-setup` writes them, see below) or `GITHUB_TOKEN` with contents and pull request write access. The App wins when both are set; a half-filled App group stops the server with the names of the missing variables. `ACCEPT_MODE` is `merge` or `ready`.
- Claude: `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`; `ANTHROPIC_BASE_URL` and `ANTHROPIC_EFFORT` are optional. The agent also needs the GitHub group.
- Slack: `SLACK_BOT_TOKEN` (scopes `chat:write`, `chat:write.public`), `SLACK_INCIDENTS_CHANNEL`, `SLACK_STATUS_CHANNEL`. `ONCALL_HANDLE` and `BACKUP_HANDLE` are the names the messages mention.
- Notion: `NOTION_TOKEN` and `NOTION_PARENT_PAGE_ID` of a page shared with the integration.
- Sentry: `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_CLIENT_ID`, `SENTRY_INSTALLATION_ID` with `SENTRY_WEBHOOK_SECRET`; `sentry:setup` writes the last three. `SENTRY_DSN` is for the demo app. With the group set, the server polls the issue list every `SENTRY_POLL_INTERVAL_MS` (default 1000, at least 500); `SENTRY_POLL=off` leaves only the webhook.
- Deepgram: `DEEPGRAM_API_KEY`, optional `DEEPGRAM_MODEL`.
- Demo: `DEMO_APP_URL` makes `trigger-crash` crash the real demo app instead of opening a fake incident: the body `{"crash": "checkout" | "cart-quantity"}` (checkout by default) sends `DEMO_CRASH_COUNT` requests (12) over `DEMO_CRASH_SPREAD_MS` (2000) that crash it, checkouts of an empty cart or quantity updates of a SKU the cart does not hold. The two are different Sentry issues in different functions, so they open two incidents (`demo/README.md`). Without it the body `{"crash": "checkout" | "inventory" | "checkout-preview"}` picks the fake alert: the first two open two different incidents (`inventory` is a crash in another service, `inventory-api`), and `checkout-preview` is another issue in the same function and release as `checkout`, so it joins that incident.

One-time setup for the live services:

```
pnpm --filter @oncall-hud/server notion:setup    # creates the Runbooks and Incident Log databases
pnpm --filter @oncall-hud/server sentry:setup    # creates the integration and alert, writes ids to .env
pnpm --filter @oncall-hud/server github:app-setup  # creates the GitHub App, waits for you to install it
pnpm demo:reset                                  # pushes the buggy 2.14.3 history to GITHUB_REPO
```

### GitHub App

`github:app-setup` registers a private GitHub App from a manifest and connects it to `GITHUB_REPO` (or `--repo owner/name`):

1. It serves a page on `http://127.0.0.1:8797` and prints its address. Open it and press **Create the app on GitHub**. GitHub shows the app's name (`oncall-hud-<owner>`, editable) and its permissions; press **Create GitHub App**. The app is registered under the account or organization that owns the repository.
2. GitHub sends the browser back to the page. The script exchanges the code and writes `GITHUB_REPO`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE` and `GITHUB_APP_WEBHOOK_SECRET` to `.env`. The private key goes to `~/.config/oncall-hud/<app>.private-key.pem` with mode 600, outside the repository. The webhook secret is stored for later; the server receives no GitHub webhooks yet.
3. The one manual step: install the app. The page and the terminal show the link (`https://github.com/apps/<app>/installations/new`). Choose **Only select repositories**, pick the repository and press **Install**.
4. The script asks GitHub every 3 s for the repository's installation, writes `GITHUB_APP_INSTALLATION_ID`, mints an installation token and lists the repository's branches with it to prove it works. It waits up to 15 minutes; run it again to resume, and it reuses the app already in `.env`.

It prints no key, secret or token. `GITHUB_TOKEN` can then be deleted from `.env`.

The server signs a JWT with the key, exchanges it for an installation token scoped to `GITHUB_REPO` alone, and uses that token for the REST calls and for each git clone, fetch and push of the agent, minting a new one when less than 5 minutes are left. PRs show the app as their author. The permissions it asks for, from the calls `github.ts` and the agent make:

| Permission | Why |
| --- | --- |
| Contents: write | Clone the repository and push the fix branch; squash-merge the PR on accept; delete the branch on reject; list branches for `demo:reset` |
| Pull requests: write | Open the Draft PR, read it, mark it ready for review, comment on it and close it on reject |
| Metadata: read | Required of every GitHub App |

The flow has been tested only against a fake GitHub (`apps/server/src/github-app-setup.test.ts`); no app has been created with it yet.

### Pairing the glasses

The glasses hold no secret when installed. On first launch the plugin asks the server for a pairing code and shows it on the lens in a box, `K 7 Q M  -  4 X H T`, with where to approve it and the time it stops being valid (10 minutes). Approve it as the owner, either way:

```
pnpm --filter @oncall-hud/server pair K7QM-4XHT --name "Rahul's G2"   # OWNER_SECRET and PORT from .env, or --server <url>
open http://localhost:8787/owner                                      # asks for OWNER_SECRET
```

The name is what Slack, Notion and the merge commit will say approved a merge (at most 40 characters, no `< > @` or markdown marks). Within 2 s the glasses collect their token, store it and connect; a relaunch reconnects with it. A code that expires stays on the lens as expired until a tap asks for a new one.

```
pnpm --filter @oncall-hud/server devices                     # id, name, paired, last seen or "connected now"
pnpm --filter @oncall-hud/server devices revoke dev_0a1b2c3d4e5f
```

The `/owner` page lists the same and has a Revoke button. A revoked or unknown token sends the glasses back to the pairing screen with a line that says which. Tools without a lens pair the same way with the owner secret, as a device named after the tool, revoking the one their last run paired: `demo:up`, `demo:control`, `demo:crash`, `voice:live` and `sim:live`.

### Fake mode, no credentials

With only `SENTRY_WEBHOOK_SECRET` and `OWNER_SECRET` set, every adapter is its fake: a scripted agent, a fake repository with its branches and PRs, a fake transcriber that always hears one sentence. The fake agent tells one story per service: in `checkout-api` it finds the empty cart, in `inventory-api` a negative quantity, each with its own cause, fix, diff, blamed commit, test counts, runbook and error rate (`apps/server/src/fakes.ts`); any other service gets the checkout story. `FAKE_AGENT_STEP_MS` sets how long each step takes, `FAKE_RETEST_MS` a re-test. The fake repository (its `main`, branches, PR heads and PR numbers) is kept beside the state file as `state.fake-github.json`, so after a restart in fake mode the restored proposals stand as they were and new PRs continue the numbering, as with GitHub.

```
pnpm check                    # typecheck, lint, unit and integration tests; no network
pnpm dev:server               # the server on 8787 with fake adapters
pnpm --filter @oncall-hud/server send-fake-sentry   # posts a signed fixture alert
```

`pnpm check` includes a test that posts a signed webhook and follows the incident to `resolved` over a real WebSocket (`apps/server/src/server.test.ts`).

The plugin against that server, in the simulator: run `pnpm dev:plugin` and open `http://127.0.0.1:5183` with `apps/plugin/node_modules/.bin/evenhub-simulator`. The first launch shows a pairing code; approve it as in [Pairing the glasses](#pairing-the-glasses).

The simulator scenarios start their own processes and need no credentials, except `sim:live`. Each run starts a fresh hub or server, and the plugin pairs with it the way glasses do: it shows a code, and the rig approves it, through the hub (which issues codes and tokens like the server), or with a fresh `OWNER_SECRET` through the owner routes of a real server. The rig holds a device token of its own for its `/api` calls. It then waits 2 s, because the WebView writes `localStorage` to disk a moment after the plugin stores its token, and relaunches the simulator, so the scenario starts from a stored token. The plugin's build has no way to skip pairing. The scripted hub refuses a socket or `/api` request without a token it issued, like the server; a token an earlier run left in the WebView is refused before pairing, and each scenario ends by checking that nothing was refused after it. Run them from `oncall-hud/` as `pnpm <script>`:

| Script | Checks |
| --- | --- |
| `sim:standby` | Standby from an empty `BOARD`, `SYNC` on tap, offline and reconnect, a hydrate over HTTP with the token when the system panel opens, exit on double tap |
| `sim:screens` | Every screen against a scripted hub that speaks the board protocol: a second alert arriving mid-hold changes only the title count and the hold still sends one `ACCEPT`; the cockpit with a fix and a revert, accepting the revert; the undo bar; a re-testing fix refused with the protocol's reason, and a re-test mid-hold closing the confirm; the inbox with two and with seven incidents, switching cards, the queued card; watching, regressed, the rollback accepted with the same hold, the keep confirm; the resolved, escalated, rolled-back and failed cards; reject of both PRs, the runbook, voice and the PR screen |
| `sim:e2e` | Two runs against the real server with fake adapters, each with its own state file. The first: one incident from `trigger-crash` to the cockpit with a fix and a revert, a voice tweak that revises the fix, the accept, the merge and a short watch (`WATCH_MS=6000`) to resolved and back to standby. The second (`sim:e2e-board` alone): with one agent, two crashes, the second queued and its card saying why; a third alert joining the first incident and changing only its title's count; the inbox with both, in order; accepting the first one's fix; the other re-testing because of that merge, its accept refused on the lens with the reason, then acceptable again; and the first one's errors coming back after the grace period, leading the inbox, with its rollback tested. Screenshots `e2e-*.png` and `board-*.png` |
| `sim:restore` | Kills and relaunches the simulator with the hub down, checks the saved inbox of two incidents, opens a saved card, and checks that a hold sends nothing until the hub is back |
| `sim:build` | The standby checks against a production build served by `vite preview`, paired through the hub |
| `sim:pair` | The real server with fake adapters and a fresh devices file: the pairing code on the lens, its approval with `pnpm --filter @oncall-hud/server pair`, standby, `devices list` showing the glasses connected, an accepted fix whose merged change names the glasses, a relaunch that reconnects without pairing, and `devices revoke`, which sends the lens back to pairing with the reason, and after which a relaunch shows only the pairing screen. Screenshots `pair-*.png` |
| `sim:live` | The live run on the lens against a stack that is already running; see below |
| `sim:live-board` | Two live incidents on the lens, a re-test, errors after a merge and the rollback, against a running stack with `MAX_AGENTS=1`; see below |

### Live demo

```
pnpm demo:reset     # resets the repo, closes PRs, resolves Sentry issues
pnpm demo:up        # demo app on 8781, server on 8787 with the real adapters, cloudflared tunnel
pnpm demo:down      # from another terminal: stops the stack
pnpm demo:crash [--crash checkout|cart-quantity]    # crashes the demo app through the server
pnpm demo:restart-server [--down <s>] [--kill]      # restarts only the server, as a deploy or crash would
```

`pnpm demo:up` runs `npm ci` in `demo/checkout-api` when its dependencies are missing, starts the demo app and the server, waits until both answer `/healthz`, opens the tunnel, points the Sentry webhook at it and waits until the server answers through it. It prints each member's output with a prefix, then the adapters in use and the crash command, and stops the stack on Ctrl-C or when a member exits by itself. `--no-tunnel` leaves the tunnel out. `POST /api/demo/trigger-crash` on the server crashes the demo app when `DEMO_APP_URL` is set, which `demo:up` does; `pnpm demo:crash` calls it as a device it pairs with `OWNER_SECRET`. The demo app is never redeployed: a merged fix changes `main` on GitHub, not the running app, so the watch after a merge sees errors only if the crash is triggered again, and then it sees them as a fix that did not hold. `demo:restart-server` stops the server alone (with `--kill`, by SIGKILL, so it cannot clean up), waits, starts it again with the same environment and waits until it answers; pass it the same extra variables `demo:up` got.

`pnpm demo:control` serves a control panel on `http://127.0.0.1:8790`. It starts the same stack plus the plugin's Vite server on 5193 and the simulator, triggers the crash, resets the demo after a confirmation, opens the simulator again, and stops the stack. It shows each process, the open incident, the seconds since the crash with the time each phase began, and each process's log. The plugin it opens in the simulator pairs on its first launch against that server: approve the code on the lens with `pair` or `/owner`; the simulator keeps the token across relaunches. Reset restarts the server only when an incident is still open, and clears the open incidents from the state file while it is down, because an open incident would otherwise count the next crash as one more event of its issue. The panel listens only on 127.0.0.1, answers only requests whose `Host` is `127.0.0.1:8790` or `localhost:8790`, and refuses a `POST` without the `X-Demo-Control: 1` header, which a page on another site cannot send without a preflight the panel never answers.

`demo:up`, `demo:down` and the panel share one module, `apps/server/scripts/demo-stack.ts`. It runs each member in its own process group with its output in `.data/demo-logs/<name>.log`, records the process that started the stack and each member's process group in `.data/demo-up.json`, and stops only those process ids. So the panel shows a stack that `demo:up` started and can stop it, and `demo:down` stops a stack the panel started. Stopping a stack that `demo:up` started asks `demo:up` to stop it, so its terminal says so and it exits.

With the stack up, `pnpm sim:live` drives the real plugin in the simulator against it (`--server <url>`, default `http://localhost:8787`). It reads only `OWNER_SECRET` from `.env` (or the environment), and with it pairs the glasses in the simulator as `Sim G2` and itself as `sim:live rig`, revoking the devices an earlier run paired under those names. It never starts, stops or resets the stack. It checks, with a screenshot per step in `artifacts/sim/live-<run>-<step>.png` and the seconds since the trigger:

1. standby shows the live server's status;
2. after `POST /api/demo/trigger-crash`, the lens reaches diagnosing and then the cockpit with a real PR number and a sparkline, both within one deadline counted from the trigger: 60 s, the first build plan's definition of done, or `--cockpit-deadline <seconds>`. A late cockpit fails the run with the seconds that had passed. The sparkline's box must have more lit pixels than a bare baseline and fewer than half its area;
3. a spoken tweak: the rig synthesizes the sentence with macOS `say` and sends it as a `VOICE_TWEAK` itself, because the simulator records from the Mac's microphone, which hears no speech in an automated run; the lens shows revising with the transcript and then the cockpit with a changed fix line;
4. the accept screen, the PR screen and one page down, and back;
5. a 2.3 s hold, the undo bar, resolved, and a tap back to standby.

`--reject` stops after step 2, rejects on the lens and expects the escalated screen. `--skip-voice` leaves out step 3. `--accept-revert` waits for the revert to be tested and accepts it in step 4 and 5 instead of the fix, and checks that the server merged the revert. `--restart` waits after step 2 until nothing is being prepared, says `Restart the server now`, waits for the server to stop and answer again (run `pnpm demo:restart-server` then), and checks that the lens shows the same cockpit online and that the board holds the same incident with the same PRs at the same heads. Each step prints the seconds since the trigger; step 2 also prints when the server opened the incident, step 3 the seconds from the speech to the changed fix line, and step 5 the seconds from the release of the hold to the server's merge.

With a stack started with `MAX_AGENTS=1`, `pnpm sim:live-board [--grace <seconds>]` runs two incidents on the lens, with screenshots `artifacts/sim/live-board-<run>-<step>.png`: the checkout crash and the quantity crash back to back, the second waiting for the agent and its queued card naming the first; both diagnosed and on the inbox; the first one's fix accepted and merged; the other's fix re-testing, its accept refused on the lens with the reason, then re-tested on the new `main` (the run checks `testedOn` is the merge and the head moved) and accepted; the first one's crash again once `--grace` (the server's `WATCH_GRACE_MS` in seconds, default 60) has passed since its merge, the incident regressed, its rollback tested and accepted with the hold, and the rolled-back card; then the second one's watch passing. Use a `WATCH_MS` long enough for the second merge to happen inside the first one's watch, such as 300000. It exits non-zero with the failed step's message and ends with one summary line with the PR URL. Run `pnpm demo:reset` between runs. Each run opens a real incident, which posts to Slack.

### Packaging the plugin

```
VITE_SERVER_URL=https://your-server.example pnpm --filter @oncall-hud/plugin run pack
```

The server's address is the one value fixed at build time; the plugin finds no server by itself. This builds the plugin with that server URL, checks the build holds no probe page and no development logging and can pair, writes `apps/plugin/pkg/app.json` with that server's origin as the only network whitelist entry, and runs `evenhub pack` into `apps/plugin/pkg/oncall-hud-0.1.0.ehpk`. The package holds no secret: each install pairs on first launch. Packing needs no Even Hub login. Use `run pack`: `pnpm pack` alone is pnpm's own tarball command. The package has been built and its build checked in the simulator; it has not been installed on a phone.

## Simulator limits and what was not verified

- The glasses screenshots in `artifacts/sim/` are transparent PNGs with green ink. View them on a black background; on a white one the dim text all but disappears.

- No G2 hardware or R1 ring was used. The simulator reports ring input as temple events, so every gesture here was driven through the simulator's automation API.
- The microphone delivered all-zero PCM in the automated runs until 2026-11-25 (the built-in microphone of a closed MacBook), so the voice path in the simulator was checked for chunk timing and length, not for speech. With a live microphone the first chunk arrives about 300 ms after the microphone opens, against about 200 ms with a muted one. Speech reaches Deepgram in `stt:smoke` and in `sim:live`, both of which send a sentence synthesized by macOS `say` without the simulator's microphone.
- On the simulator, `FOREGROUND_ENTER` arrives when a system overlay opens and `FOREGROUND_EXIT` when it closes. The plugin hydrates on both and closes its socket only on the exit events.
- The simulator keeps `setLocalStorage` values only while its process runs. The plugin also saves the last `BOARD` to the WebView's `localStorage`, which survives a relaunch; whether bridge storage survives a WebView restart on a phone is not known.
- The simulator sometimes hands a ring press to the plugin a few hundred ms late, and then holds up its timers. The plugin therefore also completes an accept hold on a release that comes after 2 s, not only on the tick at 2 s; `sim:screens` allows `ACCEPT` up to 2.8 s after the rig posted the press, never before 2 s.
- The inbox gives each incident two lines: its severity, id, service, issue count and status, then what broke (the alert's title before the diagnosis, the agent's cause after it, the merged change after the merge) with the peak error rate (`board-2-inbox.png`). That fits three incidents at once; with more, the window scrolls with the cursor and the title says how many are above and below. Each row is its own container, so the row under the cursor is brighter than the others, though the simulator's brightness levels are close (`docs/even-hub-notes.md`) and the `▶` does most of the work.
- The inbox places the status and the rate at the right end with spaces, so their right edges line up only to within a few pixels.
- `shutDownPageContainer(1)` clears the lens at once on the simulator, with no confirmation and no exit event.
- The restart rules are tested against the fake GitHub and, for the workshop's side, local bare git repositories (`apps/server/src/incident-service.test.ts`, `apps/server/src/fixer/claude-workshop.test.ts`). Against GitHub itself, on 2026-11-27: a stop with an incident ready (its fix and revert pushed and tested) restored the same proposals at the same heads, posted in the same Slack thread and put the same cockpit back on the lens; a SIGKILL just after the agent's push left a Draft PR (#76) that the next start closed with the leftover note, and the diagnosis that ran again opened the only PR (#77); a record of a branch already deleted on GitHub was dropped at the start without an error; a close that failed with `fetch failed` once was retried only at the next start, which led to the retry while running. Not run against GitHub: a recorded push taken up after a stop (the revision or re-test pushed but not saved, a window of milliseconds), `ACCEPT_MODE=ready` and the GitHub App.
- Slack: the bot token has no `channels:history` scope, so the live runs checked from the server's log that each message went to the incident's thread (`slack: posted <ts> in <channel> thread <ts>`), not what the thread reads; the texts are those of `apps/server/src/chat-text.ts` and its tests. The `.env` used names the same channel for incidents and status, so posting to a second status channel did not run.
- The demo app's quantity crash names the commit that brought it in, `Let clients change a line's quantity`, and the agent named it in every board run, but its revert is refused by the demo repository's policy file (`maxFiles: 4`; the commit touches 5 files), so the lens offers that incident only the fix, with `Revert refused: the change touches 5 files; this repository allows at most 4` on the panel. That is the policy working; a revert of the empty-cart commit (3 files) is offered and was accepted live.
- In `sim:live --restart` the lens showed `WS ×` while the server was down (`live-…-R-offline.png`), but no page with it reached the rig's console log, so the run reports rather than checks it.
- Locked-phone behaviour, Bluetooth latency and the hardware image limits are not verified. `docs/even-hub-notes.md` marks every such item with ☆.

## Even Hub API requests

1. A push-to-launch or critical alert overlay API, with explicit user opt-in, so a P1 alert can wake the lens while the plugin is not in the foreground. Without it the plugin must stay open, or the engineer opens it from the Slack notification the glasses mirror.
2. A haptic pulse on the R1 ring for a critical alert and for the end of the safety hold.
3. A dashboard status pill (`ALL GREEN` or `1 P1 ACTIVE`) visible on a head-up tilt.
