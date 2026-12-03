---
'@namzu/cli': minor
---

A command typed with `!` now gets an answer. When it ends, the command, its output and its exit are added to the conversation as a message and Namzu replies to it at once, as it would to a message you sent; a command that ends while a reply is running waits behind that reply, and a command you stopped starts no reply. The output stays in the conversation, so later messages and a resume still have it (before, the model saw it for one turn, with your next message, and lost it after). Nothing breaks, but a `!` command now costs a model turn. To keep the old behaviour set `tui.respondToShellCommands` to `false` (Settings, Terminal, "Reply to shell commands"): the output then goes to the model with your next message.
