---
type: Reference
title: File tools - reads, edits and searches
description: The size and token caps on read, the read-before-edit rule, the grep output modes and paging, and the combined result budget for one assistant message.
resource: packages/sdk/src/tools/builtins/read-file.ts
tags: [sdk, tools, read, edit, grep, budget]
status: stable
generated: { by: process:claude-code, at: 2026-10-23T00:00:00Z }
---

# File tools: reads, edits and searches

These are the limits the built-in `read`, `edit`, `write` and `grep` tools apply, and the budget the
runtime applies to the results of one assistant message. Each section names where this kernel differs.

## read

Every numbered line is a right-aligned line number (width 6), an arrow, then the line exactly as it is in the file: `    12→\tconst x` is line 12, whose text is a tab and `const x`. The number and the arrow are not part of the file, and what follows the arrow, tabs and spaces included, is the real indentation. The separator used to be a tab, which made the first tab of an indented line look like part of the prefix and left a model copying a tab-indented block one level short. The same prefix is used for the contents `edit` hands back for an unread file and for the changed-file snippet the CLI shows after a file moved on disk.

| Rule | Value |
| --- | --- |
| Lines returned with no window | 2000 |
| Largest file returned when no window is named | 262,144 bytes (256 KiB) |
| Largest result | 25,000 estimated tokens |
| A window's text, in bytes | at most 25,000 x 128 |
| Text input hard ceiling, including windowed and `allow_large` reads | 32 MiB |
| Token estimate | characters / 4; characters / 2 for `.json`, `.jsonl`, `.jsonc` |

A window is `readRange` or `limit`. A caller that names one has chosen its size, so the 256 KiB rule
does not apply; the token rule does.

- `offset` is a line number counted from 1, as `grep` reports lines and as `readRange` counts them: `offset: 100` starts at line 100. A missing `offset` and `0` both mean line 1.
- A window the caller named (`readRange`, or `limit`) that leaves lines out ends with `[Lines 2-3 of 4, as asked.]`, not a partial-view marker: the model got what it asked for. Only a cut the kernel imposed is marked as a partial view: the 2,000-line default (`[PARTIAL view - lines 1-2000 of N. Continue with read({ offset: 2001, limit: N }) ...]`) and the token cap below. The result is still reported as not whole (`truncated`), so it earns no full-read credit either way.
- A file over 256 KiB with no window is refused before it is loaded. The error says to use `offset` and
  `limit`, or to search, and names `allow_large`.
- A result over 25,000 tokens, on the first page of an unwindowed read, is cut to the leading lines that fit.
  The page ends with `[Truncated: PARTIAL view ...]` naming how many lines were shown and the exact next
  call (`offset=N limit=N`; `offset` is a line number counted from 1, so the next page starts one past the last line shown). A file whose lines are too long to page
  gets a character excerpt and says it cannot be paged by line.
- Any other read over 25,000 tokens (a window, or an `offset` past the start) is refused with the count.
- `allow_large: true` lifts both caps for that one call to four times their size. The kernel does not track the room left in the context, so the factor is
  fixed. A read still over the lifted caps is refused and says so.
- `NAMZU_FILE_READ_MAX_OUTPUT_TOKENS` in the turn environment replaces the 25,000.
- The 32 MiB input ceiling is independent of the rendered window, `allow_large` and the token environment knob. Extract a smaller file with shell tooling when it is exceeded. Host reads require regular files and use bounded chunks plus one overflow byte, not an allocation based on `stat.size`; a file growing after the check cannot make the read grow without bound. Sandbox reads pass bounded `offset`/`length` requests and a signal; adapters must honor these ranges. A backend returning more than requested is refused.
- A window that opens after the last line is a successful result that says so: `Warning: the file is
  shorter than the requested start (line 5001). It has 1502 lines.` It is not a partial view, and the
  session's read ledger does not take it for the file. An empty file answers `Warning: the file exists but
  is empty.`
- A file's line count is one number everywhere: a final newline ends a line and does not start another, so the
  header data, the `of N` in the partial-view note and the past-end warning agree, and no empty numbered row
  follows the last line.
- A file whose bytes are not text (a NUL, or a share of control or replacement characters) is not numbered.
  The failed read reports the size. It suggests `file` or `xxd` when `bash` is available to call.
- For `.docx`, `.pptx`, `.xlsx`, `.xlsm` and `.odt`, the failed read identifies the document format. When `bash`
  is available to call, it also names a format-specific Python extractor and suggests checking its import where
  the read ran, on the host or in the sandbox. If the import fails because the module is missing, the message
  gives the package that may need installing. For `.docm`, it points to the document XML inside the archive.

### Pictures, PDFs and notebooks

`read` tells these apart by their bytes (a notebook, which is JSON, by its `.ipynb` name), never by the file name alone, so a text file named `.png` is still read as text. None of them is numbered, and the 256 KiB and token caps above do not apply; each has its own limit.

| File | What comes back | Limit |
| --- | --- | --- |
| PNG, JPEG, WebP | The picture itself, checked and fitted exactly as `view_image` does (the result names the source and delivered size). | 16 MiB |
| PDF | Its pages as JPEG pictures at 100 dpi, with a 4096-pixel initial render edge ceiling (a page too large for the image budget is rendered smaller). | 100 MiB input; 16 MiB per rendered page; 24 MiB encoded output |
| `.ipynb` | Every cell as `<cell id="...">source</cell id="...">`, then what it printed. | 8 MiB input; 1 MiB UTF-8 text plus encoded images in the result |

PDF page files are themselves read with bounded IO before base64 encoding. The output budget counts base64 expansion, not just decoded image bytes; a result over budget is refused with a request for fewer pages. Notebook output is budgeted across all cells (UTF-8 bytes, not character counts), and image base64 must be valid and canonical. A notebook over the aggregate budget is refused with guidance to extract selected cells using `jq`. These are hard safety ceilings and `allow_large` does not lift them. Poppler runs out of process with deadlines and a render-size ceiling; this is not an operating-system memory or disk quota for Poppler.

- **PDF pages.** `pages` is one page (`"3"`) or one range (`"1-5"`), at most 20 pages per request; a list, a backwards range or a range of more than 20 pages is refused with a sentence saying so. Without `pages`, a PDF of up to 10 pages is rendered whole; a longer one is refused with its page count and `pages: "1-5"` as the example. A result that stops short says how many pages the file has and the range to ask for next. A range that starts past the end names the document's length. Rendering uses `pdftoppm` and the count `pdfinfo`, both from poppler; if `pdftoppm` is not installed the result says to install poppler-utils. When `pdfinfo` cannot give a count, the first 10 pages are rendered and the result says the count is unknown. A password-protected or damaged PDF is reported in one line. A model that cannot read images gets the usual note in place of each page ([text-only models](text-only-models-and-images.md)).
- **A notebook is on the read ledger.** Reading one whole counts as reading it, so `notebook_edit` (and `edit` and `write`) see it as read and notice when it changed on disk afterwards. Pictures and PDFs are not on the ledger. A notebook saved with a byte-order mark is read like any other.
- **Notebook cells.** A cell without an `id` is named `cell-<index>`. A non-code cell names its type (`<cell_type>markdown</cell_type>`), a code cell in a language other than Python names the language (`<language>R</language>`). Printed text, results and error names follow the cell; a picture a cell produced is returned as a picture. A cell whose output is over 10,000 characters (pictures count by their encoded size) keeps only a note with the `jq` command that reads it. `execution_count` and the notebook's other metadata are not shown.
- `view_image` is unchanged. It remains the way to look at an image in a host that mounts it; `read` now gives the same picture.

A repeat read of lines the model already has, in a file that has not changed, is answered with one sentence (`Unchanged since your earlier read of the same lines. That result is still current; use it instead of reading again.`) and `facts.unchanged: true`, the row reading `Read name · unchanged`. It applies only to the same window (`readRange`, or `offset` and `limit`), and only while three things hold: the whole file fingerprints the same as at that read, the host passed `ToolContext.receiptVisible` (`query()` always does, and there is no switch to turn the answer off under it; a host that calls the tool outside `query()` passes none and gets the lines), and that function says the earlier receipt is still, byte for byte, in the conversation. A receipt cleared, summarised away or annotated by a hook is no answer, so the lines are returned again. The read ledger is not touched by the answer, and a host that cannot say what is shown never gets one. A custom `FileReadTracker` takes part through the optional `recordReadWindow` and `readWindow`.

`read` declares `selfLimitingOutput: true` ([ToolDefinition](tool-execution.md)): the turn's default per-result
cap (40,000 characters) and the per-message budget below leave its result alone, because these caps are its
bound. A host that sets `maxToolOutputChars` explicitly still bounds it.

A tool can set a tighter model-visible cap for its own results with `maxOutputChars` on its definition
(`defineTool({ maxOutputChars })`). The turn's `maxToolOutputChars` still applies and the smaller of the two wins,
including when a host turned the turn cap off with `0`; a value that is not a positive finite number is ignored. A
result over the tool's cap is saved in the session's `tool-results` folder and shown as a head-and-tail preview that
names the file, exactly as any other oversized result is. The same cap applies to the tool's result when another tool
calls it (`dispatchTool`) and to model text that differs from the host text. A tool that declares `selfLimitingOutput` is still
bound by its own `maxOutputChars`.

## edit and write

`read`, `edit` (including batches), and `notebook_edit` refuse invalid UTF-8 in text files and notebooks on the host and in a sandbox. A refused edit leaves the original bytes untouched. Editing a UTF-8 file preserves its leading byte-order mark.

Results that name the next move: a successful `edit` or `write` ends with `The file on disk is now exactly this; no need to read it back.`, and a `read` or `edit` of a path that does not exist adds the following hint when `glob` is available to call: `Nothing exists at that path. Find the file with \`glob\` instead of trying another guess.` A `write` refused over an existing file adds `Calling \`write\` again without reading it fails the same way.`, and `grep` refuses an inline flag such as `(?i)` with the parameter to use (`case_sensitive: false`). These five come from counting wrong next moves in 168 benchmark runs on the two small models, the commonest first (a read-back after a write, 16; a re-read of a file the refusal had just handed over, 10; a guessed second path, 9; a write over an unread file, 6; a re-asked search, 5). Tool descriptions did not change. Other candidates (a refused fetch repeated, a search for a tool already loaded, a polled background job, an edit after a command changed the file) never occurred in those runs and were left alone.

`edit` on a file the session has not read reads it first. When every replacement in the call matches the body exactly
(once, or at least once under `replace_all`) the edit is applied in the same call, the read is credited, and the result
ends with `(file was not read before; the edit matched exactly and was applied)`: a model that learned the text from a
shell print or a search should not pay a request to be told to repeat it. When the text is not found, is ambiguous, or
the call is an insertion or a batch with a failing entry, the edit is refused: `<path> had not been read in this
session, so this edit was not applied. It has now been read for you; its current contents follow. Repeat the edit
against them, without reading the file again. Nothing was written.`, followed by the numbered contents. The file is already in hand when the refusal is
made, so showing it and crediting the read that showing amounts to keeps the turn: the repeat is one call and is
admitted. A file too large to hand over (more than 600 lines or 24,000 characters, or not text) is refused with the
remedy in one line, `<path> has not been read in this session, so the edit was not applied. Read it with the read tool
(one call, no range), then repeat the edit.`, and is not credited. A file that was read and then changed on disk is
still refused as stale. `write` still refuses an existing file it had not read. Both consult
the turn's `fileReadTracker`; a host that supplies none is not refused, because it has nothing to ask. A windowed
read counts as a read here (the ledger records the whole body); an edit after a partial view is not refused.

A shell command that prints a file counts as a read too. After a successful `bash` call whose line shows a file
with `cat`, `nl`, `tac`, `less`, `more`, `bat`, `rev` or `sed -n` with a print range (`1,40p`), the file is
put on the ledger with its whole current body, exactly as a windowed `read` does. Only literal operands qualify: a
path a variable or substitution stands for, a glob, a `~` path and a path named after a `cd` in the same line earn
nothing. A line earns nothing when it does anything else than print: a redirection that writes, a pipe into
`tee` or any program that is not a printer, or a `sed` or `awk` script that transforms. The body is read after the
command ended, so only a line that cannot have changed the file is trusted to have shown it. `head` and `tail`
show a window, not the file, and earn nothing. Sandboxed turns are not credited, because the ledger's keys there are sandbox paths.

A file that changed since the read is compared by content fingerprint, not by modification time, so a touch
that leaves the bytes alone is not drift. When the content did change, `edit` and `write` are both refused:
`<path> changed on disk after you read it, so this edit was based on a stale copy and was not applied. Read the
file again and redo the edit against its current contents. Nothing was written.` An `edit` is not applied even
when its `old_string` still matches uniquely, because the match can land somewhere the model never meant: the
model read `a = 1`, the file now says `a = 100`, and replacing `a = 1` with `a = 2` would write `a = 200`. The
ledger keeps a fingerprint of what was read, not the text, so there is nothing to show where the text belongs.

What was read belongs to one agent. A sub-agent starts with a read record of its own (`FileReadTracker.forChild()`),
empty, and never shares it with its parent or a sibling: when one agent writes a file, every other agent that read it
before is refused as stale on its next `edit` or `write`, and only the writer's own record moves on. Two sub-agents
that read one file and both replace it therefore land the first write only, and the second is told to read again.
The one thing a family does share is the record of what its agents wrote, which the approval classifier uses; see
[the auto-review classifier](auto-review.md#a-script-the-agent-wrote-and-then-runs). Sharing that never counts as a
read.

The same refusal is also given before anyone is asked. `edit` and `write` declare `ToolDefinition.refuseBeforeReview`,
which the executor asks while it prepares a batch, once the arguments are valid and before the call is put to a
reviewer. A call on a file that changed since the read therefore reaches no approval box and runs nothing; the model
gets the same text with the failure kind `changed_on_disk`. A path that is missing, outside the roots or never read
is left to the tool, and `execute` repeats the check, because the file can move again between the question and the run.

### When the text is not found or not unique

The reason codes (`text_not_found`, `not_unique`) are unchanged. A `not_unique` miss names its first two lines and says to read around them and pick context that is in only one.

**Indentation-tolerant match.** When `old_string` matches nothing exactly (after the quote and `\uXXXX` forms), `edit` compares lines with leading and trailing whitespace ignored. It applies the edit only when exactly one run of lines matches, the indentation differs by the same number of columns on every non-blank line (a tab counts as 4, 2 or 8 spaces, the first that makes the difference constant) and the call is not `replace_all`. `new_string` is moved by the same number of columns in the file's own style (tabs stay tabs), and only leading whitespace is changed. When the model writes tabs into a space-indented file, a tab is taken as the file's own smallest space indent (2 or more) first. A matched line with trailing whitespace refuses the road (the replaced span would lose it). Two matching places, an uneven difference, or an unread file (an unread file is edited only on an exact match) leave it refused. The result ends with a `Note: matched with adjusted indentation ...` line.

**A miss shows the file's lines.** When a line of the file matches the first line of `old_string` apart from spacing, the message names its line number, says how that line and the first line of `old_string` are indented (`3 tabs`, `4 spaces`), and prints up to 12 lines of the file from there with `→` for a tab and `·` for a space (`   5| →→→{rows.map(...)`; the number and `|` are not part of the file). Lines are cut at 160 characters. In a batch only the first 3 failing hunks get the file's lines (the rest get the line number), and the whole error is cut at 6000 characters.

**A batch names every failing hunk.** All hunks are tried, and one error lists each that does not apply (`edits[1] of 3: ...`, `edits[2] of 3: ...`) followed by one `Nothing was written` line. The write is still all or nothing. A hunk after a failed one is judged against the file as that failed hunk left it, unchanged.

### File permissions

On the host and in a local sandbox, `edit`, `write`, and `notebook_edit` return a permission error when the file is read-only.
The file contents and mode stay intact. Successful updates preserve the existing mode.

### A file that is not UTF-8 text

`edit` and `notebook_edit` read their target as bytes and refuse it when those bytes are not UTF-8, instead of decoding them lossily and writing the replacement characters back. A file is refused when it begins with a UTF-16 or UTF-32 byte-order mark or holds a byte that is not part of a valid UTF-8 sequence (a truncated sequence, for example). The refusal names the file and points at `bash` for the conversion (`iconv -f UTF-16 -t UTF-8 <file>`), and the file is left byte-for-byte unchanged. A UTF-8 byte-order mark is valid UTF-8 and round-trips, so it is kept and the edit goes ahead. The sandbox branch of `edit` applies the same rule to the bytes the backend returns.

### One shape per call

An `edit` call is a single edit (`old_string` and `new_string`, or `insertLine` and `new_string`) or a batch
(`edits`), never both. Two overlaps are not a conflict, because nothing can be dropped from them, and both are
applied as the one edit they say: an empty `edits: []` beside a top-level edit (a flat schema invites a model to fill
every optional field), and a one-entry `edits` that restates the top-level edit exactly, `replace_all` included (the first was seen in a bench run, the second is a precaution against the same habit). The
input a review card, the classifier and the executor see is the canonical one, with the redundant half removed. A
different top-level edit beside a batch, a longer list beside one, or an `insertLine` beside a list stays refused, and
the message shows all three accepted shapes, one per line, as `Single edit: {...}`, `Insert: {...}` and `Several edits: {...}`, and the required-fields hint follows on a line of its own so the last JSON line stays pure. An empty
`edits` with nothing beside it is refused the same way. The `edit` description tells the model to read the file with `read` first (a shell read does not count) and not to read it back after a successful edit, since the result is the confirmation. The read-before-edit rule, the uniqueness of `old_string`,
path containment and the notebook check apply to the canonical edit exactly as before.

An incomplete insertion gets a concrete example with `insertLine` and `new_string`.
For an insertion with no `new_string` or `newStr`, a single string supplied as
`content`, `text` or `new_str` is treated as `new_string`. Conflicting fields
are refused.

`insertLine` uses CRLF when the file contains any CRLF line break and LF otherwise. It normalizes
existing and inserted line breaks to that ending, including in mixed-ending files. It preserves the
file's final line break if present. Inserting into an empty file adds no leading blank line.

`edit` matches `old_string` exactly, but recovers a few differences that are not the model being wrong about
the text, only about one interchangeable detail — the cases below, tried in this
order: a straight quote against the file's curly one (`' ' " "`) or the reverse, and a `\uXXXX` escape where
the file holds the character, or a character where the file holds the escape. The span it finds is a real
substring of the file, so the uniqueness rule still applies to it, and the same change is carried onto
`new_string` so the replacement matches the span it lands in. A whitespace or indentation difference is **not**
recovered, so the error still tells the model to match whitespace and
indentation exactly. This kernel additionally reconciles CRLF against LF when the file's line endings are
consistent. With an empty `new_string`, a match that starts at the beginning
of a line and ends just before a line ending also removes that line ending.
Deleting a substring at the end of a line preserves the line ending.
`replace_all` checks these boundaries for each occurrence. A single deletion
requires the matched text to be unique before extending the span.

### Notebooks

`edit` and `write` treat every file as text, so for a path ending in `.ipynb` (any letter case) the body about to be
written is checked first: it must parse as JSON and be an object with a `cells` list, a numeric `nbformat` and a
`metadata` object, and every cell needs a `cell_type` of `code`, `markdown` or `raw` and a `source` that is a string or
a list of strings. A notebook in a format before 4 keeps its cells inside `worksheets`, so for those only the envelope
is checked (`nbformat`, `metadata`, a `worksheets` list). A body that fails is refused with `Not written: <path> is a
notebook, and after this change it would no longer open because <reason>. ... The file is unchanged.` When the file
on disk already failed the check, `edit` says so instead (`... a notebook that already does not open ...`): such a file
cannot be mended one string at a time, only by one change that leaves a whole valid notebook or by a `write` of the
corrected file. The check runs on every write path, single `edit`, `edits` batches, `write`, and the sandboxed branch
of each, and the dry-run preview of `edit` reports the same refusal. `write` checks the file a symlink points at, not
the name typed. Other files are not checked. A body that begins with a byte-order mark is checked without it.

### notebook_edit

It is not in `getBuiltinTools()`; a host that wants it takes `getNotebookTools()`. The CLI mounts it on demand: with the default (deferred) tool loading its schema is not sent on every request, and the model finds it through `search_tools` from the first line of its description, which names Jupyter notebooks and `.ipynb` cells. With `toolLoading: 'eager'` it is sent like every other tool.

`notebook_edit` changes one cell of a notebook, so the model never edits escaped JSON. It takes `notebook_path`
(relative to the working folder, or absolute inside it), `cell_id`, `new_source`, `cell_type` (`code` or `markdown`)
and `edit_mode` (`replace`, the default, `insert` or `delete`). `cell_id` is the id shown in the `<cell id="...">`
rows of a `read`; a cell with no id is named `cell-<index>` there and is accepted under that name.

- **replace** sets the cell's source. A code cell's output and run count are cleared, because they belonged to the old
  code. `cell_type` changes the cell's type; a code cell takes no attachments, so changing a cell that has some to
  `code` is refused. A markdown or raw cell has no output or run count.
- **insert** adds a cell after `cell_id`, or at the top when it is left out; `cell_type` is required. In a notebook of
  format 4.5 or later the cell gets a fresh eight-digit hex id that no other cell has; in an older one it gets none.
- **delete** removes the cell and needs no `new_source`.

The rest of the notebook is kept as it was: other cells, metadata, `nbformat`, the indentation, line endings, a
byte-order mark and the final newline. Source is stored as a list of lines, the way notebook programs write it. Only
formats 4 and later are changed; the result must still pass the check above.

The notebook must have been read in this conversation, and must not have changed on disk since; otherwise the call is
refused with the reason and nothing is written (a host with no read ledger skips both checks, as for `edit`). A cell
id the notebook does not have, a missing `cell_type` on insert, a missing id on replace or delete, a file that is not
`.ipynb` and a notebook that is not valid are each refused in a sentence and leave the file unchanged. The tool is an
edit tool for permissions: `accept-edits` approves it, a path rule written under `edit` covers it through
`notebook_path`, and a call that would be refused is refused before a person is asked.

Two more refusals protect what the rewrite cannot give back. A notebook is saved through a parse and a serialise, so one indented with more than ten characters (the serialiser cuts it to ten, which would change every line) or holding an integer beyond 2^53 (it would be rounded) is refused and left untouched; use `edit` for it. Number spellings such as `1.0` may be written as `1`.

In the CLI the tool is checkpointed like `edit` and `write`: the notebook as it was is kept before the call, so `/restore` and a turn undo bring it back ([File checkpoints](../cli/file-checkpoints.md)). After a compaction, the notebook text a `read` showed is dropped from the restored context once a `notebook_edit` of that notebook succeeds, as it is after an `edit`, because that text is behind the file now. A hook `if` such as `Edit(private/**)` narrows it by its `notebook_path`.

## grep

The `grep` description says to use `glob` for file names and the `glob` description says to use `grep` for contents. The `bash` description sends reading and searching to `read`, `grep` and `glob`, because a file read through the shell earns no read credit and the next edit of it is refused once, and says to run a test, lint or build command on its own: its output is already trimmed with the head and tail kept, and a pipe (`| tail`, `| grep`) hides the exit status, so the [turn outcome](turn-outcome.md) cannot credit the run. The three descriptions together may grow by at most 250 estimated tokens (characters divided by 4) over their size before this guidance; `tool-guidance.test.ts` pins that sum against the recorded baseline, so the figure is checkable there.

`output_mode` is `files_with_matches` (default), `content` or `count`.

| Mode | Returns |
| --- | --- |
| `files_with_matches` | `Found N files`, then the paths, newest modification time first, ties by path |
| `content` | `path:line:text` (`path-line-text` for context lines, `--` between groups), files in path order |
| `count` | `path:N` per file in path order, then the total across files |

`head_limit` (default 250, `0` for none) bounds the entries, which are paths, output lines or count rows
depending on the mode. `offset` skips entries first, to page. A page that cut results off reports
`limit: N` and `offset: N` and ends with `[More results are available: pass offset: N to continue ...]`;
it is a successful result, not an error. In `content` mode the files are ordered by path, so the search reads up to `offset + max(head_limit * 4, 1000)` matching files before it sorts and pages (a single file stops adding lines once it alone could fill the page). A matching or context line over 500 characters is
printed as `[Omitted long matching line]` or `[Omitted long context line]`. `max_results` is deprecated and
means `head_limit` when that is absent.

`before_context` and `after_context` optionally override their respective side of `context_lines` (default 0). Leaving them absent preserves symmetric context. `only_matching: true` in content mode prints each non-empty matched substring as `path:line:substring` instead of the whole line, ignores context, and counts each occurrence. A multiline substring stays on one row with its newlines escaped as `\\n`. Other output modes ignore these formatting options. Paging still counts output rows, including group separators; a large context group is bounded while it is generated.

`multiline` (default false) lets a pattern span lines: `.` also matches a newline, `^` and `$` match at line
starts and ends, and `content` mode prints every line a match covers (a match counts once, on the line it
starts). A zero-width match covers the line at its position. `count` mode then counts the distinct lines covered. `type` limits the search to one kind of file
(`js`, `ts`, `py`, `rust`, `go`, `java`, `md`, `json`, `yaml` and others, with long aliases such as
`typescript`); it narrows `include` and an unknown kind is refused with the list of known ones.

A pattern written to match a line break — one in the pattern itself, or `\n`, `\r`, `\u2028` or `\u2029` —
cannot be found inside a single line, and every line is tested on its own while `multiline` is off. A search
that found nothing and holds such a pattern adds a sentence naming the pattern and pointing at
`multiline: true`, so an empty result is not left to read as "this text is not here". A pattern written
`\\n` searches for a backslash and an `n`, and a negated class such as `[^\n]` excludes a line break rather than asking for one; neither gets such a sentence.

This is the kernel's own walker, not an external search program, because the same search must run inside sandbox guests where a
host binary does not exist: files over 5 MB, binaries and symlinks are skipped, files that `.gitignore`,
`.ignore` and `.git/info/exclude` exclude are skipped (`include_ignored: true` searches them), and at most
500,000 entries are examined or 12 seconds spent, after which the search returns what it found with a note
(see [Bounded file discovery](file-discovery.md#ignore-files-and-the-entry-bound)). A sandbox reports no
modification times, so its file list is in path order. Host file-list results are sorted newest first before offset/limit are applied; ties use path order. File reads use the same bounded IO as `read` with a 5 MiB ceiling even if a file grows after discovery. A read that cannot complete within that ceiling marks the search incomplete rather than claiming an exhaustive no-match result.

`glob` keeps its independent 500-path cap and reports it as a note on a successful result. On the host it collects every match (up to 10,000 matches), sorts newest modification first (ties by path) and then caps, so the 500 shown are the newest; the note says how many matched (`data.total` carries the count). A sandbox reports no modification times, so its `glob` keeps the walk's order and stops at 500.

The search time budget is 12 seconds and the tool deadline 3 seconds past it. `NAMZU_SEARCH_TIMEOUT_SECONDS` (a positive whole number of seconds, read once when the SDK loads) sets the budget for `glob` and `grep`; a bad value, or one above 600, falls back to 12.

## The combined result budget

`maxToolOutputCharsPerMessage` (`QueryParams`, `QueryAgentConfig`; default 200,000 characters, `0` disables)
bounds the text of all results from one assistant message together. Each result is already bounded by
`maxToolOutputChars` (40,000), so this matters for a wide parallel batch: eight 40,000-character results are
320,000.

When a batch is over, the largest results are replaced, largest first and earlier call first among equals,
until it fits. A replacement is the first 2,000 characters and the path where the full text is kept (spilled
now, or the path it already had). Results that are not text alone (rich content, structured output) and tools
with `selfLimitingOutput` are not replaced and not counted.

A replacement and a spilled result carry the saved-file line and one sentence on how to read more, which names only
the tools the turn has: `read` when it is mounted (it opens the file in the session's own retained-output directory
without a prompt, as a regular `.txt` file that is not a link, in the usual line windows), and the conversation tools
when both are mounted. `ToolContext.retainedOutputDirectory` carries that directory; `read` refuses anything else
outside its roots as before.

The replacement is written into the result when the batch settles, before the result becomes a history
message, so it is what every later request carries. Nothing is decided again on a later turn, so a
prompt-cache prefix over it stays valid. The `tool_completed` event keeps the result as the tool returned it.

## A call that will be refused is not asked about

`edit` and `write` answer before a person is asked when the call cannot run: an `edit` whose text does not match a file the session never read (the file's contents come back, as they do at run time), an `edit` that names no change or whose text is not in the file, an overwrite by `write` of an existing file the session never read, and either one on a file that moved since it was read. `bash` does the same for a command that opens with a long `sleep` where a job registry exists to wait on. The model gets the same text it would have after a yes, and no dialog opens. An `edit` that matches a file never read still goes to review, since it is applied. In a sandbox only the moved-since-read check is made before review; the other refusals come when the call runs there. A tool declares this with `refuseBeforeReview`.
