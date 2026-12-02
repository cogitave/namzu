---
'@namzu/cli': minor
---

A scheduled job can name other providers its helpers may use. `namzu schedule add` and `edit` take `--child-provider <id>` (repeatable; `--child-provider none` clears the list on an edit), so an unattended run on one provider can open a helper, a reviewer for example, on another. Their credentials are found in the job's own home exactly as the job's own provider's are, and no other provider in that home reaches the run. A helper that asks for a provider the job does not name, or names but has no credential for, fails to start with one sentence that names the provider and the fix, and is never moved onto another model. The list is part of what a confirmation vouches for, so a job that names one needs confirming again. Jobs that name none behave as before. Nothing to change for existing jobs.
