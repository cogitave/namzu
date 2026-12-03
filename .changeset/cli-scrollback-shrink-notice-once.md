---
'@namzu/cli': patch
---

Making the terminal narrower while Namzu shows a reply no longer leaves a second, cut-off copy of the one-time model-window notice (or of any other line near the top of the live area) above the redrawn screen. After a resize the terminal is asked which row its cursor is on, so the rows it pushed into its scrollback while wrapping the live area again are recognised and not written a second time; a terminal that does not answer within 200 ms is drawn for as before. Nothing you type is held back while the question is open, and a terminal that never answers is not asked about again after one second: keys such as Ctrl+F3 reach the message box as before.
