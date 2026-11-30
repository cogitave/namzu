---
'@namzu/cli': major
---

The desktop app's conversations and any other `namzu acp` client now offer the `code_analysis` tool with no setting, and the desktop app also offers `open_url`. Before, ACP offered the code index only when `codeAnalysis` was set in the settings; its default was off. The index is built on the model's first call, so a conversation that never uses it pays nothing. To keep the old behaviour, set `"codeAnalysis": { "enabled": false }`. `exec`, `exec --json`, `drain` and scheduled runs are unchanged. A new exported-by-module table, `HOST_TOOL_OFFERS`, and `toolOptionsFromConfig` in `config/session-options` state what each entry point offers.
