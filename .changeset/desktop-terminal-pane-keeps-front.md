---
'@namzu/desktop': patch
---

Opening the Terminal pane no longer flashes the shell over the conversation, and a second shell opened right after it (Ctrl+Shift+`) is no longer pushed behind the conversation by a late "put the conversation back". The pane's shell now joins the group behind the tab in front in one change, so Ctrl+Tab from the last shell returns to the conversation as expected. A size change that reaches a terminal that has already closed, ended or moved to another window is now ignored instead of logging a host error, and the model and engine lists are no longer requested for a conversation of a project other than the one on screen while you switch tabs (the host still refuses such a pair).
