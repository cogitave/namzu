---
'@namzu/desktop': patch
'@namzu/sandbox': minor
'@namzu/cli': patch
---

The Windows installer no longer carries the 323 MB Pal computer image: it carries the image's manifest, and the first time a Pal's computer is needed Namzu downloads the archive from the Desktop release, checks its size and SHA-256 against that manifest, loads it, checks the loaded image id and deletes the archive. The Pal row shows the download size before anything starts and the bytes done while it runs; an interrupted download continues where it stopped, and a file with the wrong digest is deleted and fetched once more before a plain "try again" sentence. A PC that already loaded the image downloads nothing, and an installer that still carries the archive beside its manifest loads that file as before.

`@namzu/sandbox` (minor): a Windows setup plan for a PC without the image now has a `download-image` step before `load-image`, so a caller that switches over `WslcSetupStepKind` or `WslcSetupFailureCode` should handle `download-image`, `image-download-failed` and `image-download-corrupt` (a caller that only prints the step's label, as `namzu computer setup` does, needs nothing else). `readiness.image.bundled` is now set whenever the manifest is readable and carries `archivePresent`, which says whether the archive lies beside it; it was absent when the archive was missing. New exports: `downloadPalImage`, `palImageUrl`, `PAL_IMAGE_RELEASE_URL`, and an `imageSource` option on the setup entry points (`baseUrl`, `fetch`) to point the download elsewhere. `loadWslcImage` takes an optional `archivePath`.
