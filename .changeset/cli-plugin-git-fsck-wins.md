---
'@namzu/cli': patch
---

Installing a plugin from a Git address that fails Git's integrity check now always says so. Before, the failure was sometimes reported as "Repository not found or not accessible" when an object id or a path in Git's message happened to contain "404" or "not found". Nothing changes for you to do; a repository that is really missing, refused or unreachable is reported as before.
