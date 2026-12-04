---
type: Reference
title: Standard input for a sandbox exec
description: SandboxExecOptions.stdin, the 1 MiB bound, which sandbox backends carry it and which refuse it, and how it behaves under abort, timeout and output limits.
resource: packages/sdk/src/sandbox/exec-stdin.ts
tags: [sdk, sandbox, exec]
status: stable
generated: { by: process:claude-code, at: 2026-12-04T00:00:00Z }
---

# Standard input for a sandbox exec

A host that has to give a command a document on standard input used to stage it in a file and redirect it. `SandboxExecOptions.stdin` hands the text to the process directly:

```ts
import type { Sandbox } from '@namzu/sdk'

export async function wordCount(sandbox: Sandbox, text: string) {
  return await sandbox.exec('/usr/bin/wc', ['-w'], { stdin: text })
}
```

## What it does

- The text is written to the process's stdin and stdin is then closed, so a program that reads to the end sees end-of-file.
- It rides on the `stdin` field of the guest agent's existing `ExecRequest`; there is no new wire message.
- It follows the same rules as the rest of `exec`: `signal` stops the command (or proves it never started), `timeout` applies, `onOutput` streams as usual and output is bounded the same way.
- It is bounded to `SANDBOX_EXEC_STDIN_MAX_BYTES` (1 MiB) of UTF-8. Larger input, or input that is not a string, is refused with a `SandboxExecStdinError` (`reason` `too-large` or `not-text`) before a connection is made or an execution reserved. Stage anything bigger with `writeFile`.

## Which backends carry it

| Backend | `stdin` |
| --- | --- |
| Firecracker microVM, Kubernetes pod (guest agent) | carried |
| Kubernetes detached exec (`execDetached`) | refused, `unsupported` |
| Local in-process sandbox, Docker and ACI container workers, local virtual computer | refused, `unsupported` |

A backend that cannot carry it refuses the call before anything runs. It never drops the input and runs the command on an empty stdin. A backend of your own that does not support it calls `refuseExecStdin(opts, 'name')`; one that does calls `execStdinOf(opts)` to read the validated text.

The conformance tests are `packages/sandbox/src/backends/firecracker/__tests__/exec-stdin.test.ts` (real guest agent: the bytes arrive, stdin closes, the bound is enforced before dialling, abort still stops a running command) and the refusal tests beside the other backends.
