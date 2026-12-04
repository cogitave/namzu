---
'@namzu/openai': patch
---

A request to the OpenAI API no longer fails with `400 Invalid schema for function 'edit'` (code `invalid_function_parameters`). The driver marked every tool named in `enforceToolInputSchema` as `strict`, but that wire refuses the whole request when a tool declares an optional field (for example `replace_all` in `edit`). It now sends `strict` only for a schema the wire accepts; any other tool keeps its schema without the flag and its input is validated at execution. Nothing to change on your side.
