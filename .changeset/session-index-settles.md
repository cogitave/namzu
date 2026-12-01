---
"@namzu/sdk": patch
"@namzu/cli": patch
---

Starting the terminal no longer waits for the session index to re-read every log. A session id that exists under several project folders (a copied session folder) made two logs overwrite one row on every launch, so the index re-read thousands of logs each time; it now indexes one log per id, the one written last, and settles after the first open. The index catches up with the logs in the background (`openSessionIndex({ syncInBackground: true })`), and every listing, search and lookup waits for that catch-up. Nothing to change in your code.
