---
"@namzu/openai": patch
"@namzu/cli": patch
---

Preserve streamed Chat Completions refusal text and report a declined `exec` run with exit code 1. Text output prints the refusal, and JSON includes it in `text` with `subtype: "refused"`.
