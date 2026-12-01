---
'@namzu/cli': patch
---

The terminal's answer to the start-up keyboard check is no longer typed into the message box. When start-up kept the process busy for more than 200 ms, a terminal such as Windows Terminal answered after the check had given up and `[?0u` appeared in the box. Both answers Namzu asks for (the keyboard check and the `auto` theme's background colour) are now dropped before keys are read, whenever they arrive and even when split across reads. Nothing to change on your side.
