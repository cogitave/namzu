---
"@namzu/cli": major
---

Headless runs now refuse input they used to accept silently. A value-taking `exec` option with no value (`--model --json`) exits 64 instead of taking the next option as its value; give the option its value, or write `--model=<value>` for a value that starts with `--`. `--gate-retries` takes a non-negative integer and exits 64 on `abc`, `-1` or `1.5`; `--gate-retries 0` now means no retry after a rejected answer (it used to fall back to 3), so pass `3` to keep the old behaviour. `exec --json -` exits 64: pipe a text prompt with `--input-format text` and no prompt argument. `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--no-done-gate` and `--add-dir` before `exec` exit 64 with guidance instead of being ignored; put them after `exec`. `namzu history` at a terminal exits 1 with a message for an unknown id or a lookup failure; with stdout redirected it still prints `[]` and exits 0.

Also: a repeated `--settings` now merges every layer in order instead of keeping the last, and error messages no longer say `Error: Error`, `a interrupted` or show SDK wording for a bad `--resume` id.
