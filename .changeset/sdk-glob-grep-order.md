---
'@namzu/sdk': minor
---

`glob` now lists matches newest modification first and applies its 500-path cap after sorting, so a capped result keeps the newest files instead of whichever the directory walk met first; the notice says how many files matched. `grep` in `content` and `count` modes now returns files in path order, so a later page (`offset`) continues the same list on every run (`files_with_matches` stays newest first). New `NAMZU_SEARCH_TIMEOUT_SECONDS` (default 12) sets the time budget of both tools (1 to 600; larger values fall back to 12). A host `glob` collects at most 10,000 matches before sorting; past that the notice says "at least". If you relied on walk order from `glob`, sort the paths yourself; nothing else needs to change.
