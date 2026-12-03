---
'@namzu/sdk': minor
'@namzu/cli': minor
---

A compaction record now says what the pass measured. `CompactionRecordSchema` gains optional `durationMs`, `cumulativeDroppedTokens` and `precomputed`, `trigger` accepts `'prepared'`, and `tokensBefore` / `tokensAfter` hold the real estimated sizes instead of `0` for every pass the engine runs (a threshold pass, a reducer pass, and `compactSession` / `compactSessionRange`). `TurnRecorder.noteCompaction(facts)` and `readCumulativeDropped(log)` are new, `compaction_completed` carries optional `trigger` and `durationMs`, and `namzu sessions export` shows the time and the total dropped. Nothing you call changes. One thing to know before you upgrade: the record schema is strict, so an older engine that reads a session log written by this one refuses the new fields; do not point an older SDK or CLI at a session this version has compacted.
