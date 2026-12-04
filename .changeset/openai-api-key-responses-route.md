---
'@namzu/openai': patch
'@namzu/sdk': minor
---

The API-key route now works for the current OpenAI chat models, tools included. On OpenAI's own endpoint the request carries `max_completion_tokens` for every model (the `gpt-6*` ids used to get `max_tokens` and fail with a 400). A sampling field you set (`temperature`, `top_p`, penalties) is sent only where the model accepts it and dropped with no error elsewhere: always for `gpt-3.5`, `gpt-4*` and `chatgpt-4*`, while reasoning is off for `gpt-5.1` to `gpt-5.4`, never for `gpt-5`, `gpt-5.5`, `gpt-5.6*`, `gpt-6*` and the o-series. `reasoning_effort` is no longer sent to the `gpt-3.5`/`gpt-4`/`chatgpt-4` families. Requests Chat Completions cannot take (`gpt-5.6-*`, `gpt-6*`, `gpt-live-*`, `*-pro`, `gpt-5.4-mini` and `gpt-5.5` with tools and an effort, and any model that endpoint answers with a tools-with-reasoning 400 or a 404 naming `v1/responses`) go to `/v1/responses` with the same key. `gpt-5.6` with tools and an effort is no longer refused before sending. A custom base URL keeps `max_tokens` and Chat Completions as before.

`@namzu/sdk` adds the seven `gpt-6*` ids to its context-window table (1,050,000 tokens) and its price catalogue, which gains an optional `ModelPricing.longContext` rate card for vendors that price a long prompt higher; `gpt-6*` cost used to read zero and the window a 128k guess. Nothing a caller does has to change.
