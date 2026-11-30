---
'@namzu/cli': major
---

The desktop app's conversations and any other `namzu acp` client now offer the `code_analysis` tool with no setting, and the desktop app also offers `open_url`. Before, ACP offered the code index only when `codeAnalysis` was set in the settings; its default was off. The index is built on the model's first call, so a conversation that never uses it pays nothing. `open_url` has no setting, as in the terminal; it stays gated (a network tool that is not read-only), so a page opens only after the person allows it in the default modes. Before, the desktop app did not offer it; to keep that, there is no switch, so deny the tool in your permission rules. To keep the old code index behaviour, set `"codeAnalysis": { "enabled": false }`. `exec`, `exec --json`, `drain` and scheduled runs are unchanged. A new exported-by-module table, `HOST_TOOL_OFFERS`, and `toolOptionsFromConfig` in `config/session-options` state what each entry point offers.
