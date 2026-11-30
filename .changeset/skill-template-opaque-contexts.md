---
"@namzu/sdk": patch
---

A skill or command template that puts an argument where the shell reads a word again is now refused instead of loaded. That covers an open subscript (`a['$ARGUMENTS']=1`, `arr=([$ARGUMENTS]=1)`), `trap`, `eval`, `let`, `source` and `.`, `[[` and `((`, a shell started with `-c`, `printf -v`, `read -a`, `[ -v`, and commands that take variable names (`declare`, `unset`, `export`). Before, quoting an argument there did not stop the shell from running a `$(...)` inside it. If a skill of yours does this on purpose, pass the argument through a plain command (`echo`, `git`) or an environment variable instead. Ordinary templates (`git log $ARGUMENTS`, `[ -f $ARGUMENTS ]`, `echo '$ARGUMENTS'`) load as before.
