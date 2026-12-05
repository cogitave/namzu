---
'@namzu/cli': minor
---

The model picker no longer shows an empty list when a provider's live model list is slow. It waits 30 seconds instead of 3, opens at once on the last good list of that provider and account (or on Namzu's pick), marked as refreshing, and swaps in the live list when it arrives. On a timeout or failure it says so and offers Ctrl+R to ask again. `namzu providers list --json` rows gain `modelsSource` (`live`, `cached` or `none`), `modelsCachedAt` and `modelsAgeSeconds`; a provider that answered before no longer reports an empty `models` array. A script that read only `models` needs no change; one that treated a non-empty `models` as live should check `modelsSource`. New file `model-listings.json` in the Namzu home.
