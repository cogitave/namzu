---
'@namzu/sdk': patch
---

`edit` and `notebook_edit` now refuse a file whose bytes are not UTF-8 — a UTF-16 or UTF-32 byte-order mark, an invalid sequence, or bytes that do not re-encode to themselves — and leave it untouched, instead of decoding it lossily and writing the replacement characters back. The refusal names the file and points at `bash` for a conversion such as `iconv -f UTF-16 -t UTF-8 source.txt > converted.txt`.
