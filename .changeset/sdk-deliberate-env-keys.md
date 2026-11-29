---
"@namzu/sdk": minor
---

New `setDeliberateEnvKeys(names)` export. A host that writes variables into the process environment on purpose (the CLI's settings `env` block) calls it so the shell tool's removal of inherited credential-shaped variables leaves those names in. Nothing changes for a host that never calls it.
