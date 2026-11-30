---
"@namzu/sdk": patch
---

A workflow or code-runtime script that loops on `await` with nothing slow in it (`for (;;) { await Promise.resolve() }`) is now always stopped by the total CPU limit. The limit used to add up whole milliseconds per slice, so very short slices counted as zero and the loop could run on without end; slices are now timed to the microsecond. No setting changes, and scripts that stay inside their limits behave as before.
