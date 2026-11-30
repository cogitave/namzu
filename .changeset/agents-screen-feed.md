---
'@namzu/sdk': minor
'@namzu/cli': minor
---

A session inside a workspaces host now lists its own agents, workflows, teammates and background shell tasks in the live record it already writes, so the host can show them under the session. Nothing is drawn from it yet and nothing you run changes.

`@namzu/sdk` adds the optional `agents` field to `PeerRecord` (at most 40 rows of id, parent, kind, state, a name, one line of detail and a time; no prompt, transcript or output) and exports `PEER_AGENTS_MAX` and the `PeerAgentNode` type. A record without the field reads as no agents, and an older reader drops it. The CLI writes it only inside a workspaces host, at most once a second and only when the list changed, and loads the code for it there alone. A record file that is a link, owned by another user or over 256 KiB is no longer read by `readPeerRecord` and `readPeerRecords`, and an `agents` list that does not fit its bounds is dropped on its own instead of hiding the whole record.
