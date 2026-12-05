---
"@namzu/cli": major
---

`namzu exec` and `namzu -p` now exit 64 before starting a model session when `--permission-mode`, `--output-schema`, `--resume` (`-r`), `--model`, `--provider`, or `--cwd` is given an empty or whitespace-only value. Before, such a value was silently ignored and the run started with the default (for example an unset `--permission-mode "$MODE"` fell back to the unattended default). If a script passes a possibly-empty variable, omit the option when it is empty instead of passing `""`.
