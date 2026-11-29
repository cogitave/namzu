---
'@namzu/sdk': minor
'@namzu/cli': minor
---

New agents screen, and the left arrow now opens it. Pressing `←` on an empty message box used to open the workspaces screen (a sidebar beside tiled panes); it now opens a list of every workspace with its sessions, and under each session the workflows, agents, teammates and background shell tasks it is running, each with what it is doing, whether it needs you and how long ago it changed. `namzu agents` opens the same screen, and `namzu workspaces` still works and opens it too. Up and down move over the rows, Enter opens a session full screen (`←` on its empty message box comes back, Esc returns to the session you came from), typing filters the rows, Enter in the box starts a new session in the focused workspace with what you typed as its first message, `?` shows the keys, and the footer reads `← for agents`. The tiled panes are still there: `ctrl+b p` shows them from the list and `ctrl+b a` comes back.

To keep the earlier screen behind the left arrow and both commands, set `tui.workspacesScreen` to `sidebar` (Settings > Terminal, Agents screen). That value is on its way out and is removed in the next major release. If something you do depends on the sidebar being the first thing `←` shows, set it now.

`@namzu/sdk` adds the optional `detail` field to `PeerRecord`: one line (at most 160 characters) of what the session is on, the question it waits on or else the last line of its latest reply, written only inside a workspaces host. A plain sub-agent whose tool call waits on you now shows as needing approval, with the tool and its target, and the mark rises to its session.
