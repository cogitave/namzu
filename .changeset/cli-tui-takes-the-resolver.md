---
'@namzu/cli': patch
---

The terminal app now takes its session settings from the same place `exec`, `acp`, `drain` and scheduled runs do, and three saved settings that it used to drop now reach the session. `disableMcpSkills: true` now stops tool-server skills in the terminal (it was ignored there). `permissions.outsideRoot: refuse` now refuses a file path outside the working folder in the terminal, in every mode, as documented, and the auto mode's own settings (`permissions.autoMode`, `disableAutoMode`) now steer the classifier in a session. If you relied on the terminal ignoring one of these, remove it from your settings. No default changes.
