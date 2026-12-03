---
'@namzu/cli': minor
---

Terminal shortcuts can now be changed. `/keybindings` creates `keybindings.json` in the Namzu home with a commented starting point (comments and trailing commas are allowed, so removing the `//` in front of any one line turns it on) and opens it in your editor; list an action under its context with a key, a chord (`ctrl+x ctrl+s`), a list of keys, or `null` to unbind it. Saving applies the change at once. Entries that cannot be used (unknown action, bad key, a key another action already has, or the reserved `ctrl+c`, `ctrl+d`, `ctrl+z`) are reported once and ignored, and `/doctor` lists them. `/help keys` shows your keys. Nothing changes until you create the file; every default stays as it was.
