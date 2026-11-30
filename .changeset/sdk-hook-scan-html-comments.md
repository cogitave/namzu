---
"@namzu/sdk": patch
---

A plugin hooks module that uses `<!--` or a line-start `-->` to hide code from the scan is now refused. The runtime reads those as comments and the scan did not, so the consent summary could show less than the module did. Ordinary uses are unaffected: the markers inside strings, templates, regexes and comments, and `while (n --> 0)`, still load. The hooks worker also freezes the prototypes its own errors inherit from, so nothing set on them survives into later hook calls. If a module of yours is refused for this, remove the HTML-style comment.
