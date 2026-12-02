---
'@namzu/browser': patch
---

`ws` moves from ^8.21.3 to ^8.23.1, closing the `ws` advisory fixed in 8.23.0 (memory exhaustion from unbounded automatic pong replies). Nothing needs to be done; the API is unchanged.
