---
'@namzu/desktop': patch
---

Nothing needs git or Node installed by hand. The installer now carries node, npm and npx (the app's own Node and a pinned npm) and, on Windows, a portable Git, and the engine uses them only when the computer has no usable one. A new setting, **Use Namzu's own Node**, runs tool servers, plugins and hooks on the app's Node even when the computer has one; it is off by default. Packaging fails, and the packed installer is started to check, when the toolchain is missing or its programs do not answer `--version`.
