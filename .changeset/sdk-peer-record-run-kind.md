---
'@namzu/sdk': minor
---

New: the live-session registry knows a scheduled run. `PeerSessionKindSchema` gains `'run'` and `PeerRecordSchema` gains optional `jobName` and `runId`, so a host can publish a restricted endpoint for one run of a scheduled job. Nothing existing changes: a reader of an earlier build skips a record of the new kind, and no existing kind or field is altered. A host that exhaustively switches over `PeerSessionKind` should handle `'run'`.
