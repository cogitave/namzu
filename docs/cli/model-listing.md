---
type: Reference
title: A slow model list
description: What the model picker and `providers list --json` do when a provider's live model list is slow or fails, where the last good list is kept, and the Ctrl+R retry.
resource: packages/cli/src/integrations/providers/model-listing-cache.ts
tags: [cli, providers, model-picker]
status: stable
---

# A slow model list

A provider's live model list can take several seconds (a subscription route
was measured at 5.9 s). A slow list never leaves the picker empty.

## In the model picker

- **A saved list shows at once.** If this provider and account answered
  before, the picker opens on that list, marked
  `Showing the list saved 2 hours ago. Refreshing it…`, and the live list
  replaces it when it arrives. The row under the cursor stays under it when
  the live list still has it.
- **Nothing saved.** The picker shows `Asking <provider> what it has…` for
  three seconds, then opens on Namzu's pick for the provider, marked
  `Still asking <provider> for its models`, and the live list replaces it.
- **The wait is 30 seconds** (`PICKER_LISTING_DEADLINE_MS`), not 3. Nothing at
  start-up waits on the list; it is asked only when the picker opens.
- **A timeout or failure says so** (`OpenAI did not answer in time.` or the
  plain reason) before showing **Ctrl+R** to ask again. The saved list stays
  usable, or the picker shows Namzu’s pick when there is no saved list.

## Where the last good list is kept

`model-listings.json` in the application home (`NAMZU_HOME`), one list per
provider and account. The account is a short digest of the subscription
account id, the key or the server address; no credential, path or account name
is written. Ids, names, prices and windows only; at most 48 lists of 512
models. A file that cannot be read or written costs only the cache.

## `namzu providers list --json`

Each row carries `modelsSource`: `live` (the provider answered), `cached` (it
did not answer in time or failed, so `models` is the last good list, with
`modelsCachedAt` in ISO 8601 and `modelsAgeSeconds`) or `none` (nothing was
ever saved). A detected provider that answered before never reports an empty
list. With a saved list the command waits 3 seconds for the live one; without
one it waits 30. Providers are asked at the same time. The command saves
successful lists before it exits. The picker displays live results while
their lists are being saved.
