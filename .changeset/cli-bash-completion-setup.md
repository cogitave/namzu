---
"@namzu/cli": patch
---

Fix the Bash completion setup command in CLI help so it works on Bash 3.2. If your startup file uses the previous command, replace it with `eval "$(namzu completion bash)"`.
