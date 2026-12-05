---
"@namzu/sdk": patch
---

Fix three file-tool defects. `write` and `edit` now refuse a named pipe or other special file on the host instead of blocking the run forever. `grep` and `glob` report a missing host search path as an error instead of "no matches". On the host, `~` and `~/…` now expand to the home directory and pass the usual outside-folder check, where they used to create a literal `~` folder in the project; if you relied on that folder, name it `./~`. In a sandbox, `~` paths are now refused with a message; give an explicit path inside the sandbox.
