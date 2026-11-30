---
'@namzu/cli': major
---

Plugin loading is now on when `plugins.enabled` is not set. The old default was `plugins.enabled: false`; to keep it, put `plugins:\n  enabled: false` in your config file (or run `namzu config set plugins.enabled false`). A plugin folder that a repository carries under `.namzu/plugins/` starts off until you turn that plugin on, so cloning a repository never runs its plugin code; user plugins and plugins you installed keep starting on. `--bare` still turns plugins off.
