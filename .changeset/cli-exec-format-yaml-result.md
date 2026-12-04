---
'@namzu/cli': patch
---

`namzu --format yaml exec` (and `-p`) now prints the same result object `--format json` prints (`text`, `sessionId`, `subtype`, `usage`, `budget`, `outcome`, ...) as YAML, also for a partial result after a failed run. Before it printed only the answer text. A script that read the bare answer from `--format yaml` should read the `text` field, or use the default text format.
