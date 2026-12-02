---
'@namzu/desktop': patch
---

The app carries the engine library it was built with: the installer packs `@namzu/sdk` and `@namzu/computer-use` from the source tree instead of downloading their published versions, so an installer built before those versions are published no longer fails, and one built from an unreleased fix carries it.
