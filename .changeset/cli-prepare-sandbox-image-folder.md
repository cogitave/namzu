---
"@namzu/cli": patch
---

Fix fresh sandboxed sessions failing to start when image generation is available. Namzu prepares the private session image directory before passing it to the sandbox.
