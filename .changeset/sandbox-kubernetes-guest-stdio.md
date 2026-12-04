---
'@namzu/sandbox': minor
---

A Kubernetes task sandbox now implements `Sandbox.openStdio`: a process in the pod with interactive stdin and stdout and no PTY, over a new `stdio` operation of the guest agent. It is owned by its connection and by the sandbox, so closing the channel or calling `destroy()` stops the process and anything it left in its group, and `closed` settles only on a confirmed stop. The guest agent advertises the operation as the `guest-stdio` feature; a host talking to an older guest image is refused with `AgentGuestStdioUnsupportedError` and starts nothing. Nothing changes for callers that do not use `openStdio`; to use it, rebuild the sandbox image from this release. The new agent setting `NAMZU_AGENT_MAX_STDIO_STREAMS` (default 16) bounds how many streams one agent serves.
