---
'@namzu/sdk': patch
---

A stdio tool server whose command is `node`, `npx` or `npm` starts when the host app declares its own toolchain (`NAMZU_TOOLCHAIN_DIR`, `NAMZU_TOOLCHAIN_NODE`), also on a computer with no Node, and on Windows `npx` and `npm` no longer fail to spawn because they are `.cmd` files. Nothing changes when those variables are unset; a server that names its own `command` is never rewritten.
