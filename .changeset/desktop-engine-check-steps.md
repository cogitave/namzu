---
'@namzu/desktop': patch
---

The log of the engine check (`updates.log` in the app's data folder) now says which step a check was in when it ended (fetching the description, its signature, the download, unpacking, the engine's own check), how long each step took and how late the app's event loop ran meanwhile. A check that is stopped or fails with a generic error such as "The operation was aborted" can now be placed, which a support log did not allow before. Nothing a person sees changes.
