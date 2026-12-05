---
"@namzu/desktop": patch
"@namzu/cli": minor
"@namzu/sdk": minor
---

Desktop offers **Try again** when a saved reply fails. The engine starts a new turn from the conversation’s saved message and attachments, so the message appears once in the transcript. The ACP server also exposes `runHostPrompt` for scoped host extensions that need the normal prompt admission, updates, and cancellation.
