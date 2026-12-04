---
'@namzu/cli': patch
---

A scheduled job edited between the moment its occurrence is claimed and the moment the run starts now runs that occurrence under the new revision when the job is still active and confirmed, and the run's history row records `ran revision N, claimed at M`. Before, such an edit turned the occurrence into `blocked-config` and it was lost. A paused, removed or unconfirmed new revision still blocks. Nothing to change on your side.
