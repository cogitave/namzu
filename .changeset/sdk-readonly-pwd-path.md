---
"@namzu/sdk": patch
---

A read-only shell line that spelled its path with the start directory no longer asks for permission: `isReadOnlyCommandLine` reads `$PWD` and `${PWD}`, alone or as the leading part of a longer word, as that directory written out, so `grep -r foo "$PWD/src"` is decided like the same line with the path typed out, and for such a line the outside-root floor reads the same variable the same way, so `cat "$PWD/../secret"` is asked about exactly as `cat ../secret` is. Every other line keeps `$PWD` as a word decided at run time, so a write through it is still asked about, and an unquoted `$PWD` from a start directory with a space, a glob character or a backslash is asked about. Only that exact spelling: `$PWDfoo` is another variable and `${PWD:-.}` is decided at run time, so both still ask, a line that also runs `cd` still asks (the variable then names another directory), and every other `$` refuses the line as before. No configuration to change.
