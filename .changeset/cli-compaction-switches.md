---
'@namzu/sdk': minor
'@namzu/cli': minor
---

Automatic compaction can now be turned off, and its trigger sized as a percent of the window. Nothing changes unless you opt in: compaction stays on by default.

- `compaction.autoCompact: false` (or `NAMZU_DISABLE_AUTO_COMPACT=1`) stops the compaction the context size starts. `/compact` still works, and a prompt the provider refuses as too large is still shortened once and retried; if that frees too little the turn fails with the provider's own message.
- `compaction.autoCompactPercent` (1 to 100, or `NAMZU_AUTOCOMPACT_PCT`) summarises at that share of the model window.
- `/autocompact [on|off|auto|<tokens>]` changes the switch or the window for the running conversation without writing the config file.
- Both keys are rows in Settings. In the SDK, `CompactionConfig.autoCompact` is a new optional field: `false` skips the threshold-triggered pass and keeps the forced overflow pass.
