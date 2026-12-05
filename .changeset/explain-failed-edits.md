---
"@namzu/sdk": patch
"@namzu/cli": patch
---

Show how to supply missing insert text in `edit` and recover unambiguous insert calls with a misplaced text field so read-only targets report a permission error. Include the failure reason in the final `exec --json` result when a turn stops without an answer and no output schema was requested.
