---
'@namzu/cli': minor
---

`namzu exec`, `exec --json` and `namzu -p` now take `--add-dir <path>` (repeatable), so a headless run can reach another folder; before, `-p` refused the option and `exec` listed it as unknown. Each folder must exist and be a directory or the run does not start (exit 64, or an `error` event under `--json`). The folder only becomes a file-tool root: permission rules, `permissions.outsideRoot` and the sandbox still decide what runs in it. The final result of `--output-format json` gains `sessionId`, `subtype` (`success`, `max_turns`, `budget`, `timeout`, `refused`, `rejected`, `cancelled`, `paused`, `provider_error`, `error`), `numTurns` and `durationMs`, and the `exec --json` `done` line gains `iterations` and `durationMs`. All additive: nothing existing changes.
