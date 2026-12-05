---
"@namzu/sdk": patch
---

Preserve line endings when `edit` deletes a line suffix. Whole-line deletions remove their trailing line ending, `replace_all` deletes every match, and single deletions reject ambiguous text.
