---
'@namzu/cli': minor
---

New `apiKeyHelper` setting: name a command per provider in your own config file (or the managed file) that prints that provider's API key, and Namzu runs it instead of reading an environment variable. `apiKeyHelper: { anthropic: "vault kv get -field=key secret/a", openai: ["pass", "show", "openai"] }` (a string runs through the shell, a list runs the program directly). The key is kept five minutes (`NAMZU_API_KEY_HELPER_TTL_MS` changes that, in milliseconds), asked for again when the service answers 401 or 403, and never shown or logged; a failing command keeps the last key in use. A key in the provider's environment variable still wins. A project's config file cannot set it. Nothing changes for anyone who does not set it.
