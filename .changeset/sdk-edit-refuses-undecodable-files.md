---
'@namzu/sdk': patch
---

When `edit` or `notebook_edit` refuses a file because it is not UTF-8 (a UTF-16 or UTF-32 body, or an invalid byte sequence), the message now names the file and points at `bash` for a conversion such as `iconv -f UTF-16 -t UTF-8`, and the file is left untouched. No file that could be edited before is refused now, so nothing needs changing on upgrade; code that matched the old "not readable as text" wording for these two tools should match `is not UTF-8 text` instead.
