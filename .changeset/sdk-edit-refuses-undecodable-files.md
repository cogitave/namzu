---
'@namzu/sdk': patch
---

`edit` and `notebook_edit` now say why a file whose bytes are not UTF-8 is refused: the message names the file, says the file was not changed, and shows a conversion to run with `bash` (`iconv -f UTF-16 -t UTF-8 source.txt > converted.txt`). A body that begins with a UTF-16 or UTF-32 byte-order mark is reported as that, rather than as anonymous binary data. A NUL byte is valid UTF-8, so a file that contains one is still edited in place.
