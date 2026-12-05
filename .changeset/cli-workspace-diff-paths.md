---
"@namzu/cli": patch
---

Fix TUI `/diff` to display non-ASCII filenames correctly and keep their hunks under the right file. Git prefix and color settings no longer hide the patch. The command also reports changes before the first commit and lists all untracked files with repository-relative paths when run from a subfolder.
