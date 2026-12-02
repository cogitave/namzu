---
'@namzu/cli': major
---

`namzu mcp add json <name> -` reads the one JSON object that describes a tool server from standard input. A token or header value written into that object as a command-line argument is visible in the shell's history and in the process list of every other user of the machine; the piped form keeps it out of Namzu's own arguments, and so out of both, though a secret written into the command that produces the input (an `echo`, say) is still in that command's history and arguments. The object passes the checks the inline form applies, so a refusal reads the same either way, and empty, malformed or unreadable input is refused with nothing saved.

This changes the meaning of one existing invocation, because `-` in the JSON slot already had one. `namzu mcp add json node -` used to save a server called `json` whose command was `node`, with `-` as its argument; it now saves a server called `node` from standard input. A server called `json` whose command ends in a literal `-` still works, with its command written after `--`: `namzu mcp add json -- node -`. An explicit `--` always starts the command, so it turns the standard-input form off as well: `namzu mcp add json -- -` saves a server called `json` running the command `-`.
