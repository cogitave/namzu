---
'@namzu/cli': patch
---

The terminal's prompt takes input about 300 ms sooner and the terminal uses about 70 MB less memory. The browser package was loading a second copy of the SDK (about a thousand files) next to the one built into the CLI; it now shares the CLI's copy. Nothing you configure changes. The browser tools behave as before; if you run the CLI on a Node older than 22.15 the second copy is still loaded, as it was. The terminal also saves its compile cache a couple of seconds after it opens, so closing it early no longer makes the next start slow.
