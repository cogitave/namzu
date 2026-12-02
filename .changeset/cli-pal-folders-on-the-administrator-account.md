---
'@namzu/cli': patch
---

On Windows, the Pal list (and the Pal folders) failed with "grants access to an account other than yours (the local Administrator account (LA))" when the account running Namzu is the built-in Administrator account, which is the account of a single-user or freshly set up machine. The access list names that account `LA`, and the check read it as a different account. It is now read as the current account when its identifier ends in 500 (and the built-in Guest, `LG`, when it ends in 501); any other account named `LA` is still refused. Nothing needs to be done to keep the old behaviour; folders stay private to the account.
