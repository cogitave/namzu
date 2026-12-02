---
'@namzu/desktop': patch
---

Quitting Desktop no longer prints a handler error for each request that was still in flight, and a window that lets go of a terminal that has already ended no longer gets an error back. Nothing to change on your side.
