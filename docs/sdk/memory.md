---
type: Reference
title: Structured memory
description: Durable typed records — one Markdown file per memory or JSON — with a generated index, lexical search, lifecycle tools and bounded optional recall into a model request.
resource: packages/sdk/src/types/memory/index.ts
tags: [sdk, memory, storage, retrieval]
status: stable
---

# Structured memory

`MemoryStore` holds historical records for later use. Saving a record, finding
it in search and adding it to a model request are separate operations. SDK hosts
choose their store, register the tools they permit, and opt into automatic recall
through `prepareStep`. The CLI makes those choices for its project scope; its
[curated markdown files](../cli/memory.md) are a separate memory surface.

## Store and scope

`InMemoryMemoryStore` keeps records in the current instance.
`MarkdownMemoryStore({ directory })` keeps one Markdown file per memory in that
exact directory, with a generated `MEMORY.md` index beside them (see
[Markdown memory files](#markdown-memory-files)).
`DiskMemoryStore({ baseDir })` persists them beneath `<baseDir>/memory/`, with
a JSON index and individual content files. A fresh instance or another
cooperating process reads the same records when given that directory. Each
operation of either disk store reloads what is on disk rather than relying on a
previous process-local snapshot.

The host owns isolation. `MemoryStore` methods do not take a tenant, project or
session ID, and a metadata tag does not enforce access control. Bind the store
to the authorized scope before exposing it to tools or recall. The CLI uses the
project's state directory, so separate sessions in that project share records.

| Operation | Result |
| --- | --- |
| `create(params)` | New active record, returning index entry and content with an opaque memory UUID. |
| `list(params?)` | Matching index entries and `totalCount` before the result limit. With `maxScanned`, `totalCount` covers only the scanned candidate page when `truncated` is true; `nextScanOffset` continues from that page. |
| `get(id)` | Full content, format and optional metadata, or `undefined`. |
| `getRecord?(id)` | Current `{ entry, content }` snapshot, or `undefined`. |
| `update(id, updates)` | Updated index entry, or `undefined` when absent. |
| `delete(id)` | Whether the record existed and was removed. |

### Conditional updates and deletion

The built-in stores also implement `ConditionalMemoryStore`. Its
`getVersionedRecord(id)` returns `{ entry, content, revision }`, where `revision`
is an opaque token for the complete logical record, including body and metadata.
Pass that token to `updateIfRevision(id, updates, revision)` or
`deleteIfRevision(id, revision)`. If the record changed or disappeared, either
method throws `MemoryRevisionConflictError` without applying that change. Read
the record again before retrying. The token is derived from the record, not
stored in its file, so existing JSON indexes and Markdown frontmatter need no
migration. It detects content edits even when `updatedAt` stays the same or two
writes happen in one millisecond. Do not interpret or persist the token as a
timestamp or monotonically increasing number.

The in-memory store fingerprints structured-clone snapshots, including BigInt,
Map, Set, Date, typed arrays and cyclic metadata. A view's revision includes
its entire accessible backing buffer, not just its visible slice. A view backed
by `SharedArrayBuffer` or a resizable `ArrayBuffer` cannot receive a stable
synchronous revision and is refused for conditional writes. Direct resizable
`ArrayBuffer` metadata includes its resize attributes in the revision. If a legacy in-memory record
contains metadata whose full value cannot be fingerprinted synchronously (for
example a Blob), `getVersionedRecord` refuses to issue a token. `read_memory`
still returns that record without a revision; a conditional update cannot be
claimed for it. Remove that metadata or use an unconditional correction before
requesting another revision. Values that cannot be structured-cloned, such as
functions, already cannot be returned by `getRecord`.

`MemoryStore.update` and `MemoryStore.delete` retain their existing behavior for
callers that do not supply a revision: the last accepted write wins. The
conditional check and mutation share each built-in store's coordination
boundary. Disk and Markdown stores use their directory operation lock across
cooperating Namzu processes; the in-memory store completes the check and change
in one synchronous operation turn. A separate editor that changes a Markdown
file while a store operation holds that lock does not participate in it.

Custom stores may opt in by implementing all three conditional methods and
their atomic check-and-change semantics. `hasConditionalMemoryWrites(store)`
checks that the methods are present; it cannot verify a custom store's
coordination. Memory tools refuse a supplied revision on stores without the
full interface instead of falling back to an unconditional write. On a capable
store, `read_memory` returns the token in `data.revision` and a separate
model-visible text block; `update_memory` and `delete_memory` accept optional
`revision` and report `revision_conflict` when it is stale. A JSON memory body
remains unchanged and parseable in `read_memory.output`.

### Typed fields

`MemoryIndexEntry` and `CreateMemoryParams` carry three optional fields:

| Field | Meaning |
| --- | --- |
| `name` | Unique kebab-case slug (`[a-z0-9]+(-[a-z0-9]+)*`, at most 64 characters, never `memory`). Another memory links to it as `[[name]]`. |
| `description` | One line saying what the memory is for, used to judge relevance without reading the body. |
| `type` | `user` (who the operator is), `feedback` (a rule the operator gave, with why), `project` (a fact or decision the code and its history do not already say) or `reference` (where to look). |

Records written before these fields existed have none of them, and all three
stores read such records unchanged. Every shipped store refuses a `name` another
record already holds with `MemoryNameConflictError` — a `NamzuError` with code
`storage_error` whose `existingId` names the holder — so a caller updates that
record instead of writing a second one. A malformed name, type or multi-line
description is refused with `invalid_config` before anything is written. Search
scores a name like the title and a description like the summary.
`DiskMemoryStore` stores the fields in its JSON index; an older build that
rewrites that index drops them, because an index whose top level is an array
carries no version stamp to refuse on.

`UpdateMemoryParams` accepts the optional fields of `CreateMemoryParams` plus
`status: 'active' | 'archived'`. Omitted fields retain their existing values;
supplied tags or metadata replace that field. Archiving retains the record for
explicit inspection, and setting `status: 'active'` reactivates it. Direct store
`list()` includes both statuses unless filtered. Direct reads can also retrieve
an archived record. Deletion removes the store record, not earlier transcripts
or copies made by callers.

All three built-in stores implement optional `getRecord`. They read metadata and body
together at one operation boundary and return a defensive copy. This lets a
caller recheck the current status after a search selected an older entry. It does
not reserve that record against a later update or make a sequence of separate
store calls into one transaction. Custom stores can implement this optional
method to provide the same snapshot contract.

### Markdown memory files

`MarkdownMemoryStore` writes each memory as `<name>.md`:

```markdown
---
name: tests-need-a-built-sdk
description: The CLI tests import the SDK dist, so build it first
type: feedback
status: active
createdAt: "2026-09-21T09:30:00.000Z"
updatedAt: "2026-09-21T09:30:00.000Z"
tags: ["testing"]
id: 0b6c2a4e-6d0f-4c7e-9a51-3f2d8e1b7c40
---

Run pnpm -r build before the CLI tests.

Why: the CLI resolves the SDK through its built exports.
How to apply: after any SDK change, before trusting a CLI failure.
```

`name`, `description` and `type` are required in a file. `status` defaults to
`active`; `createdAt` and `updatedAt` default to the file's modification time;
`id` defaults to a stable id derived from the name, written down at the next
update. `title`, `summary`, `format` (default `markdown`) and `metadata` appear
only when they differ from those defaults, so an operator can write a memory
file by hand with the first three keys and a body. `create` without a `name`
derives one from the title — at most 32 characters, cut at a word boundary, so
the index line keeps room for the description — and suffixes it (`-2`, `-3`)
until it is free; with a `name`, a taken one is refused as above. Updating
`name` renames the file.

The frontmatter reader implements a deliberately small part of YAML: plain
scalars, double-quoted JSON values (strings, arrays, objects), single-quoted
strings and block lists. A value opening with `[` or `{` that is not JSON is
read as a plain string, so `description: [WIP] deploy notes` works; a field
that needs a list or an object (`tags`, `metadata`) then refuses it by type.
An unknown or repeated key, a block scalar, an unterminated `"` string, a name
that differs from its file name, two files claiming one id that are not an
interrupted rename (below), a symlinked or non-regular file, a file over 256 KiB
(`MEMORY_FILE_MAX_BYTES`), a NUL byte — in the file, or spelled `\u0000` in a
quoted `title`, `summary`, `description` or tag — invalid UTF-8, or a file
stamped with a newer `schemaVersion` fails the operation with a `storage_error`
naming the file, rather than presenting a smaller store as complete.

The store never writes what it would refuse to read. `create`, `update` and
`importRecord` refuse a NUL character in the body, title, summary, description
or a tag, or a record whose file
would exceed 256 KiB in UTF-8, with `MemoryContentRejectedError` — a
`NamzuError` with code `invalid_config` and `reason` `'too_large'` or
`'nul_byte'` — before anything is written. `save_memory` and `update_memory`
return that as a failed result. Other files
in the directory — the generated index, `operation.lock`, a retired
`content.migrated/` — are ignored, with one exception: while a
`DiskMemoryStore` `index.json` is present, every operation except
`importRecord` is refused with a `storage_error` naming it, because that index
holds records this store cannot see and answering without them would present a
smaller memory as the whole. Import its records, then move `index.json` aside.

Files are written by atomic rename with mode `0600`; the directory is created
`0700`. Operations take the same `operation.lock` as `DiskMemoryStore` (below),
so the two never interleave on one directory. A rename writes the new file
before removing the old one, and an update's `updatedAt` is always later than
the one it replaces — for a hand-written file, later than its modification
time. A crash between the two writes leaves two files claiming one id, and the
store reads the newer and the next write moves the older aside to
`<name>.md.superseded` rather than deleting it, when the pair is one of two
shapes: both files state their own `updatedAt` and the two differ; or one is a
hand-written file with neither `id` nor `updatedAt` — its id derived from its
own name, its time its modification time — and the other states that id and a
later `updatedAt` of its own. The second shape is what an interrupted rename of
a hand-written memory leaves: the rename dates the new file after the
original's modification time, so the leftover is always the older of the two.
When the undated file is the newer one it is a new memory written under a
renamed memory's old name, and the pair is refused. Any other pair claiming one id is refused,
naming both files: equal times (a copy), or a file with no `updatedAt` that
states its `id` — its time is a modification time copying it changes, so it
cannot show which of the two is newer. A copy whose `updatedAt` was edited to
differ is indistinguishable from an interrupted rename and is treated as one.
A body round-trips byte for byte, a trailing `\r` included.

`MEMORY.md` is regenerated after every write: a header comment, then one line per
active memory someone chose to keep, as `- [name](name.md) — description`. A
record the runtime derived — `metadata.source: 'session-memory'` (the session memory promoter)
or `metadata.kind: 'consolidation'` — is never listed: it is written after
almost every turn, and listing it would change a prompt that carries the index
nearly every turn, invalidating its cache from there on. Such records stay in
the store, found by `list`, `search_memory` and recall. The lines are ordered
`feedback` and `user` memories not saved by the model first (the model's
`save_memory` stamps `metadata.source: 'agent-memory'`), then the model's
`feedback` and `user` memories, then everything else, by name within each, so
an unchanged set of memories renders identical text and the cap below drops
`project` and `reference` memories before an operator's `feedback` or `user`
one. Each line is
at most 150 characters (`MEMORY_INDEX_LINE_MAX_CHARS`): the description is
clipped to the room the link leaves, and dropped when a name near the 64-character
limit leaves less than two characters. It is never read back; editing it has no effect, and
a hand edit to a memory file reaches it at the next write.
`readIndex({ maxLines })` renders the same lines from the current files for a
prompt, capped at `maxLines` (default `MEMORY_INDEX_MAX_LINES`, 200) with a final
line saying how many more memories exist and to use `search_memory` for them;
`total` counts the memories the index covers, derived records excluded.
`readIndex({ derived: true })` renders the other half instead — only the active,
named records the runtime derived, newest first, with `total` counting them —
for a host that shows an operator what turns recorded; it changes with every turn
and does not belong in a prompt.
`renderMemoryIndex(records, { maxLines, derived })` is the same rendering over any
`MemoryRecord`s — it reads each record's metadata to tell who wrote it. The host
decides where the index goes in its prompt.
`memoryOrigin(record.content.metadata)` returns `'operator'`, `'model'` or `'derived'`, the same
reading, for a host that lists memories with who wrote each (the CLI's `/memory` picker does).

`importRecord(record, { type })` brings in a record from another store keeping
its id, timestamps, status and metadata. It is idempotent by id — a record
already present is reported `present` — and suffixes a taken name rather than
failing, so an interrupted migration can simply run again. `getByName(name)`
returns the record under a name, archived included.

### Disk coordination and recovery

Disk operations, including reads, acquire `<baseDir>/memory/operation.lock`
using exclusive file creation. The lock contains a PID, unique owner token and
acquisition time. Release checks ownership before removing it. This serializes
operations across cooperating processes on a local filesystem and prevents
successful concurrent writers from overwriting each other's index additions.
Read access therefore also requires permission to create and remove the lock.

`lockTimeoutMs` defaults to 10,000 and must be a positive safe integer. It bounds
waiting to acquire a busy lock, not the duration of the operation after acquiring
it. A sharing error while reading an occupied regular lock file also uses
that wait bound. An occupied symlink or non-regular lock file is refused.

A lock left behind by a process that died is recovered automatically, and only
when its owner is provably gone. The owner record holds the pid, a token, the
acquisition time and the host name.

- A record whose pid does not exist on this machine (`kill(pid, 0)` reports no
  such process; "not permitted" counts as alive) is stale. A record from another
  host is never broken, and a record without a host (an older version) is
  treated as local.
- An empty or unparsable lock file is stale only once its modification time is
  more than five seconds old, longer than the gap between creating the file and
  writing the record. A younger one is a writer in progress and is waited for.
- A live pid is never overridden. A live pid that is not Namzu (the number was
  reused after the real owner died) cannot be told apart from the owner, so
  that lock stays until the pid goes away; the age of `acquiredAt` is not a
  lease and is not used.
- Breakers are serialised through `operation.lock.break`, created exclusively.
  Under it the lock is read again, and it is unlinked only if it is still the
  same file with the same content and the same stale verdict. A leftover break
  file from a dead breaker is cleared by the same rule. The break is logged at
  info level with the lock path and the reason.

When the owner is alive, the `storage_error` (details `lockPath`, `timeoutMs`;
not retryable) reads "Another Namzu process (pid N) is using the stored memory.
Close it, or wait for it to finish." An owner mismatch during release is also
an error. A write failure while recording the owner (a full disk) removes the
lock file again, so it cannot leave an empty one.

This is cooperating-writer exclusion, not distributed coordination or a
crash-atomic transaction across the index and content files. An I/O failure or
crash between those writes can leave a partial update requiring recovery.
Do not run older writers that ignore this lock against the same directory.
Malformed indexes or indexed content fail visibly rather than being treated as
an empty store.

## Search

The built-in stores use deterministic lexical search over title, summary and
full content. Queries and fields are normalized with Unicode NFKC, lowercased
and split into letter/number terms. A record qualifies when any query term
matches; word order does not matter. Results rank by:

1. Number of distinct query terms matched.
2. Field score per matched term: title 8, summary 4, body 1. Repeating a term
   inside a field does not add score.
3. Most recently updated, then ascending memory ID for a stable tie.

For example, `cerulean-cache expiry` can find a body saying “cerulean-cache
expires after 14 hours” through the shared identifier terms. There is no
stemming, synonym expansion, embedding or semantic verification. Contradictory
records can both match. Disk searches read candidate bodies under the operation
lock; a result limit bounds returned rows, not the amount of content scanned.
Set `maxScanned` to cap candidates examined per call. The disk store selects
that page before opening body files. `scanOffset` starts at the next candidate
position and `nextScanOffset` points to the next page when `truncated` is true.
Candidate pages use newest update first, then memory ID; `totalCount` counts
matches in the page, not the whole store, until the scan reaches the end. An
updated record can move between pages during a multi-call search, so restart
the search when the store changes. Markdown memory still loads and validates
all files before searching, to refuse corrupt or conflicting records; its
search result is bounded but its file-read cost is not.

`MemorySearchParams.requiredIdentifiers` optionally requires at least one exact
word-token match in ID, title, summary or body **before** ranking/limiting.
Both shipped stores normalize NFKC and lowercase, preserving underscores in
these identifier tokens. `quartz9` does not match `quartz90`. An empty array adds
no condition. `totalCount` counts only eligible results. A metadata-only
`MemoryIndex` cannot find body-only identifiers; the disk store loads bodies
before applying this condition. The condition does not make disk scanning
sublinear. Custom stores must implement this optional search contract to avoid
losing eligible results behind irrelevant top-k entries.

All requested tags must match. An empty or whitespace-only query lists records
by recency; a nonempty query containing no letter/number terms matches nothing.
Supply `limit` to bound direct store results; omitting it returns all matches.

`buildMemoryTools(store)` searches the authoritative asynchronous store.
The overload `buildMemoryTools(store, index)` instead makes the caller's
`MemoryIndex` authoritative for search, without loading or synchronizing it
through the store. The standalone `InMemoryMemoryIndex` holds only title and
summary metadata, so it cannot search body content. Hosts using a custom index
own its freshness and search semantics.

## Model tools and lifecycle

`buildMemoryTools` returns five tools. Fold them into one of the host's
`toolsets` (`toolset('memory', buildMemoryTools(store))`) to make these
operations available to the model.

| Tool | Contract |
| --- | --- |
| `search_memory` | Searches active records by default; `status: 'archived'` inspects archived records. Returns IDs, titles, names, types, ages and descriptions (summaries where there is no description), with a default result limit of 10 and an allowed range of 1–50. It examines at most 256 recent candidates per call and reports `truncated`, `scannedCount` and `nextScanOffset`; pass the latter as `scan_offset` to search the next candidate page. Results within a page are ranked and limited, so narrow a broad query if `totalCount` exceeds the returned entries. |
| `read_memory` | Reads a complete record by its ID or its name. For a `text` or `markdown` record, the output is the body followed by `---` and the date it was last updated with its age, the verification notice below when it is not from today, and each `[[name]]` link resolved to an ID and description or reported missing. A `json` record's output is its body exactly, still parseable; `data` carries `updatedAt`, `name`, `type` and resolved `links` for every format. |
| `save_memory` | Creates a memory with a title, summary and body, and optionally `name`, `type` and `description`. A taken name returns a failed result naming the existing ID and pointing to `update_memory`. A title, summary, body, description or tag that holds a secret (a provider API key or token, a `-----BEGIN ... PRIVATE KEY-----` block, a JWT, a URL with `user:password@`, a bearer token) is refused with `data.reason: 'secret'` and the shape; the reply never repeats the text. Instructions about untrusted text are not refused. |
| `update_memory` | Corrects supplied fields, including `name`, `type` and `description`, or changes status. Takes the record's ID or its name — what a prompt carrying the index shows. Refuses an empty update, an unknown name, a name another record holds, and the same secrets `save_memory` refuses. |
| `delete_memory` | Permanently removes a record; declared destructive for the host's tool policy. |

The `save_memory` description tells the model what belongs in a memory: what is
true now and cannot be worked out from the code, git history or files; for
`feedback` and `project` memories, the rule first, then a `Why:` line and a
`How to apply:` line; `[[name]]` links to related memories; an update
instead of a duplicate; and that the model saves one itself, without waiting to
be asked, when it learns something durable (a correction, a rule about how to
work here, a hard-won fix).

Saving through the tool records `metadata.source: 'agent-memory'` and the
calling `sessionId` and `turnId`; updates preserve that creation metadata and
modify only the requested fields. The session log records the updating turn. These
identify origin, not truth. A direct store caller supplies its own metadata. Neither metadata
such as a claimed expiry time nor conflicting text triggers automatic deletion,
archiving or contradiction resolution. Correct or archive obsolete claims using
current evidence.

## Optional recall before a model step

`createMemoryRecallStep({ store })` returns a `PrepareStep` hook. Supply it as
`prepareStep` to `query` or `drainQuery`, or include it in an ordered preparation
chain. It preserves earlier `prepared.context` and adds an ephemeral
`PrepareStepResult.context` block for the next request. The kernel sends it
after conversation history as a labelled user-role `step-context` message;
it does not grant system authority or enter saved conversation history.
Earlier `prepared.system` guidance remains in the system message. Hosts that
previously read the hook's returned `.system` must read `.context` instead.
With `record: true` the selected records are instead kept in the conversation as
[recorded entries](recorded-context.md) under the key `memory`: a record is
offered again only when its `updatedAt` differs from the one an earlier entry
carries, and once the entries hold `sessionMaxChars` (24,000 by default) recall
adds nothing and the model reads records with `read_memory`. `record` defaults
to `false`.

With `record: true` the step also names what it recorded. Each
`RecordedContextItem` carries `recalledMemories`: per memory its `id`, `name`,
`type`, `title`, `origin` (`operator`, `model` or `derived`, from
`memoryOrigin`) and `updatedAt`. After the loop has appended the entry, it
emits one `memory_recalled` session event with those memories: only the ones
newly added on that step, and nothing when the entry added nothing. The event is
persisted to the session journal, so a host can show which stored memories went
with a message, now and after a resume, and let the person delete them. SSE
carries it as `memory.recalled`; the A2A mapping declines it.
Explicit `read_memory` results remain ordinary tool history and have their
normal retention behavior. Stored text can still influence the model; this
role separation is not a guarantee against prompt injection.

Recall selects active records using meaningful terms from the latest operator
message in `PrepareStepContext.latestUserMessage`. The runtime carries that
message across compaction and replaces it when new operator steering arrives;
project instructions and task completion notifications do not become the recall
query. A checkpoint stores its text, timestamp and validated operator provenance
in `IterationCheckpoint.latestUserMessage`, without duplicating attachment bytes.
Resume refuses a malformed intent snapshot; older checkpoints without the field
fall back to surviving history. This is a host-policy input, not an extra copy
of the entire user message automatically inserted into every model request.
New operator arrivals queued for resume take precedence over the checkpoint's
older intent. Earlier surviving history does not overwrite a newer checkpoint.
Inbound messages and steering sent during a tool batch also refresh the bounded task and
requirements extracted into working state, so its compaction summary can retain
the changed direction. Runtime worker reports do not become operator intent.
`options.query` is a fallback
when that runtime field is absent, followed by an eligible message still in the
history. Generic prompts such as “continue” do not list arbitrary memories.

Defaults are three records selected from at most 256 recent candidates, 6,000
added characters including source labels and framing, and a 1,000 ms deadline
for the whole pass. `maxMemories`, `maxScanned`, `maxChars` and `timeoutMs`
accept positive safe integers. An older record outside automatic recall's
candidate page remains reachable through `search_memory` with `scan_offset`.
Available context headroom can reduce the character allowance further through
`contextBudget.remainingTokens`;
this uses the runtime's context estimate, not a tokenizer or billing guarantee.
If even the framing cannot fit, the hook skips recall without reading the store.

Each selected record is read again through `getRecord` when available, so a
record archived after selection is excluded and its current metadata accompanies
its current body. Custom stores without this method cannot promise the same
atomic snapshot. Edits, archiving and deletion are reconsidered on each step;
there is no persistent recall cache. An error or timeout is reported by the
runtime's preparation diagnostic and that request proceeds without this stage's
recalled context. The hook also observes the turn's `signal` to stop waiting on
cancellation. A store call already in progress may finish after a timeout or
cancellation; its late result is not inserted into a later request. While an
optional recall is still outstanding, other recall hooks using the same store
object skip their pass. The slot is released only when the underlying pass
settles, including after errors. This prevents a timed-out read from accumulating
more optional reads on subsequent steps or turns. It does not cancel disk I/O,
coordinate separate store objects/processes, or throttle explicit memory tools.
No result is shared across callers; a later admitted pass uses its own current
query and reads fresh records.

Identifier grounding is opt-in in the SDK through `MemoryRecallOptions.identifierGrounding: true`
(default false); the CLI turns it on unless `memory.identifierGrounding` is `false`.
When enabled, recall extracts up to 32 mixed-letter/digit word tokens from the
last 4,000 query characters (for example `quartz9` or `worker_v2`). Tokens must
begin with a letter or underscore and contain both a Unicode letter and number.
Plain numbers and words do not activate this policy. It prioritizes these tokens
within the existing 32-term search budget and requires a match with **any** one
of them, so a comparison of two identifiers can retrieve records about either.

The hook supplies the store condition and rechecks each fresh record before
injection. A custom store that ignores the condition cannot inject a mismatched
record, but may fail to return a relevant record beyond its own result limit.
This is lexical grounding, not entity recognition or semantic relevance. Aliases,
renamed identifiers and alternative spellings can be missed. Shared versions
such as `v2` can still match unrelated records. Explicit memory tools retain
ordinary broad search and remain available to investigate such cases.

The block labels its contents as untrusted historical claims, includes record
IDs, names and types when present, update times, and a source session and turn when recorded.
A description, when present, stands in for the summary. A record last updated
longer ago than `ageNoticeAfterMs` (default one day) also carries an `age` such
as `"12 days old"`, and the block then ends with `MEMORY_VERIFY_NOTICE`: memories
are point-in-time, so a file, function, flag or command one names must be
verified against the current code before it is relied on. The first aged record
pays for the notice out of the character budget; a block of fresh records spends
nothing on it. `now` overrides the clock. This framing is not a truth check.
Current instructions and fresh evidence take precedence, and changeable facts
need verification. The request-only block costs input tokens on every request;
placing it after the history preserves a cacheable system and history prefix
where the provider supports that layout, without guaranteeing a cache hit or
lower total token use.

The CLI enables this hook by default. Set `memory.recall: false` in CLI
configuration to disable automatic recall while retaining the explicit tools.
SDK hosts opt in by supplying the hook.

### Setting records aside

`excluded?: () => Iterable<string> | Promise<Iterable<string>>` on
`createMemoryRecallStep` is read on every request; ids it returns are never offered.
A host keeps a set-aside list there (the CLI keeps the records a refused request
carried) and lifts it when a person restores a record. A throw reads as an empty
list. The recorded entries themselves can be left out of a request with
`QueryParams.withholdOnRefusal` / `withheldKeys` ([see the refusal page](model-refusal.md#what-the-turn-does));
while `PrepareStepContext.withheldKeys` holds `memory`, the step adds nothing.
`recalledMemoryIds(entries)` lists the ids that `memory` entries carry, from the
bodies `turnContextEntries` returns.

### Letting the host choose among the candidates

Words find candidates; they do not judge them. A record that shares one common
word with the request is injected, and one that says the same thing in other
words is missed. Three options on `createMemoryRecallStep` let a host put a
judgement between the two without changing the default.

- `select(input)` receives `{ sessionId, turnId, query, recent?, candidates, signal }`
  and resolves `{ id, why? }[]` or `undefined`. A candidate (`RecallCandidate`) is
  `id`, `name`, `title`, `description` (the description, else the summary), `type`,
  `origin`, `updatedAt` and `age`; a body is never passed. The candidates are the
  active lexical matches the conversation does not already hold, as many as
  `shortlist` (default `maxMemories`, which is today's behaviour; a host with a
  selector sets about 16). `maxMemories` still bounds what is injected.
- An array is the answer: those ids, in that order, at most `maxMemories`, each
  carried with its `why` as `RecalledMemory.reason` (and so on the
  `memory_recalled` event, persisted, and `reason` in the SSE `memory.recalled`
  payload). An id that is not among the candidates is ignored. `[]` means
  nothing is relevant, and nothing is added.
- `undefined`, a throw, or an abort means the selector did not answer. Recall
  then uses lexical order and holds each record to `minCoverage`: the number of
  distinct words of the request (default 1, today's behaviour; never more than
  the request has) that the record's name, title, description or body must
  contain. Those records carry `reason: "matched words"` when a selector was
  given; with no selector `reason` is absent.
- The selector runs at most once per user message. Its answer, including "nothing"
  and "did not answer", is kept by the step for the tool iterations that follow,
  and a new user message asks again, the same words sent twice included. A steering
  note inside the turn reuses the decision of the message it steers. A decision
  lost to the `timeoutMs` store-read budget or to a cancelled turn is not kept. It
  is not called when the
  lexical stage found nothing new for it to judge. The `id@updatedAt` check
  against what the conversation already holds is unchanged.
- Its deadline is its own. The `timeoutMs` budget bounds the store reads and is
  paused while the selector runs (the selector is not part of "the whole pass"),
  then starts again for the reads that follow; a selector that ignores `signal`
  is still cut off at `selectTimeoutMs` (default 2,500 ms), when `signal` aborts.
  The host's own, shorter deadline should be the one that normally fires.
- `caution(record)` is asked once for each record about to be shown (at most
  `maxMemories` a request), with its id and metadata, never its body. A returned
  string is added to the record's line as `caution` and to the `recalledMemories`
  entry; the record is still shown. It runs inside the recall deadline, so it
  must be cheap; a throw or a passed deadline means no caution. A host uses it to
  check what a record names against the project as it is now.

A step given `select` or `shortlist` changes the block in two ways; without
either, the block is byte-for-byte what it was. The header adds that a record
should be used only if it actually applies to the request, and, when the words
chose (no selector, or it did not answer) and more records matched than were
injected, the block ends with `N other memories matched; search_memory can find
them.` (when it fits the character allowance). The count leaves out records
the coverage floor turned away; when the selector answered there is no such
line, as it judged the rest not to apply. With `minCoverage` above 1 the words
path reads down the whole shortlist and stops once `maxMemories` records pass.

### Exercise recall without a provider

This example invokes the same preparation hook directly, with no model or
network request. In an agent turn the runtime supplies its context instead.

```ts
import {
  InMemoryMemoryStore,
  createMemoryRecallStep,
  createUserMessage,
  generateSessionId,
  generateTurnId,
} from '@namzu/sdk'

const store = new InMemoryMemoryStore()
const { entry } = await store.create({
  title: 'Cache configuration',
  summary: 'Recorded service setting',
  content: 'cerulean-cache expires after 14 hours',
})
const recall = createMemoryRecallStep({ store, maxChars: 2000 })
const context = {
  sessionId: generateSessionId(),
  turnId: generateTurnId(),
  stepNumber: 1,
  messages: [createUserMessage('What is the cerulean-cache expiry?')],
  steps: [],
  prepared: {},
}

const prepared = await recall(context)
console.log(prepared?.context) // Includes the saved claim and its source ID.

await store.update(entry.id, { status: 'archived' })
console.log(await recall(context)) // undefined: archived records are excluded.
```

## Promotion after a turn

`createMemoryPromoter({ store })`, supplied through `promoteMemory`, persists
useful extracted user requirements, decisions, discoveries, failures and
environment claims. It does not save a record for a candidate with none of those
claims. `maxPerCategory` defaults to 20. Summaries carry actual claims; the full
record also carries extraction omissions and files touched when present.
The extractor records failed tool results as failures. Reaching a
`wait_for_job` idle or total wait bound is a successful observation of a still
running job, so that result alone does not create a failure memory. A later
job exit remains available to the turn through the normal job notice.

`acceptClaim(category, text)` is an optional screen on each claim, called with
`userRequirements`, `decisions`, `discoveries`, `failures` or `environment` and
the trimmed text. A claim it rejects is left out of the record and out of the
digest, and a record with no claim left is not written. The default accepts
every claim, so a host that sets nothing sees no change. The compaction
extractor and `extractFromUserMessage` are not affected. `findSecretShape(text,
{ entropy? })` returns the first secret shape a text has (`private_key`,
`provider_token`, `jwt`, `credentialed_url`, and with `entropy: true`
`high_entropy`) and never the text itself; `save_memory` uses it without the
entropy test.

A promoted record's title is its first claim, in the order the sections are
rendered (user requirements first), cut at 80 characters; the same text heads the
body. It is not the candidate's `task`, which is the session's first message and
would name every record of a session alike. A candidate with no usable claim
writes no record. Records written earlier keep their titles and stay readable.

Promoted records carry the `session-memory` tag, the `session:<id>` and `turn:<id>` tags, a digest of the selected
claim sections, `type: 'project'`, and `verification: 'unverified'`. The promoter trims claims and
removes exact duplicates within a category. If the same ordered claim sections
already exist with matching tags and digest, it skips saving them again, even
when the prior record is archived. That lookup followed by creation is
best-effort deduplication, not a cross-process uniqueness guarantee. Paraphrases,
reordered claims and contradictions are not reconciled automatically.

Consolidation (`consolidateInto`) deduplicates the same way. `consolidationEntry`
adds a `knowledge:<digest>` tag and `metadata.knowledgeDigest`, computed over the
turn's decisions, discoveries and failures — not its turn id or task — plus
`type: 'project'`. Before writing, the runtime asks `isConsolidated(store, entry)`
and skips the write, with no `memory_consolidated` event, when a consolidation
with that digest already exists, archived included. The same best-effort caveat
applies.

In a `MarkdownMemoryStore`, neither writer's records enter the generated
`MEMORY.md` index (`metadata.source: 'session-memory'` and
`metadata.kind: 'consolidation'` mark them): a host that loads the index into
every prompt keeps the same prompt when a turn writes one. They are reached
through recall and `search_memory`.

`consolidationScreen` (a `ConsolidationScreen`: `task(task)` returns the text allowed in the title and body or `undefined`, `keep(category, text)` decides each decision, discovery, failure or file) lets a host keep a consolidation from quoting what should not persist; absent keeps today's verbatim record. The CLI sets one that never quotes the task, drops failures and search traces, and applies its content screen.

The CLI uses promotion by default. Its explicit `compaction.consolidate` option
selects consolidation into the same store instead of running both writers.
SDK hosts configure promotion and consolidation separately. Neither writing
mechanism enables recall by itself, and neither turns an extracted claim into
verified current state. [Pinned facts](pinned-facts.md) and the turn's
[working set](salience-working-set.md) have different retention lifetimes.

Hosts that partition memory themselves can pass `directory` to
`DiskMemoryStore` to select the exact memory directory instead of
`baseDir/memory`. The default and record format are unchanged. Each directory
has its own index, content and operation lock.
