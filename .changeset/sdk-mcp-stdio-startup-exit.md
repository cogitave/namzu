---
"@namzu/sdk": patch
---

Report stdio MCP startup failures as soon as the transport detects a closed pipe, even if the process can still accept input.
