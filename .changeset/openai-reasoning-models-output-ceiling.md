---
'@namzu/openai': patch
---

A call that sets `maxTokens` on a `gpt-5...` model (including `-pro`, `-codex` and `ft:` fine-tunes of them) or an o-series model through the API-key driver now works: on OpenAI's own host the ceiling goes out as `max_completion_tokens`, and `temperature`, `top_p`, `frequency_penalty` and `presence_penalty` are left out because those models reject them (`gpt-6-astra` keeps them). Before, the request failed with `unsupported_parameter` on `max_tokens`. Other models, and any endpoint reached through a custom `baseURL`, are unchanged. A `gpt-5.6` request that combines tools with an effort other than `none`, or with no effort set, is now refused before it is sent, with an error naming the fix (set `effort: 'none'`, drop the tools, or use another model), since that pair needs the Responses API. If you set a sampling field for a reasoning model, it is now ignored instead of failing.
