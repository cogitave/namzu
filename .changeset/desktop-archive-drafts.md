---
"@namzu/cli": minor
"@namzu/desktop": patch
---

Desktop restores unsent text, draft message settings and file attachments when a conversation comes back from the archive, including after a restart. The conversation list accepts optional `protect` IDs so the idle sweep can skip pinned, open and draft-bearing conversations, and optional `archivedDraftIds` to report journals removed from storage.
