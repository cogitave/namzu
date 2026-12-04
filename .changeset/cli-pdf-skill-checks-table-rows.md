---
'@namzu/cli': patch
---

The built-in `pdf` skill now tells the model never to read a table without `pdftotext -layout`, to treat a wrapped or empty cell as part of its own row, to look at the page picture and match a row there before stating any value from it, and to say plainly when a value comes only from extracted text. Before, a cell could be read from a neighbouring student's row and given as fact. Nothing a caller does has to change.
