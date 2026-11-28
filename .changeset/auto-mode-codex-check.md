---
"@namzu/sdk": minor
"@namzu/cli": patch
---

Auto mode's safety check works on the Codex subscription route again: it asked for no reasoning in a shape that driver refuses, and every check failed with "provider error". A refused reasoning shape is now asked again once without it. The refusal names the status, the model and a short piece of the provider's wording (`describeCheckFailure` takes an optional `model`, additive), and the log keeps the status, code and model. When the check is down the question lists only the calls nothing else settled, and `awk` filters, `git --no-optional-locks`, `git status --ignored=<mode>`, `git ls-files --format` and `git grep -I` run without a question as read-only lines. Nothing to change on your side.
