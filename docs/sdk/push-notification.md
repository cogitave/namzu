---
type: Reference
title: The notification tool
description: The push_notification tool, when the model is offered it, what it sends, the pace and the refusals, and the tui.notifications setting that allows it.
resource: packages/sdk/src/tools/builtins/push-notification.ts
tags: [sdk, tools, notifications, tui]
status: stable
generated: { by: process:claude-code, at: 2026-11-29T00:00:00Z }
---

# The notification tool

`push_notification` lets the model pull the person back with a desktop notification when a long task has finished or it needs a decision and they have probably walked away. Its input is one `message`. The description tells the model not to use it for routine progress, for quick tasks, or while the person is in the conversation.

## What it sends

The host owns delivery; `createPushNotificationTool({ notify })` owns the message and the pace.

- The message is cleaned to one line: control, format and bidirectional characters are removed (an escape or bell in it would otherwise end the terminal request early), whitespace is collapsed, and it is cut at 200 characters with an ellipsis. A message with nothing left is refused. The input description tells the model never to put a secret, token or file contents in it.
- At most one notification goes out a minute per session. A second call inside that minute returns a plain "not sent" result with the wait; a notification that was not sent (person present, setting off) does not start the wait.
- The result is always a sentence the model can act on: `Notification sent.`, or `Not sent: ...` with the reason.

## In the terminal

The interactive terminal offers the tool (never `exec`, `-p`, drain, scheduled runs or sub-agents: nobody is there to notice). It is sent through the same escape sequence as the other terminal notices (`tui.notificationMethod`).

- It is off until `tui.notifications` lists `agent-message` (`namzu config set tui.notifications turn-settled,agent-message`, or the *Sent by Namzu* check in Settings). `true` does not include it. Off, the call returns "the person has turned notifications from the model off".
- It is not sent when a key was pressed in the last 60 seconds: the person is at the keyboard and the reply already reaches them.
- The terminal draws the call as `Notify · <message>`.

Phone push needs a remote connection Namzu does not have, so the tool sends the terminal notification only.
