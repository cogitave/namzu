---
'@namzu/cli': patch
---

`/model gpt-6.2` now switches to `gpt-6.2-sol` when that is the only listed model starting with the name, and says which model it picked; before, it answered "Couldn't check" whenever any other signed-in provider's list could not be read. A refusal now names the providers that could not be read.
