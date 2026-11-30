---
'@namzu/sdk': minor
'@namzu/cli': minor
---

New `push_notification` tool: the model can send one short line as a terminal notification when a long task has finished or it needs a decision and you have walked away. `@namzu/sdk` exports `createPushNotificationTool({ notify })` (the host supplies delivery; the tool cleans the line to 200 characters and allows one a minute). In `@namzu/cli` the interactive terminal offers it, but it stays off until `tui.notifications` lists the new `agent-message` event (`namzu config set tui.notifications turn-settled,agent-message`); `true` does not include it, so nothing changes for existing settings. It is not sent while you are typing (a key in the last minute), and `exec`, `-p`, drain and scheduled runs do not offer it. `tui.notifications` now accepts `"agent-message"`; a config that lists it is refused by older versions.
