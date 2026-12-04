---
'@namzu/cli': patch
---

`namzu exec --json` (and `--output-format stream-json`) now writes only NDJSON to stderr, from the first record. The start-up records ("namzu starting", "Configuration resolved", the telemetry notice) used to be pretty text written before the log format was known, so a host parsing stderr line by line failed on line 1. A host that scraped those three pretty lines must read them as JSON records now; every other mode is unchanged.
