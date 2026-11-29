---
'@namzu/cli': minor
---

Four slash commands take the argument people reach for. `/cost` now shows the total of the replies finished in the open conversation under the latest reply. `/resume <session id or words>` opens the list already narrowed (a session id or the start of one matches), and a full id of a conversation in this folder opens it at once. `/copy 2` offers the answer before the latest, `/copy 3` the one before that. `/fast on|off` and `/ultrafast on|off` set the tier instead of toggling it; with no argument they toggle as before. Nothing is removed: `/fast sideways` and other unknown words still print the usage line, now `Usage: /fast [on|off]`, and `/fast on` and `/fast off`, which used to be refused with `Usage: /fast`, are now accepted.
