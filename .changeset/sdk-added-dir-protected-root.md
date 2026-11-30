---
'@namzu/sdk': patch
---

Adding a folder that is itself protected, such as the Namzu home, a `.git` folder, a project `.namzu` or `.vscode` (with `--add-dir`, `additionalDirectories` or `/add dir`), or starting in one, no longer lets the model write inside it without a question: writes and shell redirections below it are asked about in every mode, the way they are anywhere else. A session logs one notice for each such folder. A sub-agent's managed worktree is still written freely, apart from its own `.git` and `.namzu`.

Writes into credential folders (`.ssh`, `.aws`, `.azure`, `.gnupg`, `.kube`, `.docker`, `.config/gh`, `.config/glab-cli`, `.config/gcloud`) are now asked about in every mode too, at any depth. If you keep a folder with one of those names in a project and write to it often, expect the question.

A shell line that downloads, copies or unpacks into a protected path is now asked about too: `curl -o`, `wget`, `dd of=`, `install`, `rsync`, `tar -C` or extract, `unzip -d` and `git clone`/`git init` were not read as writes before, so a git hook or a file in the Namzu home could be planted without a question. A working directory or added folder that sits inside a sub-agent's managed worktree is excused like the worktree itself, and a look-alike `.namzu/projects/<slug>/worktrees/<name>` folder in a repository is no longer excused: only the real Namzu home is.

`git clone` and `git init` with an option that takes a value (`--depth 1`, `-b main`, `-c a=b`) now have their real destination read, so a clone into the Namzu home or a `.git` folder is asked about; `rsync --exclude .git` and similar filters are no longer asked about. `ln`, `zip`, `patch`, `truncate`, `perl -i`, `sort -o`, `openssl -out`, `ssh-keygen -f`, `find -fprint`, a `git config` of a hook or command key, `git archive -o` and `git worktree add` into a protected path are asked about too, and so are `tar` update, append and delete and `unzip -d<folder>`.
