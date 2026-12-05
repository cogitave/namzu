---
'@namzu/cli': patch
---

`namzu skills list` run from your home folder no longer lists a skill as shadowing its own path: skill folders that resolve to the same real path are read once. Two different files of one name still shadow each other.
