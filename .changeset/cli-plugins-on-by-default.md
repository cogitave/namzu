---
'@namzu/cli': major
---

Plugin loading is now on when `plugins.enabled` is not set. The old default was `plugins.enabled: false`; to keep it, put `plugins:\n  enabled: false` in your config file (or run `namzu config set plugins.enabled false`). A plugin folder that a repository carries under `.namzu/plugins/` starts off until you turn that plugin on, so cloning a repository never runs its plugin code; user plugins and plugins you installed keep starting on. `--bare` still turns plugins off. If you already had `plugins.enabled: true`, a plugin folder a repository carries now starts off too: turn each one on once (it is remembered). A `plugins.enabled: false` in your own config now stays off even when a repository config carries a `plugins` block.
