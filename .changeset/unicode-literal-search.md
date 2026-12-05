---
"@namzu/analysis": patch
"@namzu/sdk": patch
---

Find Unicode case variants such as `Şifresi` when searching for `şifresi` with case sensitivity disabled. Case-insensitive literal searches scan the stored literals using Unicode simple case folding without locale tailoring.
