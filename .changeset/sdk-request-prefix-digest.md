---
'@namzu/sdk': minor
---

`token_usage_updated` carries an optional `requestPrefix` (type `RequestPrefixDigest`): hashes of the request's model, tools, system text and each message, which of them moved since the previous request, and the index of the first earlier message not repeated in place, so a fall in the cached share can be traced without reading content. A driver may report what it actually sent through the new optional `TokenUsage.requestShape` (`RequestWireShape`: cache key, session header, and `developerRefused`, true only when the driver sends guidance as user items because the backend refused the `developer` role), and the digest records that as `cacheKey`, `sessionHeader` and `developerRefused`; the digest itself is computed before the driver builds its wire request, so a driver that does not report leaves them absent. Nothing a caller does has to change.
