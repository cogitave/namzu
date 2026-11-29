---
'@namzu/sdk': minor
'@namzu/ag-ui': patch
'@namzu/desktop': patch
---

Command output no longer shows terminal escape codes in Desktop or to an AG-UI client. Since the kernel started passing a command's output on as it was printed, Desktop's live tool row and the adapter's `TOOL_CALL_RESULT` (and `fromNamzuMessages` for stored results) carried colour, cursor and link codes as text, and a progress bar as every one of its redraws. Both now show plain text with a bar at its last frame. `@namzu/sdk` adds the export `plainTerminalText(text)` they use; a host of your own that shows output can call it too. `@namzu/ag-ui` now needs an `@namzu/sdk` that has this export.
