---
"@namzu/cli": minor
---

The marketplace lists take more precise entries, and a managed switch can limit a session to plugin, managed and built-in customisation.

New entry forms in `plugins.blockedMarketplaces` and `plugins.allowedMarketplaces` (user and managed files; a project file still cannot carry either). Nothing changes for a list you already have: every string entry reads as before.

- `{ address: "owner/repo", ref: "v1" }` (also `owner/*` and `host/path`) binds an entry to a branch, tag or commit id. In the block list it covers that ref, and a source pinned to a commit id too when the ref is a branch or tag; a source with no ref (the default branch) is not covered, so write the entry without `ref` to refuse the whole repository. In the allow list it admits only that ref, so a source at another ref, or at none, is not admitted. An entry with no `ref` covers or admits every ref, so an allow entry without `ref` pins nothing: list the branch or tag with `ref` to hold installs to it.
- `{ hostPattern: "<regex>" }` and `{ pathPattern: "<regex>" }` match a source's host, or a folder or file source's path. In the allow list the pattern must match the whole host or path; in the block list it matches anywhere in it (add `^` and `$` to mean the whole). A pattern that does not compile, or is over 200 characters is refused when the settings load, and Namzu does not start until it is fixed. A match that backtracks for more than 50 ms, or a host or path over 1,024 characters, counts as unusable for that source (the block list refuses it, the allow list does not admit it). On macOS and Windows a path pattern ignores letter case, as paths do there.

Both forms apply wherever the string forms do: adding, refreshing, installing from and updating a marketplace, a catalog entry's own address, a folder or file install, and an installed plugin at load (CLI, terminal and Desktop host).

New managed-only `plugins.lockCustomization`: `true`, or a list of `skills`, `agents`, `hooks` and `servers`. A locked surface uses only plugin, managed and built-in sources; the person's own and the project's skills and commands, agent files, hook entries (including those in their skill and agent files) and `mcpServers` (including `.mcp.json` and `--settings`) are ignored, and `--mcp-config` is refused. `--plugin-dir` is not part of the lock; set `plugins.disableLaunchSources` too to close it. `namzu skills list`, `namzu mcp list`, `namzu hooks` and `/status` say which surfaces are locked. A name that is not one of the four is refused at load. Unset, nothing changes.
