---
"@namzu/cli": patch
---

A finished command's output is drawn in the colour it was printed in on the scrolled transcript, instead of showing the escape code as literal `\u{001b}[0;32m` text. Nothing to change on your side; the model still reads the raw output.
