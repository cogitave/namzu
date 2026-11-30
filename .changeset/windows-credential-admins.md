---
'@namzu/cli': patch
---

Fix a start-up refusal on Windows machines whose default file permissions name the Administrators group, such as company-managed ones: "grants access to an account other than yours (BA) — refusing to keep a credential there". Namzu now removes that group, and any logon session or other group the new file inherited from its creator, from credential files as it already did for folders, secures the home folder before the first file is created, and, only if the group still reappears on a file, accepts it with a one-line notice (once per file) while other accounts stay refused. Nothing to do on your side; if you see a refusal naming another account, the message now says which one.
