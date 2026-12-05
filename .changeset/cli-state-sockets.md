---
'@namzu/cli': patch
---

`namzu state` no longer reports Namzu's own sockets under `run/` (`netctl.sock`, `<session-id>.sock`) as `unsupported_entry`, so a healthy home scans complete. A socket anywhere else is still reported. Nothing a caller does has to change.
