---
'@namzu/cli': minor
---

The desktop host (`namzu acp --desktop`) answers four read-only questions about scheduled jobs for the Desktop app: `namzu/schedule/jobs`, `namzu/schedule/job`, `namzu/schedule/history` and `namzu/schedule/service`. They read the files `namzu schedule` already keeps, write nothing and start no scheduler; a job is named by its id only, and a Pal's host refuses them. A host that lists all four is the optional group `scheduleView` of the desktop contract. All additive: nothing existing changes, and an older Desktop ignores them.
