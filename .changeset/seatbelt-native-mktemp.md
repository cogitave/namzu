---
"@namzu/sdk": patch
---

Fix native macOS `mktemp`, `mktemp -d` and `mktemp -t` under Seatbelt. The sandbox policy allows generated names in the current user's system temporary directory without changing the SDK API. Commands own cleanup for results placed there. Use a template under the default `TMPDIR` for automatic cleanup.
