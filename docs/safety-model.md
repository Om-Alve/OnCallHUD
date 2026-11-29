# Safety model

Here is everything the code enforces to keep the agent, the merge and the glasses safe, and the file that enforces each rule.

## What the agent can do

The agent has seven tools: `read_file`, `grep`, `list_files`, `replace_in_file`, `write_file`, `run_tests` and `submit`. It has no shell tool and no network tool (`apps/server/src/fixer/agent.ts`). It only ever opens a Draft PR, and nothing merges without the engineer's accept.

### Search

`grep` and `list_files` run `git grep` and `git ls-files` in the checkout (`apps/server/src/fixer/workspace.ts`). The pattern and the paths go to git as arguments, never through a shell. Both tools see the files git tracks and the untracked files git doesn't ignore, so they see what the agent wrote and skip `.git` and ignored directories such as `node_modules`. The server refuses a path outside the checkout, and git refuses a glob that leaves it.

A search stops after 15 seconds or 200,000 characters of output. The agent gets at most 100 matches or 200 paths from one call.

### Protected files

The agent can't edit package manifests, lockfiles or package-manager config (`apps/server/src/fixer/workspace.ts`):

- `package.json` and `.npmrc`
- the npm lockfiles `package-lock.json` and `npm-shrinkwrap.json`
- the pnpm lockfile `pnpm-lock.yaml`, the yarn lockfile `yarn.lock` and the bun lockfile `bun.lockb`. The text lockfile `bun.lock` isn't on the list.
- `go.mod` and `go.sum`
- `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements*.txt`, `Pipfile`, `Pipfile.lock`, `poetry.lock` and `uv.lock`
- `Cargo.toml` and `Cargo.lock`
- `Gemfile` and `Gemfile.lock`

It also can't edit the policy file, a path the policy file protects, or any tracked file named as an argument of the install or test command, such as `run-tests.sh` in `["sh", "run-tests.sh"]`. The check applies both to the path the agent asks for and to the file a symlink at that path points to.

### The suspect commit

The agent may name the commit that introduced the bug, and the server then offers a revert of it beside the fix. The server drops the name unless both of these hold:

- The commit is on `main`.
- `git blame` of `main` credits it with a line the fix changes. If the fix only adds lines, a line next to the addition counts.

The oldest commit of the shallow clone never counts, because blame credits it with all older history (`apps/server/src/fixer/suspect.ts`).

The agent sees the recent log and the blame of the lines around the crash in its prompt, but it has no git tool.

## Submit rules

The code refuses `submit` unless all of these hold (`agent.ts`, `checkSubmit`):

- The last `run_tests` came after the last edit.
- Every test passed.
- The suite has more tests than before the edits. A revision can't have fewer.
- A non-test source file differs from `main`.
- The change stays within the repository's file and line limits, if its policy file sets them.
- The cause line fits its 38-character limit and the fix line fits its 42-character limit.
- No file that conflicted when `main` was merged into the fix branch before a revision still holds conflict markers (`agent.ts`, `checkSubmit`; `apps/server/src/fixer/prompt.ts`).

## Reverts, rollbacks and re-tests

A revert, a rollback and a re-test after `main` moved don't run a model (`apps/server/src/fixer/claude-workshop.ts`). The server either runs `git revert` of one commit or merges `main` into the PR branch with a merge commit. Then it runs the policy's install and test commands in the same stripped environment as the agent's runs.

The change has to stay off the protected paths above and within the policy file's limits, and the suite has to pass. A revert doesn't have to add a test. A conflict, a refused path or a failing suite puts one line on the lens and pushes nothing.

The server pushes only to a new branch, or to a PR branch still at the commit it last pushed (`--force-with-lease`), so it never overwrites someone else's push. An aborted call deletes or resets what it pushed and removes its checkout.

## Accept and merge

### The hold and the undo window

Accept needs a 2-second hold on the accept screen. The plugin measures the hold, because only the plugin sees the press and release. After that the server owns a 3-second undo window. It holds the incident in `undo_window` and merges only when its own timer fires (`packages/protocol/src/transition.ts`, `apps/server/src/incident-service.ts`).

An undo, a refused merge or a moved `main` returns the incident to the stage before the accept, which is `ready` for a fix or a revert and `regressed` for a rollback (`transition.ts`, `back` and `mainMovedUnderAccept`). After a moved `main`, the incident stays in `undo_window` or `merging` only if the accepted proposal is still tested on the new `main`.

A restart during the undo window also returns the incident to the stage before the accept. Nothing merges without a live undo window.

### Only the tested commit merges

Accept merges only the commit that was tested, on the `main` it was tested on.

The workshop records the SHA it pushed after its last passing test run, and records it again after each revision or re-test (`headSha` on the pull request, `apps/server/src/fixer/claude-workshop.ts`). The accept names the head the lens showed, so the server refuses a proposal that has changed since.

Merges on the repository run one at a time. Before each merge the server reads `main`, and if `main` has moved past the commit the tests ran on, it re-tests the proposal instead of merging (`apps/server/src/incident-service.ts`).

Before it marks the draft ready, the server checks that the PR's head is still that SHA. It also passes the SHA to GitHub's merge call, so GitHub refuses if the branch moved in between (`apps/server/src/github.ts`). Either refusal returns the incident to ready with "PR changed after tests ran. Review it again." on the lens. Nothing is posted as resolved and no post-mortem is written. A push that lands between the check and the merge leaves the PR marked ready for review but unmerged.

The PR's head may be a revision or re-test that the server itself tested and pushed but never saved, because it stopped in between. In that case the lens shows that version instead, with "PR got a tested update. Review it again.", and the server merges it only after a new hold.

## Restarts

The server can stop at any moment and still agree with GitHub afterwards (`apps/server/src/incident-service.ts`).

### Every push is recorded first

Before every push the workshop reports the branch and the commit, and for a push to an open PR, the proposal the push makes. The server writes that to the state file before the push goes ahead.

At the next start, the server takes up a PR whose head is a recorded commit as tested. A PR at any other commit is someone else's push, and the server never takes it up, tests it or merges it. The record is the commit's SHA, which nobody else's push can match, not the commit's message.

### Leftovers are closed

At the next start, before the work runs again, the server looks for any branch or Draft PR that no open incident holds. It closes each one with a note and deletes it. That includes a diagnosis or revert cut off after it pushed, and a PR the server didn't finish closing. So each proposal has one PR.

### Owed effects are retried

Until they're done, the state file keeps a closing incident's page to the backup on-call, its resolved message, its post-mortem and its needs-human mark.

If a close on GitHub or one of these effects fails, the server tries it again while it runs. The first retry comes after 5 s, and each later one waits twice as long, up to 5 minutes. The server also retries at the next start. A retried effect can happen twice.

### What a stop can still lose

- A Slack message of an open incident: ready, tweaked, merged and watching, errors back, or waiting for a merge. The lens shows that state anyway.
- The Notion row of an incident whose creation answered after the stop. The next Notion write creates it again, so the log can hold two rows for it.
- The agent's run, and a revision not yet pushed.
- The checkouts of a killed process, which stay in the temp directory.

## Reject

Reject closes every PR the incident holds, with a note, and deletes every branch its attempts pushed. It posts a Slack message that mentions the backup on-call handle (`BACKUP_HANDLE`) and marks the Notion incident as needing a human. The page is that Slack mention. Nothing places a call.

## Untrusted input

The alert, the stack trace, file contents and commit messages go into the prompt inside tags labelled untrusted, and the system prompt tells the model not to follow instructions in them or in what a search returns (`apps/server/src/fixer/prompt.ts`). That's an instruction to the model, not an enforced boundary.

Every string the server sends is mapped to glyphs the lens draws before the lens shows it (`packages/protocol/src/glass.ts`, `apps/plugin/src/lens-text.ts`). That includes the PR diff from the repository the agent wrote to. Diff lines keep their indentation, tabs become two spaces, and a glyph the lens can't draw becomes `?`.

## The test run is not sandboxed

The default `npm ci` runs with `--ignore-scripts`.

The install and test commands run with a stripped environment, both the default commands and those a policy file names (`workspace.ts`, `sandboxEnv`). That environment holds `PATH`, `HOME`, `TMPDIR`, `LANG` and `SystemRoot`, each only if the server has it, plus `CI=1` and `npm_config_update_notifier=false`. So no token or key reaches the code under test through its environment.

Files and the network aren't isolated, though. The test process runs as the server's user, so it can read any file that user can, including the project's `.env` and other credential files on the host, and it can reach the network. That's acceptable only for a demo repository you control, where every commit the agent tests is one you or the agent wrote.

## Pairing and device tokens

### Only paired glasses get in

Only a paired device can drive or read an incident: a pair of glasses, or a browser on [the phone page](#the-phone-page).

Each pair of glasses holds its own device token, 32 random bytes the server issues once at pairing. The server keeps only a SHA-256 hash of it, in `.data/devices.json` (`DEVICES_FILE`), along with the name the owner gave the device, when it was paired and when it was last seen (`apps/server/src/devices.ts`).

A request has to present the token of a paired, unrevoked device. Otherwise `/ws/hud` answers the upgrade with 401 before it sends or reads a frame, and every `/api/*` route answers 401 with the reason: `missing_token`, `unknown_device` or `device_revoked`. The server compares the token's hash with every device's in constant time (`apps/server/src/server.ts`). `/webhooks/sentry` keeps its own signature check, and `/healthz` stays open.

So the public tunnel address that `demo:up` gives Sentry doesn't let anyone accept, undo, reject, tweak, read the incident or fire the demo crash.

The published plugin reaches the server over Tailscale, at an address the wearer enters on the phone (`apps/plugin/src/main.ts`). The server then needs no public address for the glasses, and the traffic between the phone and the server passes through no third party. The plugin offers a device token only to the server that issued it (`apps/plugin/src/persist.ts`), and changing the server forgets the token.

### How pairing works

Pairing lives in `apps/server/src/pairing.ts` and `auth-routes.ts`.

1. Glasses without a token call `POST /pair/start` and get an 8-character code and a pairing id that only they know. The code uses an alphabet without `0 O 1 I L U` and is valid for 10 minutes.
2. The glasses show the code and poll `POST /pair/claim` with the pairing id.
3. The owner types the code to approve it, either on `/owner` or with `pnpm --filter @oncall-hud/server pair <code> --name "Rahul's G2"`. Both need `OWNER_SECRET` from the server's `.env`.
4. The next poll creates the device and returns its token once, and the pairing is gone.

A code is single-use and unique among those waiting. Unapproved, it's worth nothing, and on its own it can't collect a token.

### Rate limits

- One address may start 5 pairings a minute.
- At most 8 pairings wait at once.
- One address may call `POST /pair/claim` 120 times a minute (`auth-routes.ts`, `CLAIMS_PER_MINUTE`).
- After 10 wrong owner secrets in a minute, an address gets 429 on the owner routes for the rest of the minute, even with the right secret.

Behind the tunnel every request has the tunnel's address, so everyone there shares these limits.

The pairing routes answer with a code, a status or a token, never anything about incidents. Pairings in progress don't survive a restart. The server never logs codes, tokens or the owner secret.

### How the glasses present their token

The browser WebSocket API can't set headers, so the plugin offers the token as a second WebSocket subprotocol: `oncall-hud`, `oncall-hud-token.<token>`. The server answers with `oncall-hud` alone and never echoes the token. HTTP requests carry `Authorization: Bearer <token>`.

Neither puts the token in a URL, so it stays out of the request lines the tunnel and proxies log. No server error message includes it.

The trade-off is that a subprotocol header isn't meant for secrets, and a proxy that logs request headers would record it. A query parameter would have been simpler, but it lands in every access log.

The plugin keeps its token with the server's origin, in the bridge's storage and the WebView's `localStorage`. Nothing secret is compiled into the build (`packages/protocol/src/hud-auth.ts`, `apps/plugin/src/persist.ts`).

A relaunched plugin with a stored token connects without pairing. When the socket closes, the plugin asks `GET /api/device` whether the token is still good, because to the WebSocket API a refused upgrade looks like a lost network.

### The phone page

The page at `/oncall` is a device like a pair of glasses. It pairs through the same routes, the owner approves its code with the same secret, and it presents its token the same way. Every rule above holds for it, and a revoke sends it back to its pairing screen.

- **The page holds no secret.** Anyone who reaches the server can load it. What it draws comes from `GET /api/oncall`, which needs the device token like every `/api` route. The token is kept in the browser's `localStorage` for the server's own origin, so no other site can read it.
- **Only its own script runs.** The content security policy names the page's one script by its SHA-256 hash and allows requests to the same server only (`apps/server/src/oncall-page.ts`). An injected script or a `javascript:` link doesn't run.
- **Nothing from an incident becomes markup.** The script sets text with `textContent`. The server leaves a link out of the view unless its URL is `http` or `https` (`apps/server/src/oncall-view.ts`).
- **The page decides nothing.** The server computes which proposals can be accepted, with the same `acceptable` the lens uses, and the accept names the PR head that view showed. The server still checks every command itself.
- **A stale page sends nothing.** Its buttons work only while its socket is open and it has drawn a view fetched in that session.

The page measures its own 2-second hold, as the plugin does, and the server can't verify it either. The 3-second undo window is the server's.

### Who approved

The server stamps every command with the identity of the device whose socket sent it, replacing any identity the client claims. An accept carries that identity through the undo window and the merge to the merged change (`acceptedBy`), and a reject carries it to the escalation.

The device, glasses or phone, is named in the Slack messages (`approved the fix … from Rahul's G2`), in the Notion post-mortem and incident log, and in the squash commit's message on GitHub (`Approved on OnCall HUD from Rahul's G2 (device dev_…).`).

### What the token does not protect

The token identifies a pair of glasses by the name the owner gave them, not the person wearing them. A phone's token sits in its browser, so anyone who can open that browser on the unlocked phone can decide as that phone.

The plugin measures the 2-second hold, and the server can't verify that a hold happened. All it can verify is that `ACCEPT` arrived over a socket a paired device opened. The 3-second undo window is the server's own timer.

## Owner routes

The owner's routes (`/owner/api/*`) take only `OWNER_SECRET` as a bearer header, and `/api` and `/ws/hud` never accept it. The owner routes approve a code, revoke a device, and list the devices with their name, pairing time, last seen and open sockets.

A revoke closes that device's sockets at once with close code 4401, and the server refuses its token from then on. The glasses go back to the pairing screen with `× The owner revoked these glasses. Pair them again.` and forget their token and saved board.

`/owner` is a page that holds no secret. It asks for `OWNER_SECRET`, keeps it in the tab's memory and sends it as a bearer header. The server serves it with a content security policy that allows only inline script and requests to the same server, so the page loads no script from elsewhere.

## CORS

CORS on `/api/*` allows `GET` and `POST` with the `Authorization` header from any origin. I haven't confirmed the phone WebView's origin on hardware, so the origin stays open. No browser attaches the bearer token by itself, so a page on another site gains nothing from it.

`/pair/*` allows `POST` with `Content-Type` from any origin for the same reason. `/owner/api/*` sends no CORS headers, so only the server's own page can read its answers.

## The state machine and the plugin's gating

Every incident change goes through one pure function, `transition(incident, event)`. A command the current phase doesn't accept returns an error and changes nothing (`packages/protocol/src/transition.ts`).

The plugin sends no command other than `SYNC` unless its socket is open and it holds a board the server sent in this session. After a restart the plugin shows a board restored from storage, marked `Saved HH:MM`, and the wearer can move through its inbox and cockpits. The plugin refuses accept, reject, undo and voice until the server confirms the board (`apps/plugin/src/reduce.ts`).

## The policy file

The repository being fixed may carry a policy file, `.oncall-hud.json`, at its root. It tells the agent how to work there (`apps/server/src/fixer/repo-policy.ts`). Here's the one in `demo/checkout-api/.oncall-hud.json`:

```json
{
  "install": { "command": ["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], "timeoutSeconds": 120 },
  "test": { "command": ["npm", "test"], "report": "tap", "timeoutSeconds": 60 },
  "protectedPaths": ["src/instrument.ts", "tsconfig.json", ".github"],
  "limits": { "maxFiles": 4, "maxLines": 80 }
}
```

### Where it is read from

The server reads the policy file from the base branch (`main`) as the remote holds it at clone time (`refs/remotes/origin/main`), never from the working copy. A revision or re-test that clones the PR branch again reads the policy file from `main` again, and one that reuses a kept checkout first fetches `main` and reads it again. So neither the agent nor a commit on the fix branch can change the rules for its own run (`workspace.ts`, `readPolicy`).

### Without the file

Without the policy file, the server installs with `npm ci --ignore-scripts --no-audit --no-fund --prefer-offline`, tests with `npm test` and reads the output as TAP. There are no extra protected paths and no size limit.

### A malformed file

A malformed policy file fails the incident, and nothing falls back to npm. The lens shows one line naming the problem on the failed screen. That covers invalid JSON, an unknown key, a missing or out-of-range field, a file larger than 64 KiB, and a symlink or directory in the file's place. For example, `.oncall-hud.json on main is invalid: test.report: Invalid option: ...`.

### What it can set

- The install command, or none when `install` is left out, with a time limit of at most 900 s.
- The test command, with a time limit of at most 600 s.
- How to read the test count from the output (`report`).
- Extra paths the agent may not edit, as globs relative to the root. A directory protects everything under it.
- The most files, and the most added plus removed lines, that the whole change may have, tests included.

Commands are argument lists, run without a shell.

### What it cannot change

The policy file can't change:

- the seven tools
- the stripped environment
- the path rules above
- the other `submit` rules
- the agent's turn limit and time budget (`FIXER_MAX_TURNS`, default 80, and `FIXER_BUDGET_MS`, default 900000 or 15 minutes, see [Setup](setup.md))
- the Draft PR
- the hold and the undo window

No field can unprotect a file or give the agent a tool.

### Its commands run unsandboxed

The commands the policy file names run unsandboxed as the server's user, like the test run. That means whoever can push to `main` of the repository can run any program on the server host the next time an alert fires. Point the server only at a repository whose `main` you trust as much as the server's own code.

### How `report` counts

| `report` | What it reads |
| --- | --- |
| `tap` | The `# tests` and `# pass` lines node:test prints |
| `unittest` | Python's `Ran N tests` line and the `OK` or `FAILED (...)` line after it, counting errors as failures |
| `go-test` | Each `--- PASS`, `--- FAIL` and `--- SKIP` line of `go test -v`, subtests included |
| `vitest` | Its final `Tests` line |
| `exit-code` | Only the exit code (see below) |

A skipped test counts as not passed, so a suite with skips can't be submitted, as with node:test. Output a parser can't count fails the run.

The first four are tested against node:test, Python 3.15, Go 1.27 and vitest 5.1. There's no parser for Jest or pytest, so use `exit-code` for them.

### The `exit-code` fallback

`exit-code` is the fallback for a runner the server can't count. The run passes when the command exits 0. The server then can't know whether the suite grew, so a diagnosis has to change or add a test file instead, and the server doesn't check a revision for removed tests.

The PR body says the run gave no count. The cockpit shows `Tests passed √` (or `passed √` beside a revert) instead of a count, and the accept screen names the command.

### Files the test run writes

The test run may write files into the checkout that the repository doesn't ignore, such as `__pycache__/` without a `.gitignore` entry. Those count as changed files, and the server commits them with the fix.
