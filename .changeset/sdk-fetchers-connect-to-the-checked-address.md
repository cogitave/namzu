---
'@namzu/sdk': minor
'@namzu/cli': patch
---

The web fetchers connect to the address they checked. `web_fetch`, the hooks module's `$.http.fetch` and plugin and catalog downloads resolve the name once per hop (the first address and each redirect), refuse a private or loopback answer, and connect to those addresses with the original name kept for `Host` and TLS, so a name that answers publicly to the check and privately to a second lookup (DNS rebinding) no longer passes. New exports: `checkedAddresses`, `pinnedFetch`, `pinnedLookup` and the types `AddressCheckOptions` and `PinnedRequest`. A custom `fetch` given to `GuardedFetchProvider` receives the checked addresses as `pinnedAddresses` in the request init; one that ignores them keeps the old gap. `git clone` of a plugin source is pinned too: Git is told to connect to the checked addresses (`http.curloptResolve` over https, `HostName` with `HostKeyAlias` over ssh; Git older than 2.37 ignores the https setting). Requests that go through a proxy are not pinned, and the pinned transport does not present the client certificate set with `NAMZU_CLIENT_CERT`; nothing else to change.
