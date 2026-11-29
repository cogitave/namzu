---
"@namzu/cli": minor
---

New `env` setting: a mapping of variable names to text in a settings file, exported to every command the model runs, every hook and every tool server a session starts. Layers combine name by name (your file, the project file, its local file, a profile, `--settings`, the managed file). Your own file and the managed file may set any name. A project file, its local file and a profile declared in either may not set names that change what runs or where a credential goes (`PATH`, `LD_*`, `GIT_*`, `NODE_OPTIONS`, proxies, `*_KEY`/`*_TOKEN` and provider address names, `NAMZU_*` and others); those entries are dropped with a note and the rest stand. Nothing changes for a config with no `env`. Existing tools that read a variable you now set keep working as before unless you set that name.
