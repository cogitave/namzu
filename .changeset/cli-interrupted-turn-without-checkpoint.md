---
'@namzu/cli': minor
---

A headless turn interrupted before its first checkpoint (Ctrl+C in the first seconds, a crash, a kill) no longer leaves its conversation unusable. `-c`, `-r` and `exec -r` close that turn as abandoned with a one-line notice and start the new turn instead of exiting 75, and `namzu drain` closes it (reported in a new `abandoned` list) instead of reporting `noCheckpoint` on every run. A turn that has a checkpoint is refused and continued as before. If a script depended on exit 75 for a conversation whose turn never checkpointed, it now gets the new turn. New: `namzu drain --abandon` closes the active turn without continuing it, and `--tenant` and `--project` may be left out because they are read from the session; the recovery command in the 75 message and the interrupt message is now printed in full (`namzu drain --store <home> --session <id>`) and runs as printed.
