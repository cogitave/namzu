---
"@namzu/files": patch
---

Fix path downloads for files stored under a directory prefix. When exact keys miss, the router serves a unique slash-delimited suffix match and returns 404 if multiple records match.
