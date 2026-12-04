---
'@namzu/sdk': minor
---

`isProtectedPath`, `ProtectedPathOptions`, `PROTECTED_DIRECTORIES`, `PROTECTED_NESTED_DIRECTORIES`, `PROTECTED_FILE_NAMES`, `PROTECTED_ROOT_DIRECTORIES` and `PROJECT_DIRECTORY_AUTHORED_FOLDERS` are now exported from `@namzu/sdk`, so a host that runs commands in its own isolated environment and copies file changes back can ask the kernel's own question about each changed path. Nothing a caller does has to change. Adding a list entry later is a minor change and removing one is a major change.
