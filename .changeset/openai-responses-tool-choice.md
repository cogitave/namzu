---
"@namzu/openai": major
---

A call that sets `stop` on a model routed to the Responses API with an API key (for example `gpt-5.6*`, `gpt-6*`, `*-pro`) used to send the request with `stop` silently dropped. It now throws a `bad_request` provider error before any request is sent, because that route cannot carry stop sequences. To keep the old behaviour, remove `stop` from the call for those models; Chat Completions models still send `stop`.

A named `toolChoice` on the same route is now sent as `{ type: 'function', name }`, the shape the Responses API accepts, instead of the nested Chat Completions shape it used to reject.
