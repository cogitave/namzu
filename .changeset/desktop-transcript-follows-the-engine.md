---
'@namzu/desktop': patch
---

The transcript and the approval cards now follow the engine: events are applied in the order the app numbered them, a missed event or a lost connection makes the window read the conversation again, an approval that was answered or withdrawn no longer stays on screen (stopping a reply closes its cards at once, and a closed tab no longer keeps or misses one), and usage and outcome notices no longer reappear stale or get lost. A window whose snapshot lags the events it holds reads again a bounded number of times with a growing wait, and an event it could not keep keeps the conversation marked as behind until a snapshot or an event reaches it. Nothing has to change.
