---
"@namzu/cli": minor
---

`namzu update` takes an optional target and a `--force` flag: `namzu update [stable|latest|<version>] [--check] [--force]`. Naming an exact version installs that published release, including an older one to go back to; the command says it is a downgrade before it runs. `--force` reinstalls the version already running. Only releases on the npm registry can be installed: a range, URL or path is a usage error. With no target the command behaves as before.
