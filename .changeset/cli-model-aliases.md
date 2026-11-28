---
"@namzu/cli": minor
---

`/model` accepts the family names `sonnet`, `opus` and `haiku` (the newest listed model of that family on the provider in use) and `default` (that provider's own default model, when it is listed). A name that is only a start of a model (`/model gpt-6.2`) is not taken, and the refusal now offers the one close listed name (`Did you mean gpt-6.2-sol?`); when a provider's model list cannot be read the change is refused and says so. A refusal also names the providers whose list could not be read, and a provider that cannot be listed no longer turns a miss in the list that was read into "Couldn't check".
