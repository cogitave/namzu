---
'@namzu/sdk': minor
---

`SandboxExecOptions` has an optional `stdin` (text, at most `SANDBOX_EXEC_STDIN_MAX_BYTES`, 1 MiB of UTF-8) that an agent-backed sandbox writes to the command's standard input before closing it. `SandboxExecStdinError`, `execStdinOf` and `refuseExecStdin` are exported for backends. The in-process local sandbox now refuses a call that carries `stdin` before running anything; callers that never set it see no change.
