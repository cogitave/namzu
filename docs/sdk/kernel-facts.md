---
type: Reference
title: Kernel facts - the data epoch and the desktop contract
description: The two numbers a host states in initialize (kernel.dataEpoch, kernel.desktopContract), the inventory of every on-disk format a kernel writes and of what an installed desktop application relies on, the tests that guard both, and when to raise each number.
resource: packages/sdk/src/constants/data-epoch.ts
tags: [sdk, cli, desktop, protocol, storage, compatibility]
status: stable
generated: { by: process:agent, at: 2026-11-12T00:00:00Z }
---

# Kernel facts: the data epoch and the desktop contract

An application that keeps its own copy of the engine up to date has to decide, before it runs a newer copy,
whether that copy is safe for it. The host answers that in `initialize`. This page explains the two numbers it
states, what each one protects, the inventories behind them, and the tests that make changing either on
accident hard. The bridge itself is described in [Agent client protocol](agent-client-protocol.md); the
application that reads the numbers is the [Desktop application](../cli/desktop.md).

## What `initialize` says

The answer to `initialize` carries one optional object:

```json
"kernel": { "engine": "62.13.0", "dataEpoch": 1, "commandLine": "51.1.0", "desktopContract": 1 }
```

| Field | Present | Source |
|---|---|---|
| `engine` | always | the SDK's own version (`VERSION`) |
| `dataEpoch` | always | `DATA_EPOCH`, an exported integer constant in the SDK |
| `commandLine` | when the host application says it | the host's `kernelFacts.commandLine`; `namzu acp` always says it |
| `desktopContract` | when the host application says it | the host's `kernelFacts.desktopContract`; only `namzu acp --desktop` says it, with `DESKTOP_CONTRACT` |

The SDK does not know which application hosts it. `ACPServer` takes an optional `kernelFacts`
(`AcpHostKernelFacts`: `commandLine`, `desktopContract`), and answers with only the fields it is given. A host
that gives nothing answers `{ "engine": ..., "dataEpoch": ... }`. The types `AcpKernelFacts` and
`AcpHostKernelFacts` are exported. A reader that does not know the object ignores it: the desktop application
reads `agentInfo.name`, `extensions`, `promptAttachments`, `promptOptions` and `promptPasted` by name and nothing else, and
nothing else in this repository validates the answer strictly.

## The data epoch

`DATA_EPOCH` (`packages/sdk/src/constants/data-epoch.ts`, starts at 1) says which generation of on-disk formats
an engine writes. Two engines with the same epoch can read and write each other's files. The desktop
application uses a newer engine it fetched itself only when its epoch equals the one inside the installer, so a
data format change reaches a person with an app release, and going back to the bundled engine can never strand
a conversation.

**Raise it** when an older engine can no longer safely read or write what this one writes: a stamped store
moves to a version the older one refuses, a format gains a field the older engine would drop and write back
without, or misread, or a file is renamed or moved. **Do not raise it** for a change an older engine ignores or
reads the same way. If you are unsure which it is, read the row for the format below: "an older engine meets a
newer one" says what happens today.

### The guard

Two tests list every stamped format with its current version:
`packages/sdk/src/__tests__/data-epoch-guard.test.ts` (the engine) and
`packages/cli/src/data-epoch-guard.test.ts` (the command line). Each scans its source for every
`const ...VERSION = <integer>`, every `defineSchema({ kind, current })` and a listed set of literal stamps. A
version that changes, appears or disappears fails with the rule: raise `DATA_EPOCH` when an older engine can no
longer safely read or write what this one writes; otherwise record the new value in the table and say why in the
same commit. The SDK test also records `DATA_EPOCH` itself, so raising it is a visible edit in two places.

The command line's test also lists the stamps of the capability packages it ships with (browser profiles,
the analysis cache). What the scan cannot see: a format stamped some other way than the three above, and a format with no stamp.
The first is added to the literal list when found. The second is the next section.

### Formats with no stamp

A format without a stamp is read by shape. What an older kernel does with a newer file then depends on the
reader: one ignores a field it does not know, another drops it when it rewrites the file, another treats a file
it cannot parse as absent and the next write replaces it. Nothing says "this file is from the future". The rule
for these: **a change to an unstamped format that an older kernel would misread or overwrite is a reason to
raise `DATA_EPOCH`, and the test cannot tell you so.** Adding a field an older reader ignores and never rewrites
is not. This change adds no stamps; where a format below says "none", that is the risk in plain words.

### Inventory

"Under `$HOME`" means `NAMZU_HOME` (default `~/.namzu`). Behaviour is read from the code at the time of writing;
a row that says "not checked" was not read.

Stores stamped through `defineSchema` (field `schemaVersion`) all follow `migrate` in
`packages/sdk/src/store/schema.ts`: a record from a newer schema is refused with a `SchemaVersionError` rather
than read, because reading it would drop the fields this build does not know and writing it back would lose them.

#### The session tree (engine)

| Format | Where | Written by | Stamp | An older engine meets a newer one |
|---|---|---|---|---|
| Session log | `projects/<slug>/<session-id>.jsonl`, and `<id>/subagents/<child>.jsonl` | engine, one writer at a time under the lease | `v` on every record (`SESSION_RECORD_SCHEMA_VERSION` = 1), hash-chained | refuses a record with another `v`; an unknown record type is kept only when the writer marked it `ignorable`, otherwise refused |
| Child session meta record | `<id>/subagents/<child-id>.meta.json` | engine, when a delegated run starts and ends | `v: 1`, `kind: 'child-session'` (strict) | refuses the file when it is parsed (`ChildSessionMetaSchema`); the child's own log wins, so the record is a convenience copy |
| Session lease | `<id>/lease.json` (a view) and `lease.<fence>.json` | engine | `v: 1`, `kind: 'lease'` | not checked beyond the shape check |
| Spill manifest and body | `<id>/tool-results/` | engine | `v: 1`, `kind: 'spill'` (log spills); `version: 1` (tool result spills) | not checked beyond the shape check |
| Checkpoint | `<id>/checkpoints/<id>.json` | engine | `v` (`CHECKPOINT_DOCUMENT_VERSION` = 1) | refuses: "Unsupported checkpoint version" |
| Token budget | `<id>/budgets/<turn>.json` | engine | `v` (`SESSION_TOKEN_BUDGET_VERSION` = 2) | refuses: "Unsupported token budget snapshot version" |
| Turn state | with the session | engine | `version` (`TURN_STATE_VERSION` = 1) | refuses with `TurnStateVersionError` |
| Tasks | `<id>/tasks/<id>.json` | engine | `schemaVersion` (`task-store` 2) | refuses a newer record (`SchemaVersionError`) |
| Goals | `<id>/goals/<id>.json` | engine | `schemaVersion` (`session-goal` 2) | refuses a newer record |
| Feedback | `<id>/feedback/<id>.json` | engine | `schemaVersion` (`feedback-store` 1) | refuses a newer record |
| Plan | `<id>/plans/plan.md` | engine | none | reads as text |
| File history | `<id>/file-history/` | engine | not checked | not checked |
| Session store files | `session.json`, `subsession.json`, `summary.json` | engine | `schemaVersion` (`session-store` 4) | refuses a newer record |
| Project document | `projects/<slug>/project.json` | engine, minted once | `v: 1`, `kind: 'project'` | not checked beyond the shape check |
| Root path index | `projects/root-path-index.json` | engine | not checked | not checked |
| Session index | `index.sqlite` | engine; derived from the logs | `PRAGMA user_version` (`SESSION_INDEX_VERSION` = 1) | any other version is rebuilt from the logs, never migrated |
| Memory | `projects/<slug>/memory/` (`index.json`, markdown notes) | engine and command line | `schemaVersion` (`memory-store` 1, `markdown-memory` 1; markdown records none while at 1) | refuses a newer record |
| Topic state and objective | topic directories | engine | `schemaVersion` (`topic-state` 1, `topic-objective` 1) | refuses a newer record |
| Scratch space | `$TMPDIR/namzu-<user>/<slug>/<session>/scratchpad/` | engine | none | scratch, not read back across engines |

#### Home level files (engine)

| Format | Where | Written by | Stamp | An older engine meets a newer one |
|---|---|---|---|---|
| Accounts | `accounts.json`, `accounts/` | engine | `version` (`ACCOUNTS_FILE_VERSION` = 1) | refuses the file ("no account was changed"); unknown keys inside a known version are kept on rewrite |
| Learning store | `learning.sqlite` (home, project and per-conversation copies) | engine and command line | `PRAGMA user_version` (`LEARNING_STORE_VERSION` = 3) | refuses: "this store reads version 3 only" |
| Learning experience store | `experience.sqlite` | command line | `PRAGMA user_version` (`LEARNING_EXPERIENCE_STORE_VERSION` = 1) | refuses |
| Learning guidance | `state.json` beside the store | engine | `schemaVersion` (`learning-guidance` 1; an earlier `resident-agenda` 6 is read to migrate) | refuses a newer record |
| Peer records | per-terminal record files | engine and command line | `v` (`PEER_RECORD_VERSION` = 1) | not checked beyond the shape check |
| Team config | `teams/<team>/config.json` under the Namzu home | engine and command line | `version` (`TEAM_CONFIG_VERSION` = 1) | reads as no team |
| Turn outcome snapshot | with the turn | engine | `v` (`SNAPSHOT_VERSION` = 1) | an unknown version reads as no snapshot |
| Pal definitions | pal store, `revisions/<n>.json` | engine and command line | `v: 1` | refuses the revision |
| Pal communication, activity, channels | `state.json`, `permission.json`, `subscription.json`, `route.json` | engine | `schemaVersion` (`pal-communication` 2, `pal-message-operation` 2, `pal-message-permission` 1, `pal-activity-subscription` 1, `pal-activity-subscription-permission` 1, `pal-channel-route` 1) and `v: 1` records | refuses a newer record |
| Shared session workspace | manifest of a shared workspace | engine | `schemaVersion: 1` | not checked beyond the shape check |
| Harness session journal | harness session directory | engine | `v: 1` | not checked beyond the shape check |
| Retention archive | `archive.json`, `messages.jsonl`, `summary.json`, `workspace.json` | engine | none seen | reads by shape |
| Workflow journal | `runs/<id>/workflow/journal.jsonl` | engine and command line | none; a `prev` hash chain | reads by shape |

#### Home level files (command line)

| Format | Where | Written by | Stamp | An older command line meets a newer one |
|---|---|---|---|---|
| Provider preferences | `preferences.json` | command line | `version` (`PREFERENCES_FILE_VERSION` = 3) | reads as "needs re-pick" (unsupported version); version 1 and 2 are migrated |
| Credentials | `credentials.json`, `api-keys.json`, `gemini-api-key.json` | command line | `version` (`CREDENTIALS_FILE_VERSION` = 1) | a record of another version reads as no key; the next save replaces the file |
| Trusted folders | `trust.json` | command line, Desktop | `version` (`TRUST_FILE_VERSION` = 1) | a newer version reads as unreadable: it trusts nothing and is never replaced unless the person starts a new list (the old file is kept in `backups/`) |
| Acknowledgements | `acknowledgements.json` | command line | `version` (`VERSION` = 1) | not checked beyond the shape check |
| Tool server approvals | `mcp-approvals.json` | command line | `version` (`FILE_VERSION` = 1; the `plugins` section, keyed by plugin id and server name, was added without a version change: an older Namzu keeps it as written) | a newer version reads as unreadable: it approves nothing and is never replaced unless the person starts a new list (`namzu mcp approve --new-list`; the old file is kept in `backups/`) |
| Goal gate approvals | `goal-gate-approvals.json` | command line | `version` (`FILE_VERSION` = 1; one entry per approved list, keyed by a hash of the folder and the list) | a newer version reads as unreadable: it approves nothing and `/goal approve gates <key>` refuses to replace it; the file name is a protected path, so a model's write to it is asked about |
| Installed plugins | `plugins/installed_plugins.json` | command line | `version` (`INSTALLED_PLUGINS_VERSION` = 2) | another version reads as unreadable: no installed plugin loads and the plugin commands refuse to write until the person fixes or moves the file; a command line older than this file ignores it |
| Plugin install manifests | `plugins/.install-manifests/<id>.json` | command line | `version` (`INSTALL_MANIFEST_VERSION` = 1) | another version stops only that plugin, reported as not verified; a command line older than this file never reads it |
| Tool server sign-ins | `mcp-oauth/<endpoint>.json` | command line | `version: 1` | a record of another version is ignored |
| Plugin settings | `plugin-settings/<plugin>.json` | command line | `version: 1` | a record of another version is ignored |
| Window layout | `workspaces.json` | command line | `version` (3; 1 and 2 are migrated) | a layout of another version reads as no layout; the next save replaces it |
| Memory usage | `memory-usage/<project>.json` | command line | `version` (`VERSION` = 1) | a record of another version is ignored |
| Skill usage | `skill-usage.json` | command line | `v` (1) | a file of another version, or one that does not parse, reads as empty and is replaced by the next recorded load |
| Spend ledger | `spend-ledger.json` | command line | `version` (`SPEND_LEDGER_VERSION` = 3) | a derived summary of the session logs; a missing, unreadable or other-version file is rebuilt from the logs, never migrated, and an older command line ignores it |
| Model cache | `cli/` model cache | command line | `version` (`VERSION` = 1) | a cache of another version is ignored |
| Catalogue snapshots | `cli/zen-catalogue.json`, `zen-catalogue-failed.json` | command line | none seen | read back by shape; a cache |
| Skill suggestions | `skills/.suggestions.json` | command line | `v: 1` | not checked |
| Learning generator | `generator.json`, `generator.lock` | command line | `version: 1` | not checked |
| Update state | `attempt-<install>.json`, `previous/` copies | command line | none | read by shape; the updater never acts on a kernel an application manages (see below) |
| Start-up record | `logs/startup.jsonl` | command line | none | one JSON line per recorded start (span names, millisecond times, mode, version, platform, WSL flag; no path, text or key), the last 20 kept, rewritten to its last 20 lines once it passes 32 KB; read by shape, a line that does not parse is skipped, and an older command line ignores the file |
| Memory notes | `MEMORY.md`, `USER.md`, typed memory `index.json`, `curation.jsonl` | command line | none | markdown and plain line logs; read by shape |
| Checkpoint manifest | checkpoints directory `turns/<id>.json`, `blobs/` | command line | `version` (`MANIFEST_VERSION` = 1) | a manifest of another version reads as absent |

#### Scheduled tasks (command line), under `schedule/`

| Format | Where | Stamp | An older command line meets a newer one |
|---|---|---|---|
| Job | `jobs/<id>.json` | `v` (`SCHEDULE_FORMAT_VERSION` = 3; 1 and 2 still written for jobs that use no newer feature), `kind: 'schedule-job'` | refuses a job above the version it knows (`ScheduleFormatError`) |
| State, claims, run results | `state/`, `claims/`, `runs/<id>/<run>.json` | `v` and `kind` | refuses a higher `v` |
| History | `history/<id>.jsonl` | `v` 1, 2 or 3 on each line | a line of another version is skipped |
| Daemon files | `daemon/lease.<fence>.json`, `endpoint.json`, `heartbeat.json`, `log/daemon-<day>.jsonl` | `v: 1` (endpoint and others), none on the plain logs | not checked |
| Service record, seen marker, environment | `service.json`, `seen.json`, `daemon.env` | `v: 1` on `service.json`; none on the others | not checked |
| Service index (name to home of each installed service) | `services.json` in the default home's `schedule/` | `v: 1` | an older command line never opens it |
| Script state and source deliveries | `store/script-state.ts`, delivery records | `v: 1` | not checked |
| Notes for the next run, staged edit | `notes/<id>.json`, `pending-edits/<id>.json` | `v: 1`, `kind: 'schedule-notes'` or `'schedule-pending-edit'` | an older command line never opens either folder; the job, state and history beside them read and write as before (`note-added`, `note-used`, `note-removed` and `edit-staged*` history lines are plain `job` lines to it), so the epoch stays |
| Proposals from a run | `proposals/<id>.json` | `v: 1`, `kind: 'schedule-proposals'` | an older command line never opens the folder; a note a run leaves carries the surface `run`, which an older reader's check skips, and a job a run paused carries `pausedBy: 'run'`, which no reader validates, so the epoch stays |
| Session loops | loops file of a session | `v: 1`, `kind: 'session-loops'` | not checked |
| Session pending input | `pending-input.json` of a session | `v: 1`, `kind: 'pending-input'` | an older command line never opens it; a file of another version is not read |
| Notification throttle | schedule notify file | `v: 1` | not checked |

#### Capability packages

The optional packages write a few things of their own. The command line ships with three of them, so the guard
for their stamps sits in `packages/cli/src/data-epoch-guard.test.ts` (`CAPABILITY_STAMPS`).

| Format | Where | Written by | Stamp | An older package meets a newer one |
|---|---|---|---|---|
| Browser profile descriptor | `browser/profiles/<name>.json` (mode 0600; the directories 0700) | `@namzu/browser` | `v: 1` | refuses: "The descriptor of browser profile is not readable"; the browser's own user data directory next to it is the browser's format |
| Browser profile lease | `browser/leases/<name>/<pid>-<session>.json` | `@namzu/browser` | `v: 1` | not read for its version; a lease whose process is gone is swept |
| Analysis index cache | a cache directory, one SQLite file per project root | `@namzu/analysis` | the version is in the file name (`SCHEMA_VERSION` = 3) and in a `schema` row | a file of another version is simply a different file; an older package builds its own and never reads the newer one |
| Computer-use helper | `computer-use/cua-driver/<version>/`, a downloaded program, checked before use | `@namzu/computer-use` | the pinned version is the directory name | a newer package downloads its own version beside it; only the cache directory is pruned of older ones, never a newer one |
| Computer setup state | `setup/` under the home (or `%LOCALAPPDATA%\Namzu\setup` on Windows): `image.json` (the image the computer was built from) and a restart marker | `@namzu/sandbox` | none; read by shape | a record that does not parse, or lacks a known field, reads as nothing recorded and the setup step runs again. This is the unstamped risk in plain words: a newer kernel that adds a step name an older one does not know makes the older one drop the marker |
| Remote sandbox backends (Docker, Kubernetes, Firecracker, container instances) | inside the sandbox, never under the home | `@namzu/sandbox` | none | not on the person's disk; a seed marker lives in the sandbox's own `.namzu/seed/` |
| Local file store | a folder chosen by the caller, one file per key | `@namzu/files` | none | plain bytes, no format of its own; the caller owns the layout |

The file router can serve those relative keys through `downloadByPath`.
For example, within an authorized thread, the default download roots let
`/mnt/user-data/outputs/report.txt` resolve to a registered
`outputs/report.txt` or `report.txt` key. An exact absolute key takes
precedence. If all exact key lookups miss, the router can resolve a unique
prefixed key such as `tenant-1/outputs/report.txt` by matching at a slash
boundary. Multiple suffix matches return `404 not_found`. The request path
must still be absolute and pass the root and traversal checks.

#### Inside a project folder

| Format | Where | Written by | Stamp | Older kernel |
|---|---|---|---|---|
| Project config | `namzu.config.json` | the person | none | read by shape |
| Project memory | `.namzu/MEMORY.md` | the person | none | text; the command line only reads it |
| Local permission settings | `.namzu/` local settings | command line | none | read by shape |

#### Not covered

Credentials of other programs that this one only reads, a package's own `package.json`, and files a person writes
(skills, commands) are not formats the kernel owns. Rows marked "not checked" were not read when this page was
written; a change to one of them is a reason to read the code and complete the row.

## The desktop contract

`DESKTOP_CONTRACT` (`packages/cli/src/desktop-contract.ts`, starts at 1, also exported from the package entry) is
told by `namzu acp --desktop` as `kernel.desktopContract`. The application is built with the range it accepts
and uses a newer command line only when the number is inside it.

**Raise it** only for a change an already installed application cannot live with: a method it requires or
probes removed or renamed, a notification it consumes renamed, a shape it validates strictly changed so that its
copy rejects it, a flag it passes refused, the folder layout it reads versions from moved, or something it hands
to the kernel (a resource folder, an environment variable) no longer meaning what it did. **Record the new value
without raising** for an addition an older application ignores (a new optional method, a new field it does not
read).

### The inventory

One data file holds it: **`packages/cli/desktop-contract/inventory.json`**. The Desktop app's own
`packages/desktop/src/main/desktop-contract.test.ts` reads it too and fails when the app's lists (what it announces, the
fields it reads, the required and optional methods, the notifications, the flags) and this file disagree, so something
the app starts relying on is recorded for the guard below. It records, as read from `packages/desktop/src`:

- the `initialize` request the application sends and the fields it reads from the answer (`initialize`; `client.capabilities` are named every time, and `client.optionalCapabilities` only when the app can do what the word promises: `namzu/browser-pane`, named when the setting leaves the agent's browser to the Browser pane and a window or display exists, and `namzu/schedule-card`, named by every app that can draw the confirmation card for a job the model proposes: an engine that does not see it never gives the model the `schedule` tool);
- the core ACP methods it uses (`coreMethods`);
- the nine extension methods it requires, without which it refuses the host (`requiredMethods`);
- the optional groups it probes, each a feature that is simply off when any method of the group is missing
  (`optionalGroups`: tasks, Pal communication, conversation actions, archived conversations, terminals,
  provider setup, project git, project pull request, tool servers, the user's own tool servers form (`userMcpServers`: `namzu/mcp/user-servers`, `namzu/mcp/save-user-server`, `namzu/mcp/remove-user-server`), the installed skills list (`skillsList`: `namzu/skills/list`), the skill catalog for the Customize page (`skillsCatalog`: `namzu/skills/catalog`, `namzu/skills/files`, `namzu/skills/read_file`, described in [Desktop host methods](../cli/desktop.md)), adding, making and removing skills (`skillsManage`: `namzu/skills/stage`, `namzu/skills/install`, `namzu/skills/create`, `namzu/skills/remove`), adding marketplaces and installing plugins (`pluginsManage`: `namzu/marketplaces/*`, `namzu/plugins/plan`, `stage`, `install`, `enable`, `update_check`, `update`, `uninstall`, `namzu/ops/cancel`), standing instructions (`standingInstructions`: `namzu/instructions/get`, `namzu/instructions/set`), saved memory (`savedMemory`: `namzu/memory/list`, `namzu/memory/read`, `namzu/memory/update`, `namzu/memory/delete`; both described in [Rows over files, not keys](../cli/desktop-settings.md#rows-over-files-not-keys)), conversation search, untrust, project
  changes, turn retry, abandon of a paused turn, undo, live input, Pals, Pal inbox, Pal computer control, the agent's browser in the Browser pane (`agentBrowserPane`: `namzu/browser/pane/event`, `namzu/browser/pane/state`, which the engine serves for the app's events about a tab), hooks view: `namzu/hooks/list`, described in [What runs by itself here](hooks.md#what-runs-by-itself-here-one-answer-for-a-program); scheduled jobs, read only (`scheduleView`: `namzu/schedule/jobs`, `namzu/schedule/job`, `namzu/schedule/history`, `namzu/schedule/service`, described in [Scheduled jobs, read only](../cli/desktop.md#scheduled-jobs-read-only)); scheduled jobs, four actions (`scheduleActions`: `namzu/schedule/pause`, `namzu/schedule/resume`, `namzu/schedule/run`, `namzu/schedule/delete`, described in [Scheduled jobs, four actions](../cli/desktop.md#scheduled-jobs-four-actions)); context panel: `namzu/session/context`, described in [Context panel](../cli/desktop.md#context-panel));
- the methods it calls without probing (`otherMethods`);
- the notifications it consumes, and the requests the host sends it (`notifications`; `requestsFromHost` holds `session/request_permission` and the three `namzu/browser/pane/*` requests, `open`, `cdp` and `close`, which an engine sends only to an app that named `namzu/browser-pane`; described in [The agent's browser in the pane](../cli/desktop.md#the-agents-browser-in-the-pane));
- the flags it passes: the host's `acp --desktop`, the terminal UI's `--provider --model --effort
  --permission-mode`, the hidden `--message` and a first message after `--`, and the short `computer status | setup | stop idle` commands (`flags`; `legacyVerbs` lists `stop-idle`, the spelling installed applications pass, which stays accepted but is left out of the help);
- the files it reads from the kernel folder: `dist/bin.js`, `package.json` and
  `node_modules/@namzu/sdk/package.json`, both for their `version` (`kernelFolder`);
- what it hands to the kernel: `ELECTRON_RUN_AS_NODE`, `NAMZU_PAL_COMPUTER_ENGINE` and
  `NAMZU_PAL_COMPUTER_BUNDLE` (a folder with a `manifest.json` naming the image), and `NAMZU_HOME`, which both
  read (`environment`);
- a digest per exported shape of the small files the application mirrors by hand (`shapes`):
  `src/terminal/protocol.ts`, `src/commands/desktop-usage-feed.ts` (the notification and its shape),
  `src/commands/desktop-outcome-feed.ts`, `src/commands/desktop-host-schedule.ts` (the answers to the four `namzu/schedule/*` reads) and `src/config/hooks-report.ts` (the answer to `namzu/hooks/list`,
  versioned by `HOOKS_REPORT_VERSION`; a field added to it only needs the new digest recorded);
- the closed sets of string values a reply or notification carries and a Desktop reader compares against a
  fixed list (`enums`): a task's status, an undo turn's status, a file's undo action, reason and result, a
  provider's state and how it is connected, a Pal inbox message's phase and source, a live input's status, a
  saved memory's origin and state, an extension's state, a hook's state, origin and type, the engine browser's
  state, a scheduled job's state and who paused it, the schedule service's status, a changed file's status and a
  background job's status. Each key is `<method or notification>.<field path>`; `engine` names the source the members are read from; `members`
  is what that source holds; `tolerated` maps a member the reader deliberately does not handle to the reason
  its fallback is right.

The speech runtime runs inside the application and hands the kernel nothing, so it has no row.

### The guard

`packages/cli/src/desktop-contract.test.ts` starts the host in this process the way `namzu acp --desktop`
builds it (`desktopServerExtensions` is the one place the table is assembled) and checks meaning, not text:

- every recorded method, in every group, is offered by the host; a removal or a rename fails;
- every recorded notification name equals the constant the host sends it under;
- the terminal methods the application probes as one group are exactly the host's terminal methods;
- `acp --desktop` is accepted by the host's own argument parser (`parseAcpArgs`, which the command's handler
  uses) and any other argument refused; each terminal UI flag is an option line of the program's generated help,
  and `--permission-mode` refuses a word it does not know; every permission word the application passes is one `--permission-mode` takes; the
  `computer` verbs and flags are documented;
- the files exist where the application reads them; the Pal computer folder is read as the application
  provides it; the engine names are still the ones the host accepts;
- a `desktop` host answers `kernel.desktopContract` equal to `DESKTOP_CONTRACT`, a plain host answers none, and
  `DESKTOP_CONTRACT` equals the number recorded in the inventory;
- each mirrored shape matches its recorded digest. The digest is taken over the printed declaration with
  comments and formatting removed, so a comment or a formatting edit does not move it, and a changed member or
  a renamed constant does.

- each recorded closed set still has exactly the members recorded. The members are read from the engine's
  own declaration by `src/__fixtures__/enum-members.ts` (a type alias or interface property, following an
  alias into the file it imports), so there is no hand-typed copy to drift. A value the engine writes inline
  gets a named type where the payload is built (the Pal inbox source is `PalInboxSourceKind` in
  `src/pals/desktop-communication.ts`, which each payload site `satisfies`): a value written at a site that is not
  in the type fails to compile, and a member added to the type fails the test below. A member added or removed
  fails with the field, the source and what to do.

`packages/desktop/src/main/desktop-contract-enums.test.ts` is the other half. For each recorded set it sends
every member through the Desktop reader in an otherwise valid payload: the reader must return the member as
itself, or the member must be listed under `tolerated` and the reader must be seen to fall back for it (a stale
`tolerated` entry fails too). It also sends a value that is in no list and requires that it does not come back
as itself, so a reader that passed any string through cannot satisfy the first check. A new engine member
therefore fails the engine test until it is recorded, and then fails the Desktop test until a reader handles it
or the inventory tolerates it, with a reason.

The map is not complete, and it was found by searching the readers, so it may miss a set. These closed sets are
read by Desktop and are **not** recorded, so a new member of any of them is not caught by either test:

- MCP server states and origins (`MCP_STATES`, `MCP_ORIGINS` in `src/main/operator.ts`, inside a private reader);
- the Pal inbox start state and the other Pal communication fields besides the two recorded;
- extension pages and slots (`src/shared/extension-ui.ts`), and an extension's licence kind, indicator level and
  background hosting (`src/shared/extensions-view.ts`);
- the context panel's `measuredBy`, `source` and `stored` (`src/shared/context-protocol.ts`) and the usage
  notification's `contextMeasuredBy` and `compaction` (`src/shared/usage-protocol.ts`);
- a scheduled job's active run status, kind and workspace, and a history entry's kind
  (`src/shared/schedule-protocol.ts`), and the creation card's fields (`src/shared/question-protocol.ts`);
- the Customize screens' catalogue states, scopes, layouts, phases and per-action outcomes
  (`src/shared/customize-protocol.ts`), and the settings catalogue's `confirmWhen`, `turnedOffBy` and `source`
  (`src/shared/config-settings-protocol.ts`);
- the engine answers read in `src/main/operator.ts` that are checked inline: a request result's status and
  cause, the model list view state, an input's window kind, the project compare operation
  (`src/main/project-compare.ts`) and the Pal computer outcome (`src/main/pal-computer-lines.ts`);
- the outcome verdicts (`src/shared/outcome-protocol.ts`) and the terminal view's effort and engine ids
  (`src/shared/terminal-view.ts`);
- a history turn's status and a history tool call's status (`src/shared/history-work.ts`), a saved memory
  change's outcome (`readSavedMemoryOutcome` in `src/shared/memory-protocol.ts`), a pull request's review state
  (`src/main/operator.ts`), a model's group (`src/main/model-list-store.ts`), a file tool's write operation
  (`WRITE_OPERATIONS` in `src/shared/tool-facts.ts`) and the effort lists in `src/main/operator.ts`.

Some of these are read inside a function with no small reader to call, some are values Desktop writes back
rather than ones the engine sends, and some have a small reader and simply are not recorded yet. Recording one
means giving it a reader the test can call (if it has none), adding it to `enums` with its engine source, and a
probe in `desktop-contract-enums.test.ts`.

A failure states the rule: breaking for an already installed application means raise `DESKTOP_CONTRACT` (and
record it in the inventory); additive means record the new value in the inventory. The failure prints the new
digest.

What the test does not do: it does not read the application's own source, so a name the application starts using
is not in the inventory until someone adds it, and the sets in `rpc-client.ts` are not compared with the file.
A Desktop test that reads the inventory and compares it with `REQUIRED_EXTENSIONS` and the probe lists is the
other half and is not part of this change.

## The command line's own updater and a managed kernel

The terminal's background updater classifies where the running copy lives and replaces only layouts it owns.
A copy inside the installer (`.../resources/cli`) was already classified `desktop` and left alone. A kernel the
application keeps in its own data folder, `<app data>/kernel/versions/<version>`, is classified `desktop` as
well, on Windows-style and POSIX paths, whether it runs under the application's own program (the Electron flag)
or a plain node. `desktop` is a silent kind: nothing is checked, announced or replaced
(`packages/cli/src/integrations/auto-update/install-kind.ts`, with tests).

## When to touch what

| You changed | Do |
|---|---|
| A stamped format's version, or added a stamped format | update the guard table; raise `DATA_EPOCH` if an older engine can no longer safely read or write it |
| An unstamped format an older kernel would misread or overwrite | raise `DATA_EPOCH`; add a stamp in a later change |
| Removed or renamed a method, notification or flag in `inventory.json` | raise `DESKTOP_CONTRACT` and record it; changeset says what an installed app must do |
| Added a method, group or notification the app will use later | record it in `inventory.json` |
| Added a member to a closed set the app reads (`enums`) | record it; teach the Desktop reader or list it under `tolerated` with the reason |
| Changed a mirrored shape | if the installed app's copy would reject it, raise `DESKTOP_CONTRACT`; record the digest |
