---
'@namzu/desktop': patch
---

The installed app starts: its archive now carries `zod` and `@opentelemetry/api`, the peer dependencies of `@namzu/sdk` that the packer used to leave out, so the main process no longer fails with a missing module. Packaging also fails, naming each missing package, when the packed app, its workers or its engine import something it does not carry.
