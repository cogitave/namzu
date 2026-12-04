---
'@namzu/sdk': minor
---

`token_usage_updated` carries an optional `requestPrefix` (type `RequestPrefixDigest`): hashes of the request's model, tools, system text and each message, which of them moved since the previous request, and the index of the first earlier message not repeated in place, so a fall in the cached share can be traced without reading content. Recorded conversation evidence also leaves out a reading rule that an earlier recorded entry already holds. Nothing a caller does has to change.
