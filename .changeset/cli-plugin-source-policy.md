---
"@namzu/cli": minor
"@namzu/sdk": minor
---

Plugin source policy now holds where it used to be bypassed, and plugin downloads refuse the inside of the machine.

What changes for you if you use `plugins.blockedMarketplaces`: `*` now blocks every source (it blocked nothing before), a bare host such as `example.com` also covers its subdomains, `*.example.com` is accepted, and a folder or file on this computer can be blocked by path (`*`, `/work/market`, `file:/work/market`). Every address that belongs to a GitHub repository (`codeload.github.com`, `raw.githubusercontent.com`, `api.github.com/repos/...`, `ssh.github.com`, pages and archives under `github.com/owner/repo/...`) reads as that repository. The list is checked on every redirect hop of a download, on installs from a marketplace (a local entry of a blocked marketplace is no longer installable), and against what is already installed: a plugin whose marketplace source is blocked now is not loaded and `plugin enable` refuses it. If a block list you rely on now blocks more than you meant (for example `*` or a bare host), narrow the entry.

New managed-file-only settings, dropped from user, project and local files: `plugins.allowedMarketplaces` (the only marketplace sources that may be added, refreshed or installed from; an empty list admits nothing) and `plugins.disableLaunchDirs` (`--plugin-dir` exits 64). Unset, nothing changes.

Plugin downloads (catalogs and archives) now refuse an address that is, or resolves to, a loopback, private, link-local or cloud metadata address, on the first request and on every redirect; a catalog that points at an internal https server will be refused (exit 77). Git addresses whose host is `localhost` or an IP literal inside the machine are refused; a Git server reached by name still works. Git no longer reads system or global Git configuration and runs no credential helper (an https repository that needed your credential helper will now be reported as needing sign-in; ssh keys still work), clones from inside the staging folder, and does not follow redirects while a block list is set. Zip entries with Windows-unsafe names (`CON`, `NUL`, `COM1`, a part ending in a dot or space, a colon, composed/decomposed duplicates) are refused on every platform, and an archive is written to disk as it downloads and unpacked one file at a time instead of being held in memory twice.

`@namzu/sdk`: the hooks module's `$.http.fetch` is https only (plain http only to loopback in a test option), checks every redirect hop against private addresses after DNS resolution, and drops `Metadata`-style and `Host` request headers. New export `privateAddressProblem` for callers that do their own fetching.
