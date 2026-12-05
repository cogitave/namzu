---
"@namzu/cli": patch
"@namzu/sdk": patch
---

A browser result that says the engine fell back from the Browser pane now reaches the app while the turn runs, so Desktop shows its notice beside the call, not only after a restore. `tabs select` and `tabs close` no longer ask a person on every call under the default site rules: the rule that was meant to allow them never matched `select`, a shell keyword, and a tab id now allows both.
