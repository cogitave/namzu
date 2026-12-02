---
'@namzu/desktop': patch
---

The app ships `ws` 8.23.1 (was 8.21.3), closing the `ws` advisory fixed in 8.23.0 (memory exhaustion from unbounded automatic pong replies).
