---
"@namzu/cli": patch
---

Keep subscription sign-ins working when another process rotates the refresh grant. Pick up the newer credential from the sign-in source before renewing and recheck that source if a grant is refused.
