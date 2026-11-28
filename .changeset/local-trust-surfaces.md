---
"@namzu/sdk": patch
"@namzu/cli": patch
---

Three places that took a yes too easily now ask or refuse. Nothing is removed and no default setting changes; a person who relied on the old behaviour says yes once or adds a flag.

A write by the model to a folder a later session loads instructions from is now asked about in every mode, accept-edits included: `.namzu/skills`, `.namzu/agents`, `.namzu/commands`, `.agents/skills` at any level, the project's `skills/` folder, and any file named `SKILL.md`. A skill's hooks run shell commands and its allowed tools are pre-approved, so a skill written without a question was a way to run commands later. To author a skill, approve the write when asked, or use the skill save flow, which has its own confirmation.

`namzu mcp approve` with no name now lists every server it would approve, with the environment variables each project server's headers would send, and asks at a terminal. Off a terminal, or with `--format json`, it approves nothing and exits with a usage error unless you name the servers or pass `--yes`. A script that ran `namzu mcp approve` bare should pass `--yes`. Each line also shows a command server's arguments and the environment variables it would receive. `namzu mcp approve` now refuses outright, with or without `--yes` or names, when a running session started it (its marker, or a process above it carrying the marker), and the session's command-line floor refuses a shell command that runs `namzu mcp approve` or `namzu acp --desktop` in every permission mode. These are guards against a model's shell doing it by accident or by an obvious route, not a sandbox: a process that detaches from the session and clears its environment, or a script the command line does not hold, is not seen, so keep a session's shell sandboxed from writing `.mcp.json` if you need a hard boundary. Run the approval in your own terminal.

`namzu acp --desktop` now refuses to start in a process that a running session started (for example a model's shell; the session marker, or a process above it carrying the marker, is what is checked), (and the command-line floor refuses to run it from a session's shell) since it answers plugin-install, marketplace, MCP-approval and settings consents from whatever is written to its input. The desktop app is unaffected.
