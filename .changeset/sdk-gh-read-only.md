---
"@namzu/sdk": minor
---

The bash tool now runs a set of read-only GitHub CLI commands without asking: `gh pr view|list|diff|checks|status`, `gh issue view|list|status`, `gh repo view`, `gh run list|view`, `gh release list|view`, `gh workflow list|view`, `gh label list`, `gh auth status` and `gh search repos|issues|prs|commits|code`, each only with the flags its table names (`--json`, `--repo owner/name`, `--limit`, `--state` and the like). Everything else about `gh` still asks, as before: `gh api`, `--web`, `--jq`/`--template`, `--output`, `--hostname`, a flag before the subcommand, `GH_*` assignments, aliases, extensions, and any repository argument that names a host, a URL, `user@host` or a `~` path, and a `cd` next to `gh` asks, as next to `git`. Nothing to change on your side; a rule that denies `gh` still wins.
