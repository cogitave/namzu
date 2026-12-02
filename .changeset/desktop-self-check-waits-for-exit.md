---
'@namzu/desktop': patch
---

The engine update check no longer leaves a `namzu-engine-check-*` folder in the temporary folder. The check used to stop the engine it was testing and delete that engine's scratch folder while the engine could still be writing into it, so the delete sometimes failed and the folder stayed. It now waits for the engine to exit first and retries the delete where Windows still holds the files. Nothing needs to be done; folders left by earlier versions can be deleted by hand.
