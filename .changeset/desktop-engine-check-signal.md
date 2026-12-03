---
'@namzu/desktop': patch
---

When the check of a newly downloaded engine could not finish, the log now says which signal ended it (for example "signal SIGSEGV") instead of "no code". On Linux the check also no longer decodes an image with the engine's image library, which crashed under Electron's own copy of glib and made the app refuse every new engine there; Windows is unchanged.
