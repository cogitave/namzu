---
"@namzu/sdk": patch
---

A host that sets `screenConsent` and has no prompt to ask now has the first look at the screen refused in `auto` mode too, with the same plain reason it already gave in the other modes. Before, `auto` skipped the consent and a run with nobody to ask could drive the screen unreviewed. A host that passes a prompt is unchanged: `auto` still never asks. To decide the call ahead of time, allow it with a rule.
