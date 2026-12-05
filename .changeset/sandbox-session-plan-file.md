---
"@namzu/sdk": minor
"@namzu/cli": patch
---

Let hosts supply exact file paths through the SDK's `allowedFiles` query option. The CLI uses it so sandboxed plan mode can save the current session's plan and open the approval dialog without granting access to its folder.
