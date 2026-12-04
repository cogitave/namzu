---
'@namzu/desktop': patch
---

Opening or readying a conversation twice at nearly the same moment no longer loads it twice: the second request joins the first, and a conversation the engine already holds on the connection counts as open instead of showing an error.
