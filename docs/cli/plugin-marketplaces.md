---
type: Reference
title: Marketplaces and downloads
description: Adding a marketplace from a repository or an https address, refreshing it, how an address is read, how Git and downloads are run safely, the sources a catalog entry may name, pins, sparse checkouts, the block list and the update that shows what changed in what runs.
resource: packages/cli/src/integrations/plugins/fetch/index.ts
tags: [cli, plugins, marketplace, git, download, security, pins]
---

# Marketplaces and downloads

A marketplace is a catalog of plugins. [Install plugins](plugin-install.md)
covers the install itself and the marketplaces that are a folder or a `.json`
file on this computer. This page covers the ones that are downloaded: a Git
repository or a hosted `marketplace.json`, and the plugins their catalogs
point at.

In Desktop, **Discover** searches plugin names and descriptions regardless of
case or accents and treats I, İ, ı and i as equivalent.

```
namzu plugin marketplace add <owner/repo | https://… | git@host:path | folder | file.json>
                             [--ref <ref>] [--sparse <path>...] [--scope user|project|local]
                             [--dry-run] [--yes] [--cwd <dir>] [--json]
namzu plugin marketplace update [<name>] [--json]
namzu plugin update <id> [--yes | --accept-surface <sha256>] [--json]
```

Nothing is downloaded until you have said yes, nothing downloaded is run, and
nothing runs in the background: the commands above are the only things that
fetch.

## How an address is read

`marketplace add` reads what you typed in a fixed order, without touching the
disk or the network:

1. `user@host:path[.git][#ref]`, the form `scp` and Git use for ssh: a Git
   repository.
2. `https://…`. An address ending `.git`, or containing `/_git/`, is a Git
   repository. `https://github.com/owner/repo` is GitHub's. On gitlab.com and
   bitbucket.org an `owner/repo` path is rewritten to the clone address. Any
   other https address is a hosted `marketplace.json`. `#ref` after a repository
   address names a branch, tag or commit.
3. `./`, `../`, `/`, `~` or `C:\`: a folder or a `.json` file on this computer
   (see [Install plugins](plugin-install.md)).
4. `owner/repo`, with `#ref` or `@ref`: GitHub.

Anything else exits 64 with `Not a marketplace address. Use owner/repo, an
https:// address, or a folder path.` These are refused before anything else
happens: `http://` and `file://` addresses, an address with a user name,
password or query (`Remove the sign-in details from the address; Namzu uses
your own Git setup.`), a page inside a GitHub repository (`/tree/…`, `/blob/…`),
a hosted `marketplace.json` with a `#ref` (it is one file, not a repository),
and a network share. A value that starts with `-` is never an address, and a
ref or a path that Git could take for an option is refused.

`--ref` sets or replaces the ref of a Git source; `--sparse` (one or more
folders, up to the next option) checks out only those folders and the folder of
the catalog itself, so a large repository costs a part of its size. Both are for
a repository and are exit 64 for a folder, a file or a hosted catalog. Write
the address first: every word after `--sparse` up to the next option is a
folder.

## Adding, and what you are asked

1. **The block list and the allow list.** `plugins.blockedMarketplaces` and
   `plugins.allowedMarketplaces` are checked before anything is fetched. A
   match on the block list exits 77 with `Adding this marketplace is turned off
   in your settings.`; a source the allow list does not name exits 77 with
   `Adding this marketplace is not allowed…`. A folder or file on this computer
   is a source too. See [The block list](#the-block-list) and
   [The allow list](#the-allow-list).
2. `--dry-run` stops here: it prints the normalised source and the notice and
   does no I/O.
3. With no terminal and no `--yes` the command exits 75 with `A marketplace can
   run code. Add --yes to confirm that you trust <source>.` and has fetched
   nothing.
4. The repository or catalog is fetched into `plugins/.staging/` and read. A
   repository without the catalog is exit 65, `… is not a marketplace`; a
   name that breaks the rules (see [Install plugins](plugin-install.md#marketplaces))
   is exit 65 too.
5. **The consent.** You see what you are adding, from what was fetched:

```
Add marketplace "team-tools" from github.com/acme/team-tools?

Plugins from a marketplace can run programs on this computer, with access to
your files. Namzu does not control this marketplace or its plugins, and its
owner can change them later. Add only marketplaces you trust.

  Owner:    Acme Tools
  Plugins:  14 (3 cannot be installed here)
  Commit:   4f1c0a2  (main)

You will see what a plugin does before you install it.
Add this marketplace? [y/N]
```

   `--yes` accepts it (the text goes to standard error). A no is exit 1 and
   leaves nothing behind. The second consent, for each plugin, is the install
   preview.
6. The same name from the same source exits 0, `already added; nothing
   changed.` (and declares it at this scope if it was not). The same name from
   another source is exit 65; when it is the same repository at another ref or
   folder set, the message says that (the added ref and the one asked for).
7. The fetched folder moves to `$NAMZU_HOME/plugins/marketplaces/<name>/` (a
   clone keeps its `.git`; a hosted catalog is saved where the common plugin layout keeps its catalog), `known_marketplaces.json` gets the source,
   the commit, the time and the consent, and the scope's `extraKnownMarketplaces`
   gets an entry. Auto-update is off.

The result says how many Git LFS files the repository holds (their content is
not downloaded; they stay small pointer files) and how many submodules it lists
(none is downloaded). `--json` has `commit`, `lfsPointers` and `submodules`.

A marketplace you downloaded is Namzu's copy, and `marketplace remove` removes
it; a folder you pointed at is never touched.

## Updating

`marketplace update [<name>]` refreshes the catalog of one marketplace or of
all. It never installs or updates a plugin.

| Source | What it does |
|---|---|
| Repository | Fetches a fresh shallow copy aside and swaps it for the old one, so a copy edited in place cannot interfere. The old copy goes to the trash folder that `plugin prune` empties. Prints `updated 4f1c0a2 to 77be9d1 (3 new, 1 changed)`. |
| Repository pinned at a commit (`#<40 or 64 hex>`) | Does nothing: `pinned at 4f1c0a2`. A refresh never moves it. |
| Hosted catalog | Fetches it again and says what is new and changed, or `already up to date`. |
| Folder or file | Reads it again: `re-read (14 plugins)`. |

After each marketplace it names the installed plugins whose catalog entry now
has another version, with the command that updates them. One failure does not
stop the rest: the exit is 69 at the end, and each failure is named. A
marketplace that now calls itself by another name is not updated. A copy whose
folder is not under `plugins/marketplaces/` is never replaced.

`--json` has `results`, one row per marketplace: `name`, `outcome` (`updated`,
`up-to-date`, `pinned`, `re-read`, `failed`), `message`, `from`, `to`,
`newPlugins`, `changedPlugins` and `newer`.

Some marketplaces are never fetched by an update at all, and the reason only
showed when one was attempted. `/status` now names each of them — a remote
source the block list or the allow list refuses, or one pinned at a commit —
with the sentence `marketplace update` would print for it, and shows no such row
when every marketplace is one a refresh would update. A folder or file
marketplace is never named: `marketplace update` reads one again without
consulting the lists, so its catalogue is refreshed either way.

## Where a plugin comes from

A catalog entry's `source` is one of these. Each download goes through the same
module as a marketplace, with the same limits.

| `source` | Meaning |
|---|---|
| `"./plugins/ledger"` | A folder in the marketplace. The plugin is copied from Namzu's copy of the marketplace, and the install records the marketplace commit. A hosted catalog has no folders: such an entry is marked not installable. |
| `{ "source": "github", "repo": "owner/repo", "ref"?, "sha"? }` | A repository. |
| `{ "source": "url", "url": "https://…/x.git", "ref"?, "sha"? }` | A Git address (https, ssh or the `user@host:path` form). |
| `{ "source": "git-subdir", "url", "path", "ref"?, "sha"? }` | A folder of a larger repository. Only that folder (and the files at the top) is checked out. A `path` that leaves the repository or names no folder is refused. |
| `{ "source": "archive", "url": "https://…/x.zip", "sha256"? }` | A zip over https. The plugin may be at its top or one folder down. |
| `npm`, `command`, and any entry with `headers` or `headersHelper` | Not installable here. They would run a package manager or another program to get the code. The entry is listed with the reason, and `install` exits 69. |

A **pin** holds a plugin at a commit. `sha` (40 or 64 hex) is fetched by its id,
not by following a branch, and the checkout must be at it or the install stops
with exit 65; a `sha` that does not exist on the host is exit 66. Without a
pin the entry follows its `ref`, or the default branch. `sha256` on an archive
is checked against what arrived and a mismatch exits 65 before anything is
unpacked; with none, the preview says `This download is not pinned to a digest.`
and the digest covers it. A marketplace is pinned by a commit id as its ref (see
Updating).

A plugin copy is made from the fetched files without `.git`. The install preview
adds a note when the repository holds Git LFS files or submodules, and its
headline names the commit: `Install ledger 1.2.0 from team-tools (commit
9ab3c1d)?`. The commit is recorded as `gitCommitSha` in the install record.

## Updating a plugin

`namzu plugin update <id>` reads the plugin again from where its catalog entry
points (it does not refresh the catalog; run `marketplace update` first) and
compares what would now run with what you accepted. If the version is the same
and so is everything that runs, it says `up to date`. If only a version
changed, or only files that cannot run changed, it applies after printing the
summary. If anything that runs changed (a hook, a server, a script, a
pre-approved tool, a file with a program extension or an execute bit), the new
preview comes back with the change marked, and you are asked again. `--yes`
accepts what is displayed, `--accept-surface <sha256>` only the surface with
that digest, and with neither and no terminal the command exits 75 having
changed nothing. A declined update removes the staged copy. The old version stays,
marked, for a conversation that has it open; `plugin prune` takes it a day later.
A pinned plugin is updated by changing its `sha` in the catalog and refreshing
the marketplace.

## How a fetch is made safe

One module, `integrations/plugins/fetch/`, makes every download.

**Git** is the system `git`, started with an argument list and never a shell.
Its environment is the one you have, with every `GIT_*` variable removed, and
then: `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL` at the null device, so no
system, global or XDG Git configuration is read (an `insteadOf` rule, a
credential helper or a filter driver of yours cannot change a fetch);
`GIT_TERMINAL_PROMPT=0` and an empty `GIT_ASKPASS`, so a credential prompt
cannot appear (an ssh address still uses your own ssh keys and agent; an https
address is fetched without sign-in); `GIT_SSH_COMMAND` in batch mode with host
keys checked;
`GIT_ALLOW_PROTOCOL=https:ssh`; and `GIT_LFS_SKIP_SMUDGE=1`. The command line adds
an empty `credential.helper`, `core.hooksPath` pointed at the null device, `core.fsmonitor=false`,
`core.symlinks=false` (a link in the repository arrives as a plain file holding
its target), `protocol.ext.allow=never`, `protocol.file.allow=never` and
`transfer.fsckObjects=true`, so an object that fails Git's integrity checks
(including a `.gitmodules` that names a command to run) is refused. A clone is
`--depth 1 --no-tags --single-branch --no-recurse-submodules`, with `--branch`
for a branch or tag, a fetch by id for a commit, and a blob-less partial clone
with a sparse checkout for `--sparse` and `git-subdir`. The address is always
after `--`. The clone runs with its working folder inside the staging folder,
never the folder Namzu was started in. Git is always run with
`http.followRedirects=false`, since a redirect Git follows by itself cannot be
checked: a repository that has moved (GitHub answers a renamed one with a
redirect) fails with an error until its catalog entry names the new address. The
configuration switch-off needs Git 2.32 or later (`GIT_CONFIG_GLOBAL`); an older
Git still reads the global files, so keep Git current on a managed machine.

Only https and ssh addresses are accepted, and an address whose host is
`localhost`, a `*.localhost` name or an IP address inside this computer's own
network (loopback, private, link-local, in any spelling) is refused before Git
starts. The host is also resolved (an ssh host and the scp form included) and the
clone is refused (exit 77) when it resolves to such an address or cannot be
resolved; behind an HTTPS proxy (`HTTPS_PROXY` or `HTTP_PROXY` holding an http or https address, and the host not named by `NO_PROXY`) a name
only the proxy can resolve is let through for https, since this computer's lookup
says nothing about where the proxy connects. Between that lookup and Git's own
connection the name could be answered differently (DNS rebinding); the check
narrows what a catalog can reach, it does not pin the address. A run is stopped after 120 seconds
(`NAMZU_PLUGIN_GIT_TIMEOUT_MS` changes it, at most 600 000) by killing its whole
process group, or its process tree on Windows, and its result is given once Git
has ended (or five seconds after the kill). The folder it writes into is
measured every second and the run is stopped past 512 MiB or 100 000 files
(exit 65, "larger than Namzu takes"). Git runs in a group of its own, so when
Namzu is stopped by SIGINT, SIGTERM or SIGHUP, or exits, it kills every live Git
and removes the folder it was filling. Its output is kept to 1 MiB. A catalog's
`ssh://` address whose user name starts with a dash or holds control characters
is refused.

**https** downloads (a hosted catalog, an archive) send a plain request with no
cookies or sign-in; follow at most five redirects, none to an address that is
not https; refuse the first address and every hop that the block list names (a
GitHub content host such as `codeload.github.com` counts as `github.com`) or
that is inside this computer's own network, after the name is resolved (a
loopback, private, link-local, shared-address or cloud metadata address, or a
name that cannot be resolved; behind an HTTPS proxy a name only the proxy can
resolve is allowed, a literal address never), so a catalog cannot point a download at an
internal service; stop at 10 MiB for a catalog (30 seconds) and 200 MiB for an archive
(120 seconds); and take a catalog only if it is JSON or plain text. An archive
goes through the shared zip reader with the plugin limits (5 000 entries, 256 MiB
unpacked, a ratio of 100, no path that climbs out, and on every platform no name
that is unsafe on Windows: a device name such as `CON`, `NUL` or `COM1`, a part
ending in a dot or a space, a colon). An archive is written to a file as it
arrives and its files are written out one at a time, so it is not held in
memory twice.

Everything before your yes is written only under `plugins/.staging/`, and what
is fetched is never run. A plugin is copied from a clone with its own limits
(20 000 files, 256 MiB, links and special files skipped, modes normalised).

### Errors, in words

| You see | Exit | Meaning |
|---|---|---|
| `Git is needed for this address. Install Git and run the command again.` | 69 | There is no `git` program. |
| `Repository not found or not accessible…` | 66 | The address does not exist, or your own Git setup may not read it. Namzu cannot ask for a password. |
| `Could not reach <host>.` | 69 | The network or the name did not answer. |
| `Git took longer than N seconds and was stopped…` | 69 | The timeout. |
| `That branch, tag or commit does not exist in the repository.` | 66 | The ref. |
| `The repository failed Git’s integrity checks…` | 65 | `fsckObjects` refused it. |
| `The download does not match the digest…` | 65 | An archive's `sha256`. |
| `… is not a marketplace` | 65 | No catalog where one belongs. |

## The block list

`plugins.blockedMarketplaces` lists addresses that `marketplace add`,
`marketplace update`, every download from a marketplace and every install from one
refuse (exit 77). An entry is one of:

| Entry | Names |
|---|---|
| `*` | every source, a folder or file on this computer included |
| `owner/repo`, `host/path` | that address |
| `owner/*`, `host/path/*` | everything under it |
| `example.com` | that host and every subdomain of it |
| `*.example.com` | every subdomain of that host, not the host itself |
| `/work/market`, `file:/work/market` | that folder or file and what is under it (`/` names every local source) |
| `{ address: "owner/repo", ref: "v1" }` | that repository at that branch, tag or commit id (see [Entries bound to a ref](#entries-bound-to-a-ref)) |
| `{ hostPattern: "^git\\.corp\\.example$" }` | every source whose host the regular expression matches (see [Pattern entries](#pattern-entries)) |
| `{ pathPattern: "^/work/" }` | every folder or file source whose path the regular expression matches |

An entry is compared with the source's normalised address (lowercase, no scheme,
sign-in details, port or `.git`, no trailing dot on the host, no `www.` on
github.com, gitlab.com and bitbucket.org, repeated slashes collapsed;
`ssh://git@host/x`, `host:443/x` and `git@host:x` read as `https://host/x`). Every
address that belongs to one GitHub repository (`codeload.github.com`,
`raw.githubusercontent.com`, `api.github.com/repos/…`, `ssh.github.com`, and a
page, archive or release asset under `github.com/owner/repo/…`) reads as that
repository. The list also applies to the address of a plugin entry, so a blocked
repository cannot be reached through an allowed marketplace, and to **every
redirect hop** of a download.

A git address is refused when it holds a backslash or a control character, or when the host the
URL parser reads differs from the host Git reads (the text after the last `@` of the authority),
so a spelling cannot hide the host that is contacted from the checks.

A plugin installed straight from a folder or file (`plugin install <folder>`) is a local
source too: the install is refused when the block list names its path or `*`, or when an
allow list is set and does not name it. Such a plugin is judged again at every load by the path
its install manifest records, so a list set later turns it off like any other.

It applies to what is already installed too: a plugin whose marketplace's recorded
source is blocked now is not loaded (it is reported as skipped) and `plugin enable` refuses to turn it on; `plugin disable` still works.
The key is read from your user config and the managed file only: a project or local
file that carries it is ignored. The lists of the user and managed layers are
joined: a layer can add to what is blocked and none can remove an entry another
layer set.

```yaml
plugins:
  blockedMarketplaces:
    - acme/*
    - example.com
```

### Entries bound to a ref

An `{ address, ref }` entry names a repository (`owner/repo`, `owner/*` or `host/path`, never `*`, a
bare host or a path) and a branch, tag or commit id.

- **In the block list** it covers a source asked for at exactly that ref. It also covers a source
  pinned to a commit id when the entry names a branch or tag, because a commit cannot be shown to lie
  outside a branch without asking the host; an entry that names a commit id covers only that commit.
  A catalog entry's `sha` counts as a pin. A source with no ref reads the default branch and is not
  covered by an entry that names a ref: to refuse the repository, write the entry without `ref`.
  An entry with no `ref` covers every ref, as the string form does.
- **In the allow list** the ref is compared strictly, both ways. An entry with a ref admits only a
  source at that ref. An entry with no ref (`owner/repo`, `owner/*`, `host/path`, as a string or as
  `{ address }`) admits only a source with no ref: a source pinned to a branch, tag or commit id is not
  admitted by it. To admit a pinned source, list each ref with its own `{ address, ref }` entry.
  Entries that name no repository (`*`, a bare host, `*.host`, a path, a pattern), in either spelling, look at no ref.

The ref is a branch, tag or commit id Namzu would pass to Git; anything else is refused when the
settings load.

```yaml
plugins:
  blockedMarketplaces:
    - address: acme/tools
      ref: main
```

### Pattern entries

`{ hostPattern }` is a regular expression over the host of a remote source (`github.com` for a GitHub
repository, the host a git or https address contacts), and `{ pathPattern }` one over the path of a
folder or file source. A host pattern never matches a folder, and a path pattern never matches a remote
source. Host matching ignores letter case; path matching follows the file system (see below).

A block pattern is tried against both the host a download contacts and the repository host Namzu
folds it into, so `^raw\.githubusercontent\.com$` blocks a raw catalogue link and `^github\.com$`
blocks it too. An allow pattern is tried against the host actually contacted, so an address on
`raw.githubusercontent.com` needs a pattern that admits that host.

- **In the allow list** the pattern must match the **whole** host or path (it is anchored at both
  ends), so `git\.corp\.example` does not admit `git.corp.example.evil.net`.
- **In the block list** it matches **anywhere** in the host or path, so an unanchored pattern blocks
  more, not less. Write `^` and `$` when you mean the whole.

A pattern is refused when the settings load, and Namzu does not start with it, if it does not compile
or is longer than 200 characters. Namzu does not try to judge from the text whether a pattern can
backtrack for very long (`(a|a)+$`, `a*a*a*b`); it limits the match instead. Each match is cut off after
50 milliseconds, and a host or path longer than 1,024 characters is not matched at all. In either case
the pattern counts as unusable for that source: the block list refuses it and the allow list does not
admit it. A pattern that reaches the check regardless of this (a settings bug) does the same.

On macOS and Windows, where paths are compared without regard to letter case, `pathPattern` is too:
`^/Users/Shared/Approved/` matches `/users/shared/approved/x` in a block list. On Linux it keeps its case.

In an allow list the whole path must match, so write `^/Users/Shared/Approved/.*` (a pattern that
ends at the folder, such as `^/work/`, admits nothing). A path is tested as Namzu resolves it
(absolute, with `/` separators and links followed), never as typed, so a Windows pattern is written
over `c:/approved/.*`, not `C:\\Approved\\`.

Both new forms apply on every route the string forms do: adding, refreshing, installing from and
updating a marketplace, every catalog entry's own address, a folder or file install, and an installed
plugin at load. They are read from the user and managed files only, as the lists are.

## The allow list

`plugins.allowedMarketplaces` is the managed file's list of the only marketplace
sources that may be added, refreshed or installed from. It takes the same entries
as the block list. When it is set, a source it does not name is refused (exit 77,
`… is not allowed`), a folder or file on this computer included unless a path entry
or `*` names it, and an empty list admits nothing. The block list still wins over
it. It names marketplaces: the plugins an allowed marketplace lists are not held
to it one by one (the block list still applies to each), and a download's redirect
hops are checked against the block list only, since a host legitimately hands a
download to a content host. A plugin installed from a marketplace the list no
longer names is not loaded and cannot be turned on. It is read from the managed
file only: a user, project or local file that carries it has it dropped.

`plugins.disableLaunchSources: true`, also managed-only, makes the launch flags that
add plugins or tool servers for one run exit 64: `--plugin-dir` and `--mcp-config`
(`--plugin-dir is turned off by your organization settings.`), so nothing can be
added around the two lists. `--strict-mcp-config` alone only removes servers and
stays allowed. A `--settings` layer that carries `mcpServers` is refused the
same way (it names `--settings`, and the run does not start); other `--settings`
values are unaffected.

With either list set, an installed plugin whose marketplace is not recorded on this
computer, or whose record cannot be read, is not loaded and the plugin says its
source cannot be checked: with a list active, a source nobody can read is not
assumed to be allowed. A plugin installed from a folder or file is still judged by
the path its install manifest records. With no list set nothing changes.

```json
{ "plugins": { "allowedMarketplaces": ["acme/*", "git.corp.example"], "disableLaunchSources": true } }
```

## The customisation lock

`plugins.lockCustomization`, managed-only like the two above, limits what a session customises itself
from to **plugin, managed and built-in sources**. It is `true` (every surface below), `false`, or a
list of the surfaces to lock:

| Surface | What a locked session stops using |
|---|---|
| `skills` | skills and custom commands from `~/.namzu`, `~/.agents` and the project's `.namzu/skills`, `.namzu/commands`, `.agents/skills` and `skills/` |
| `agents` | agent files from `~/.namzu/agents` and the project's `.namzu/agents` |
| `hooks` | hook entries from the user, project and local files, a profile and a launch layer (`--settings`), and the hooks of a skill or agent file of the person's or the project's |
| `servers` | `mcpServers` from the user, project and local files, the project's `.mcp.json`, a profile and a launch layer (`--settings`); `--mcp-config` is refused (exit 64) while it is locked |

What stays: the managed file's own entries and servers, what plugins ship (their skills, commands,
agents, hook entries and servers, judged by the marketplace lists above) and the built-in skills. A
name that is not one of the four surfaces is refused when the settings load: it would lock nothing.
A list that names some surfaces leaves the others as they were. The setting is dropped from the user,
project and local files, so none of them can unset it. `--plugin-dir` is not part of the lock: a launch folder is judged by no list, so a person can still
carry their own skills, agents, hooks and servers in with it. Set `plugins.disableLaunchSources: true`
as well to close that. It composes with the marketplace lists: they
decide which plugins may exist, this decides that nothing else customises the session.

`namzu skills list`, `namzu mcp list`, `namzu hooks` and `/status` say which surfaces are locked, so a
missing skill or server is not a mystery.

```json
{ "plugins": { "allowedMarketplaces": ["acme/*"], "lockCustomization": ["skills", "hooks", "servers"] } }
```

## Tests

The fetch tests never use the network. Git runs against a bare repository in a
scratch folder through the `allowFileProtocol` option (a parameter that only
tests pass); https is a server bound to `127.0.0.1` through `allowLoopbackHttp`,
which only tests pass; an address is rewritten to either with `rewriteUrl`, and
one that is not mapped goes nowhere. Timeouts are driven by fake timers and an
injected process runner.
