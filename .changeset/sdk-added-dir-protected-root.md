---
'@namzu/sdk': patch
---

Adding a folder that is itself protected, such as the Namzu home, a `.git` folder, a project `.namzu` or `.vscode` (with `--add-dir`, `additionalDirectories` or `/add dir`), or starting in one, no longer lets the model write inside it without a question: writes and shell redirections below it are asked about in every mode, the way they are anywhere else. A session logs one notice for each such folder. A sub-agent's managed worktree is still written freely, apart from its own `.git` and `.namzu`.

Writes into credential folders (`.ssh`, `.aws`, `.azure`, `.gnupg`, `.kube`, `.docker`, `.config/gh`, `.config/glab-cli`, `.config/gcloud`) are now asked about in every mode too, at any depth. If you keep a folder with one of those names in a project and write to it often, expect the question.
