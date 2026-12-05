---
"@namzu/sdk": minor
"@namzu/cli": patch
"@namzu/desktop": patch
---

After you allow clicking and typing in an open browser window, Namzu now acts in that window by computer use when its browser tool is not attached to it, instead of refusing and sending you to Settings. Loading the browser tools no longer loses which window you meant. The grant is now per window (the approval card names it) rather than per browser. `createComputerUseTool` gains an optional `browserAttachedToWindow` check; when a host reports the browser tool is attached to that window, the tool points to the browser tool. No action is required to upgrade.
