---
"@namzu/cli": patch
---

`namzu exec` now exits 78 when it cannot load `preferences.json`. The diagnostic names the file and explains the problem. With `--json` or `--output-format stream-json`, stdout carries an `error` event followed by `done`. With `--output-format json`, the JSON diagnostic goes to stderr.
