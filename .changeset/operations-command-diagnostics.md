---
"@namzu/cli": major
"@namzu/sdk": minor
"@namzu/sandbox": patch
"@namzu/zen": patch
---

Several operator commands now exit with different codes and refuse input they used to accept. A failed foreground `schedule run` script exits 1 and reports the script's own status in the output, so a caller that read the script's code from the exit status must read it from the output instead. `eval --out` onto a missing or unwritable destination exits 64 before any suite runs (it was 70 after all suites ran). `providers list` with an unreadable `preferences.json` names the problem and exits 1 (it exited 0). `schedule` refuses `--approval-ttl 0d` and intervals outside the supported date range; use a positive lifetime. Pal commands print readable text by default; use `--json` for the structured form.

Command definitions can require a declared action to use the standard usage diagnostics. One-time schedules accept an optional display time zone on the SDK schedule spec; existing specs work without it. Local computer startup describes an unreachable engine, and the Zen catalogue refresh falls back to the saved or bundled catalogue when upstream data cannot be read.
