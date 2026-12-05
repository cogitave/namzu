---
type: Reference
title: The session index
description: The rebuildable index over every session log under NAMZU_HOME — SqliteSessionIndex where node:sqlite loads, ScanSessionIndex elsewhere — what it answers, how it stays current, and why deleting it loses nothing.
resource: packages/sdk/src/store/session-index/index.ts
tags: [sdk, storage, sessions, sqlite, index]
status: stable
generated: { by: process:claude-code, at: 2026-09-21T00:00:00Z }
---

# The session index

The [session log](session-log.md) is the source of truth: one append-only file
per session. Listing sessions, finding a session's turns, or searching across
them by reading every log would be slow, so the SDK keeps an index beside the
logs, `$NAMZU_HOME/index.sqlite`. Every row in it is derived from log records
and nothing is written to it directly, so deleting it loses nothing: the next
open rebuilds it.

The index holds the opening of every prompt and the full text of tool results
and replies, so it is readable by its owner only, like the logs. A new index is
built in a file created with mode 0600 (SQLite gives its journal the same
mode), in a folder created with mode 0700 when the folder is missing; an
existing folder keeps its mode. Every open narrows an index file an earlier
version left wider, and an `-journal`, `-wal` or `-shm` file beside it, to
0600 when the current user owns it. Windows keeps its own access lists.

```ts
import { openSessionIndex } from '@namzu/sdk'

const index = await openSessionIndex() // home defaults to resolveNamzuHome()
const recent = await index.listSessions({ rootsOnly: true })
index.close()
```

`openSessionIndex({ home?, path?, backend?, syncInBackground?, syncOnDemand? })` picks the backend. With the
default `backend: 'auto'` it opens `SqliteSessionIndex` when `node:sqlite`
loads (Node.js 22.13 or newer; `sqliteAvailable()` says whether it does), and
otherwise `ScanSessionIndex`, which reads the logs into memory and gives the
same answers.

With `syncInBackground: true` (SQLite only) the call returns once the file is open
and at the current version, and the catch-up with the logs runs behind it; every
read (`getSession`, listings, searches, external names) waits for that catch-up,
so none sees a half-synced index.

With `syncOnDemand: true` (SQLite only) opening does no session work at all: a
missing or out-of-date index is created empty at the current version, and the
first read brings the relevant rows current. A read for a known session
refreshes its log. `listChildren(parentId)` refreshes the parent and each
listed child's session metadata. If a child has no indexed row, the listing
waits for a full catch-up, as do reads for an unknown session and reads that
need the whole index. A write (`indexSession`,
`refresh`, `sync`) never starts the catch-up, only waits for one that is
already running, so the first message of a conversation does not pay for
reading every log. `index.syncPending` is true from open until a read starts
the catch-up, so a caller that is about to make a person wait can say so. The
terminal and every other CLI entry point open their index this way, and start
time no longer scales with the number of logs.

One session id speaks through one log. When the same id exists under several
project folders (a session folder copied around), discovery keeps the log written
last, the first by path on a tie, so an unchanged home is fresh on every later
open instead of two logs overwriting each other's row each time. The copy that
is written to next becomes the one listed.

The SDK's own floor is Node.js 20, and importing it never loads
SQLite.

## What it answers

| Method | Answer |
|---|---|
| `getSession(id)`, `listSessions({ slug?, rootsOnly?, includeArchived? })` | Sessions: parent and root, depth, title, archived, `idle`/`running`/`paused`, and where the log is and how far it was read |
| `listTurns(sessionId)` | A session's turns: status, stop reason, times, tokens, cost, a 200-character preview of the prompt, and `origin.kind` |
| `listChildren(sessionId)` | The child sessions a parent log names (`ChildSessionSummary`), with the child's own row once its log is indexed |
| `listPendingDecisions({ sessionId? })` | Decisions parked turns are waiting on, with their checkpoint and deadline. `namzu drain` and `drainParkedTurns` start here. |
| `batches({ sessionId? })` | Groups of children spawned together, from `child_session_spawned.batch` |
| `resolveExternal(protocol, kind, externalId)`, `listExternalRefs(sessionId)` | Which session a caller-side id (an AG-UI thread, an A2A context, an ACP or desktop session) names. Any string is accepted. |
| `searchEvidence({ … })` | Full-text search over message and tool text (FTS5 in SQLite), with the session, turn and seq of each hit |

A host server resolves a caller-side id with `resolveExternalSession({ index,
protocol, externalId })`: an id that is an existing session, then an id a
session already claimed, then a new session whose `origin` claims it.
`resolveA2AContext(contextId, index)` does the same for an A2A `contextId` and
returns the context id to echo on every task and event. Both are exported from
`@namzu/sdk`.

The index cannot see leases, so an interrupted turn reads `running` here. The
session log itself (`activeTurn()`) is what tells `running`, `paused` and
`interrupted` apart.

## How it stays current

- **Derived only.** Rows come from records. `external_refs` in particular
  comes only from `session_started.origin`, `turn_started.origin` and
  `session_updated.externalRefs`, which is what lets a mapping survive a
  rebuild.
- **Stale sessions are re-read.** Each session row records the log's byte
  length and the hash of its head record. `staleness(location)` compares
  them with the file: `fresh`, `grown` (appended since; the index continues
  from its head), `truncated` or `rewritten` (the session is re-derived from
  seq 1), `unindexed` or `missing`. `refresh` acts on the answer and `sync`
  does it for every log under a home.
- **Rebuilt, never migrated.** An index that is missing, or at a
  `PRAGMA user_version` other than `SESSION_INDEX_VERSION` (1), is rebuilt
  from the logs into a temporary file and renamed over the old one. Two
  processes rebuilding at once both finish; one index remains, complete.
  The version is read through a connection that may write, so a hot journal
  left by a process that died mid-write is rolled back instead of being read
  as "not a database"; only SQLite's own "corrupt" or "not a database" answer
  starts a rebuild, never a busy or unreadable file. Before the rename the
  old file's exclusive lock is taken, which waits out a peer mid-write and
  leaves no journal of the old file to be played into the new one. Once it
  holds that lock a rebuild that is not forced re-reads the version and
  leaves a current index alone, so concurrent rebuilders never replace each
  other's finished file. If a peer keeps the index locked for about ten
  seconds, `open` throws a `SessionIndexError` ("in use by another process")
  rather than replacing a file that is being written.
- **Replaced under an open session.** A session that outlives a rebuild by
  another process holds the old, unlinked file. It notices that the file at
  its path is a different one (before each read and write, and on
  `SQLITE_READONLY_DBMOVED`), reopens it once, checks the version and
  carries on; its statement cache is dropped with the old connection.
- **Incremental writes** take `BEGIN IMMEDIATE`, so two writers never
  interleave a session's rows.

## Replacing the old session stores

`SqliteSessionStore` and `sessions.sqlite` are gone, and with them the
`SessionStore` message methods (`appendMessage`, `replaceMessages`,
`loadMessages`, `loadSessionMessages`). Messages are written only by the turn
recorder, into the session log, and read with `foldSessionMessages`; listing
is this index. An existing `sessions.sqlite` is not read: `namzu state`
reports it as legacy.
