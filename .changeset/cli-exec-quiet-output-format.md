---
'@namzu/cli': patch
---

`-q` now keeps status lines off stderr when `exec` or `-p` is run with `--output-format text` or `--output-format json`, as it already did without that flag. Before, the "namzu · provider · model" and "Tokens: ..." lines were still written; a script that relied on a quiet stderr in those two formats now gets one. Warnings still appear.
