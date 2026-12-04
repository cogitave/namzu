---
'@namzu/analysis': patch
'@namzu/anthropic': patch
'@namzu/bedrock': patch
'@namzu/browser': patch
'@namzu/cli': patch
'@namzu/computer-use': patch
'@namzu/deepseek': patch
'@namzu/desktop': patch
'@namzu/evals': patch
'@namzu/files': patch
'@namzu/http': patch
'@namzu/live': patch
'@namzu/lmstudio': patch
'@namzu/lsp': patch
'@namzu/ollama': patch
'@namzu/openai': patch
'@namzu/openrouter': patch
'@namzu/sandbox': patch
'@namzu/sdk': patch
'@namzu/telemetry': patch
'@namzu/zen': patch
---

The repository now lives at github.com/bahadirarda/namzu, and every link, installer address, update message and attribution URL the packages carry names it. Nothing a caller does has to change. The Desktop app's update check accepts both the new address and the earlier one, so a build that still names the earlier one is not refused, and the engine feed and the installer's update feed point at the new address.
