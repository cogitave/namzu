---
'@namzu/sdk': minor
---

`RUNTIME_CONTEXT_MESSAGE_KINDS` has a new member, `operator-shell`: the record of a command the operator ran in their own shell (the CLI's `!` line), recorded as host context and not as words the operator typed. Nothing changes for code that does not read the kind. A host that switches over `RuntimeContextMessageKind` exhaustively needs a case for it (it is shown as "Shell command you ran"); a conversation that holds one may not open in an older engine, which does not know the kind, so keep the engines that share one person's conversations on the same release.
