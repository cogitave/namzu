---
'@namzu/sdk': patch
---

`ws` moves from 8.21.3 to 8.23.1 and `minimatch` from ^11.0.1 to ^11.0.8. This closes the `ws` advisory fixed in 8.23.0 (memory exhaustion from unbounded automatic pong replies) and the `minimatch` advisories fixed in 11.0.7 and 11.0.8 (slow compile of long wildcard patterns, a growing pattern cache, and a wrong `minimatch.escape()` result). Nothing needs to be done; the APIs are unchanged.
