---
"@namzu/cli": minor
"@namzu/sdk": patch
---

List the admitted tool and prompt names in `namzu mcp test`, including the new
`toolNames` field in structured output. Report project servers that are waiting
for approval and user servers hidden by the project's shared configuration.
Skip MCP tools with a bad name or input schema, and duplicate definitions, while keeping usable tools.

Refuse unknown or malformed extension IDs during removal. Warn about invalid
plugin hook matchers.

`namzu skills list --json --cwd <path>` now exits 64 with no output when the
directory does not exist; it used to print `[]` and exit 0. A host that polls it
should pass a directory that exists.
