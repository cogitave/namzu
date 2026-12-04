---
'@namzu/sandbox': minor
---

`exec` on the Firecracker and Kubernetes backends accepts `SandboxExecOptions.stdin` and sends it on the guest agent's existing exec request; input over 1 MiB is refused before anything is dialled. The Docker, ACI and local virtual computer workers and Kubernetes detached exec refuse a call that carries `stdin` with a `SandboxExecStdinError` instead of running the command on an empty stdin. Callers that never set `stdin` see no change.
