---
"@namzu/sdk": minor
"@namzu/cli": minor
---

New built-in tool `notebook_edit` changes one cell of a Jupyter notebook (`notebook_path`, `cell_id`, `new_source`, `cell_type`, `edit_mode` of replace, insert or delete) and keeps the rest of the notebook as it was. It is not in `getBuiltinTools()` (its schema would ride every request): `getNotebookTools()` returns it, and it is exported as `NotebookEditTool`. The CLI offers it in every session and loads it on demand through `search_tools`, or with the rest when `toolLoading` is `eager`; a host that builds its own tool set from `getBuiltinTools()` adds `getNotebookTools()` to offer it. It counts as an edit tool: `accept-edits` approves it, a permission rule written under `edit` (for example `edit: { "private/**": "deny" }`) covers its `notebook_path`, and a hook matcher can name it `NotebookEdit`.

Also changed: reading a notebook with `read` now counts as reading it, so `edit`, `write` and `notebook_edit` see it as read and notice when it changed afterwards; a notebook saved with a byte-order mark is now read and accepted by the notebook check instead of being reported as invalid JSON.

A hook matcher written as a regular expression such as `(Edit|Write)` or `.*Edit.*` also fires for `notebook_edit` now, since the tool is written `NotebookEdit`; anchor it (`^(Edit|Write)$`) to keep the old reach.

`notebook_edit` is checkpointed like `edit` and `write` (a rewind restores the notebook), a hook `if` such as `Edit(private/**)` narrows it by its `notebook_path`, and hooks see that path in `NAMZU_TOOL_PATH`; its input has `notebook_path` only, not `file_path`. A notebook that cannot be written back exactly (an indent over ten characters, an integer beyond 2^53) is refused and left untouched, and after a compaction the notebook text a read showed is dropped once the cell is edited. Number spellings such as `1.0` may be written as `1`.
