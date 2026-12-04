---
"@namzu/sdk": patch
---

Fix image-heavy compaction by using visual token estimates and replacing excess images in the kept tail with short placeholders. Tool captions and call/result pairs survive the image edit, and durable history retains the originals.
