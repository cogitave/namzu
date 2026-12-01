---
'@namzu/cli': minor
---

`namzu mcp add json <name> -` reads the server entry from standard input instead of from an argument. An entry written as an argument is visible in the shell's history and in the process list of every other user of the machine, so a token or header value inside it leaks there; piping the object in keeps it out of both. The piped object passes the checks the inline form applies, so a refusal reads the same either way, and empty, malformed or unreadable input is refused with nothing saved.
