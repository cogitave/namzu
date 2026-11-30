---
'@namzu/cli': patch
---

The terminal no longer draws a line under a turn whose record cannot say whether files changed (`A command ran that may have changed files · cannot tell here`) or that changed files and was not checked (`Changed N files this turn · not checked`). Lines for a failing, stale or unclear check stay, and the verdict is still in `exec` output, the session log and the Desktop feed. A script that matched the old terminal wording will no longer find it. The rewind screen (`/rewind`, `/undo`) now always says that changes made by shell commands or by hand are not tracked and cannot be undone.
