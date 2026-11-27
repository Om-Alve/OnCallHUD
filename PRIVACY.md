# Privacy

OnCall HUD for Even G2 glasses talks to one server: the OnCall HUD server you run and whose address you enter. It sends nothing to the developer of the app, and it has no analytics, advertising or tracking.

## What the app sends, and where

| Data | Where it goes |
| --- | --- |
| Your decisions: accept, undo, reject, runbook steps, the words of a voice tweak | Your server |
| Voice recordings | Your server |
| A device token | Your server, with every request |

The app reads the incidents it shows from the same server.

## Permissions

| Permission | What it is used for |
| --- | --- |
| Network | Reaching your server over your own Tailscale network. The app's network whitelist is Tailscale's HTTPS addresses (`*.ts.net`), on the default port and on port 8787. |
| Glasses microphone | Recording a change you want made to a fix. The microphone is open only while you hold the ring, and closes when you release, cancel or leave the app. |

## Voice recordings

A recording goes to your server, which turns it into text and sends the text back for you to confirm. Nothing reaches the coding agent until you confirm. If you configured your server with a Deepgram key, your server sends the recording to Deepgram for transcription, under your own Deepgram account. The app keeps no recording.

## What is stored on your phone

The app stores your server's address, the device token the server issued when you paired, and the last list of incidents the server sent, so it can show them at once after a restart. **Change server** in the app, or uninstalling it, removes them.

## What your server does

Your server, not the app, talks to Sentry, GitHub, Slack, Notion, Deepgram and the Claude API, with the credentials you gave it. What those services receive is governed by your accounts with them.

## Contact

Questions and reports: [github.com/Om-Alve/OnCallHUD/issues](https://github.com/Om-Alve/OnCallHUD/issues).
