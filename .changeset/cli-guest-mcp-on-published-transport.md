---
'@namzu/cli': patch
---

A Pal computer's guest MCP servers now run on the published `SandboxStdioTransport` from `@namzu/sdk` instead of a private copy; behaviour is unchanged except that the refusal for a request over 1 MiB now reads "This sandbox MCP request exceeds the 1 MiB write limit; nothing was sent."
