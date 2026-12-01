---
'@namzu/cli': patch
---

`namzu eval --out` now refuses an empty or whitespace-only path with a message that names the flag and an exit code of 3, instead of resolving it against the working directory and then failing in `writeFile` with a bare filesystem error. Nothing to change on your side unless a script relied on the empty value being ignored, which now reports a usage error.
