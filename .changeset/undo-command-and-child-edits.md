---
"@namzu/cli": minor
"@namzu/desktop": patch
---

Undo can restore files changed by foreground commands and blocking child agents in a Git checkout. Desktop shows the reply result line and Undo for such replies, shows which changes came from commands or delegated work and lists files Undo could not save. Workspace capture is enabled by default. Set `NAMZU_CHECKPOINT_WORKSPACE=0` before starting Namzu to disable it.
