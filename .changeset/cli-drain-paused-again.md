---
"@namzu/cli": minor
---

`namzu drain` reports resumed turns that pause again in the new `pausedAgain`
summary field, with the turn ID and reason. These turns exit 75 and are excluded
from the `resumed` count. Scripts can use exit 75 to retry a drain after the
pause condition clears.
