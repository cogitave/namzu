---
'@namzu/openai': patch
---

On the subscription route, a 400 that merely mentions a role or an input item (a bad image, say) no longer switches the rest of the process to the older request shape, and when the backend does refuse the `developer` item, `session_id` or `prompt_cache_key`, only the field it named is dropped and the step note stays in place as a `user` item instead of moving into `instructions`, so the prompt cache keeps covering the conversation. It also reports the shape it sent with each response's usage (`requestShape`). Nothing a caller does has to change.
