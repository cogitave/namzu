---
type: concept
title: SDK and CLI test scratch directories
description: Where the source-checkout test runners keep temporary files and Unix socket fixtures.
resource: scripts/test-scratch-root.mjs
---

# SDK and CLI test scratch directories

The SDK and CLI test runners create a private `nz-<id>` directory for each run.
Workers get `TMPDIR`, `TMP`, and `TEMP` pointing at its `t` subdirectory. The
runner removes the directory after workers exit.

On Unix, the runner tries the inherited temporary base, then `/tmp` and
`/private/tmp`. It resolves each base to its canonical path and requires the
full `t` path to fit within 50 UTF-8 bytes. This leaves room for fixture
subdirectories and socket names on macOS. If no candidate fits and can be
created, set `TMPDIR` to a short writable directory before starting the run.
On Windows the runner uses the system temporary base for its scratch files.
