---
"@namzu/sdk": minor
"@namzu/cli": patch
---

The CLI now asks the model to re-read files that changed outside the conversation before relying on their remembered contents, including when reopening a session with `exec --resume`. The SDK adds `replayFileComparisonBodies` for hosts that want to compare earlier observations with the current workspace.
