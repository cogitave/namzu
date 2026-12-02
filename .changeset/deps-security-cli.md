---
'@namzu/cli': patch
---

`minimatch` moves from ^11.0.1 to ^11.0.8, closing the `minimatch` advisories fixed in 11.0.7 and 11.0.8 (slow compile of long wildcard patterns, a growing pattern cache, and a wrong `minimatch.escape()` result). Nothing needs to be done; the API is unchanged.
