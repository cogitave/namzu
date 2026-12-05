---
type: Reference
title: Startup time
description: What Namzu does before the first screen or the first request, what was made lazy and why, the compile cache, how `exec` treats piped input, and the benchmark that measures all of it.
resource: scripts/bench-startup.mjs
tags: [cli, performance, startup, benchmark]
status: stable
generated: { by: process:claude-code, at: 2026-10-13T00:00:00Z }
---

# Startup time

Most of a launch is loading code, not running it. Before this was worked on,
`namzu --version` read and compiled about 1,150 modules (10 MB of JavaScript)
to print one line, and the terminal and `namzu exec` compiled the browser
engine and the sandbox before they knew whether anyone would use them. This
page lists what changed, what to expect, and how to measure it yourself.

## What loads, and when

| Command | Loads |
|---|---|
| `namzu --version`, `namzu --help` | The command line parser and the list of commands (about 26 modules). Not the SDK, not any command. |
| `namzu <command>` | The command's own module, and the SDK, when the command is asked for. `namzu <command> --help` loads the command, because most commands print their own help. |
| `namzu`, `namzu resume` | The terminal screens and the SDK. |
| `namzu exec` | The same as any command. |

The root `--help` and every subcommand's `--help` print the same text as
before; only where they get their words from changed. The list of commands
(name, aliases, one-line description, and whether the command parses its own
options) lives in `packages/cli/src/commands/manifest.ts`, and
`commands/__tests__/lazy-commands.test.ts` fails when an entry differs from the
command it stands for.

## Optional packages are checked on disk

At launch the terminal and `exec` write a line saying which optional packages
are installed (`@namzu/sandbox`, `@namzu/files`, `@namzu/computer-use`,
`@namzu/browser`, `@namzu/telemetry`). That check now finds each package's
folder and reads its manifest; it no longer imports the package, which is what
used to compile the browser engine and the telemetry stack on every launch.

Two consequences. A package that is installed but cannot load is no longer
reported at launch (the `namzu.capability.broken` record); it is found where it
is first used, and `namzu doctor` still imports each package and reports it.
And `@namzu/browser` loads `playwright-core` when a browser is first launched,
not when the package is imported.

## The compile cache

Node can keep the compiled form of a module on disk and reuse it on the next
launch. Namzu turns that on with `module.enableCompileCache` (Node 22.1 and
later; the CLI requires 22.13) as the first thing `bin.js` does, so every
module loaded after it is covered.

- The cache is `cache/compile` inside the Namzu home (`~/.namzu`, or
  `NAMZU_HOME`). It is used only when that folder already exists (a link to a
  folder counts): a wrong `NAMZU_HOME` is never created for it.
- It is keyed by the module's content and Node's version, so an upgrade or a
  rebuild never loads stale code, and Node discards an entry it cannot read.
  Deleting the folder is always safe.
- It never stops a launch. A read-only home, a full disk, an older Node or an
  unsupported file system leave the launch running uncached.
- Node's own switches win: `NODE_DISABLE_COMPILE_CACHE=1` turns it off, and
  `NODE_COMPILE_CACHE=<dir>` chooses the directory (Namzu then does nothing,
  because Node has already enabled it). The first launch after an install or
  an upgrade fills the cache and is a little slower; later ones are faster.
- Node writes the cache when the process exits, so an engine its host ends by
  killing it would never leave it warm. `namzu acp` therefore writes it once
  itself (`module.flushCompileCache`, Node 22.10 and later, skipped where it is
  absent) two seconds after it starts listening, on a timer that does not keep
  the process alive. A host that ends the engine within those two seconds
  still leaves the cache cold; the write is not made earlier because it would
  compete with the first requests. Measured on one Linux machine with a local
  script that starts `namzu acp --desktop`, answers `initialize`, waits, kills
  the process with SIGKILL and starts it again against the same empty home:
  with a four second wait the later starts answered `initialize` in about
  210 ms against about 325 ms for the first, and the cache held 3.7 MB; with a
  half second wait every start took about 310 to 330 ms and the cache stayed
  empty. These figures are one machine's, not a guarantee.
- The cache entry of a module is keyed by the module's address as well as its content, so a new
  install (`namzu update` puts each version in a folder of its own) starts cold: the first launch of
  a new version compiles everything, and Node's portable mode does not help because it makes the key
  relative to the cache folder, not to the install. A changed file is never read from an old entry
  (checked by editing one chunk of an installed copy: the entry was refused and rewritten). Entries of
  versions no longer installed are not removed by Node; deleting `cache/compile` is always safe.
- The terminal writes the cache itself two seconds after the screen opens
  (`flushCompileCacheWhenIdle`, as `namzu acp` does), so a terminal that is closed or killed before it
  exits normally still leaves the next start warm. Measured on one machine, fresh home, the first
  session killed with SIGKILL four seconds after the prompt appeared: the next start took 727 to 850
  ms without the write and 525 to 544 ms with it.
- Windows: the Node documentation for this function names no platform
  exception, and the code does nothing platform-specific. It has been measured
  on Linux only; if a Windows file system refuses the folder, the launch runs
  uncached.

## Piped input to `exec`

`cat file | namzu exec "summarise this"` appends the piped text to the question.
Because "is anything being piped in" cannot be answered without reading (an
idle pipe, a pipe with data and a test runner's stdin look the same to the
operating system), `exec` waits a quarter second for the first byte when a
prompt argument is given. Input that starts in that time is read to the end,
however long it takes; `exec` with no prompt argument, or with `-`, waits for
the pipe as long as it takes.

That rule did not change. What changed is that the quarter second no longer
adds to the startup: the read starts at the same point and its deadline runs
from the same point, but the rest of the startup carries on while it runs, and
the piped text is added to the question just before it is sent. A pipe nobody
writes to (a CI step, a script that keeps stdin open) therefore costs close to
nothing extra instead of 250 ms. Two cases still wait before continuing,
because the text can change what happens next: a prompt that starts with `/`
(the piped text could change which command it names) and a missing prompt
argument.

Only that quarter second is promised. A producer that is slower to write its
first byte (a `curl` to a slow host) may or may not be caught, depending on how
busy the rest of startup is. Put the text in the prompt, or make sure the
producer writes promptly, if you depend on it.

`exec --json` still reads its optional history from stdin before it opens the
session, and still waits the quarter second there.

## Tools that cannot work are not sent

The first model request is mostly tool schemas (about 74% of 16k tokens in the
terminal). A tool that can only refuse is mounted in the session, so `/tools` and
the notices still name it, but it is *suspended* (`readyWhen`) and its schema is
left out of every request until it can work:

| Tool | Not sent when | Sent again when |
|---|---|---|
| `computer_use` | the provider cannot return images in tool results, the desktop host failed to start, or the host reports no control (screenshot, mouse, keyboard, clipboard, windows) | the host reports a control |
| `browser`, `browser_act` | the browser has no usable engine here | a profile switch or release finds one |
| `list_pals`, `send_pal_message` | the owner has no Pals registry | one exists |

Tools that work are untouched: nothing is shortened and the system prompt is
unchanged. Measured with the benchmark's fake server on a machine with no
vision-capable provider and no Pals, the terminal's first request went from 40
tools and 78,428 bytes (16,980 o200k tokens) to 37 tools and 73,149 bytes
(15,827 tokens), and `exec` from 29 to 27 tools and 52,904 to 51,666 bytes. A
machine whose browser cannot run drops the two browser tools as well (35 tools,
69,137 bytes).

## The bundled build

`@namzu/cli` ships as a code-split bundle, not one file per source module. `pnpm --filter @namzu/cli
build` runs `tsc --build`, which now writes only the type declarations (`emitDeclarationOnly`), and then
`packages/cli/scripts/bundle.mjs` (esbuild, ESM, Node 22 target), which writes every runtime file under
`dist/`: `bin.js` (the published `bin`, unchanged name and path), `index.js` (the package export), the
code-index process, and the shared chunks in `dist/chunks/`. Every `import()` stays its own chunk,
so the lazy command list above still loads lazily; only what a launch needs is read.

- `bin.js` is a few lines: it turns on the compile cache and the warning filter, then imports
  `bin-main.js` (the old body of `bin.ts`). The split is the point of the file: a static import is read
  with the file that holds it, and the bundler merges static imports into one file, so the cache would
  have covered everything except the one file that holds the code.
- Kept outside the bundle, because they are native, optional, or found by name or path:
  `@namzu/browser`, `@namzu/sandbox`, `@namzu/telemetry`, `@namzu/computer-use`, `node-pty`,
  `playwright-core`, `react-devtools-core` (an optional peer of the terminal library), and the two
  QuickJS packages the SDK resolves by path (`quickjs-emscripten-core`,
  `@jitl/quickjs-wasmfile-release-sync`, now direct dependencies of the CLI so that resolution does not
  depend on how a package manager lays out the SDK's dependencies). The SDK, the provider packages and
  the other npm dependencies are inside the bundle.
- A source that finds its neighbours with `import.meta.url` (`version.ts`, `skills/store.ts`, the
  scheduler's `installedBin`, `commands/acp.ts`) still sees the place it
  had in the old layout: the build rewrites the expression to the dist root plus the old path, so
  `../package.json`, `../../skills/` and `bin.js` resolve as before. The SDK's own `VERSION` is written
  into the bundle at build time.
- One consequence, and what is done about it: `@namzu/browser` is kept outside the bundle and imports
  `@namzu/sdk`, so it used to load the installed SDK package, about a thousand files compiled and
  linked a second time next to the bundled copy, only to reach a few helpers. That was most of the
  time the terminal spent between the first screen and a prompt that takes input (about 350 ms), and
  about 70 MB of memory. A peer dependency asks for the host's copy, so `packages/cli/src/sdk-peer-hook.ts`
  points that one import at `dist/sdk-peer.js`, the SDK as the bundle carries it (`module.registerHooks`,
  Node 22.15 and later; on an older Node, including 22.13 and 22.14 which the CLI still supports, nothing
  is installed and the package loads its own copy, as before, so those two get no saving). Only the browser package's `@namzu/sdk` import is redirected: `@namzu/telemetry`, which
  registers a tracer and a meter inside the SDK it loads, and `@namzu/sandbox` keep the copy they have
  always had. The browser package and the CLI now share one SDK, so an error class thrown by one is the
  one the other checks for. The terminal loads the browser package when a session mounts the
  browser tools (a few milliseconds now), and loads no telemetry, sandbox or analysis code until
  something uses it.
- `dist/` no longer holds one `.js` file per source file. Deep imports into `@namzu/cli/dist/...` were
  never part of the package's `exports`; `scripts/benchmarks/memory-recall.mjs` is the one script in this
  repository that read such a file.

Reference numbers, the same machine and method as above, baseline = the unbundled build of the commit
before this change, median of 7, two interleaved rounds (a loaded machine, so read the proportions):

| Metric | Unbundled | Bundled | Unbundled, cold compile cache | Bundled, cold compile cache |
|---|---|---|---|---|
| `namzu --version` | 49 ms | 36 ms | 57 ms | 35 ms |
| `namzu --help` | 50 ms | 40 ms | 60 ms | 36 ms |
| Files loaded at `--version` | 26 | 13 | 26 | 13 |
| Terminal, first byte | 500 ms | 195 ms | 833 ms | 259 ms |
| Terminal, first frame | 555 ms | 265 ms | 896 ms | 316 ms |
| Terminal, ready | 695 ms | 637 ms | 1,062 ms | 763 ms |
| Files loaded at the first frame | 1,720 | 85 | 1,720 | 85 |
| `exec` to request, stdin a terminal | 730 ms | 518 ms | 872 ms | 603 ms |
| `exec` to request, stdin `/dev/null` | 646 ms | 525 ms | 776 ms | 557 ms |
| `exec` to request, stdin an idle pipe | 719 ms | 615 ms | 805 ms | 702 ms |
| Terminal peak memory | 213 MB | 208 MB | 208 MB | 205 MB |
| `exec` peak memory | 193 MB | 157 MB | 198 MB | 158 MB |

The terminal is ready later than it paints because the session behind it (the SDK, the provider
discovery, the first-turn state) is loaded after the first frame in both builds; bundling does not
shorten that work. The published package is 5.1 MB packed (22 MB unpacked, source maps without
embedded sources); the SDK stays a dependency, so an install holds it twice.

## What the benchmark refuses

`node scripts/bench-startup.mjs --check` also reads the list of modules the loader saw before the
terminal's prompt took input (`scripts/startup-load-rules.mjs`) and fails when it holds a file of
`@namzu/telemetry`, `@namzu/sandbox` or `@namzu/analysis`, or a second copy of `@namzu/sdk` read from the
installed package. These are facts about the built output, not timings, so they hold on a loaded runner.
Without `--check` the same count is printed as `loaded before ready, not allowed`.

## Measuring it

```
pnpm -r build
node scripts/bench-startup.mjs --runs 7
```

`scripts/bench-startup.mjs` measures, against a fake model server on the
loopback interface (no real model is called):

| Metric | Meaning |
|---|---|
| `version ms`, `help ms` | Spawn to exit of `namzu --version` and `namzu --help`. |
| `tui first byte ms` | Spawn to the first byte on the pseudo-terminal. |
| `tui first frame ms` | Spawn to the composer box. |
| `tui ready ms` | Spawn to the composer's `❯` glyph in a trusted folder: the first frame, with the session still building (see "What ready means" below). |
| `tui discovery ms`, `tui session ready ms` | From the start-up record the build writes: how long provider discovery ran, and when the session was ready to send. |
| `tui key typed at the first frame is kept` | A key sent the moment the composer is drawn is in the composer once the session is ready. |
| `exec request ms (stdin tty / pipe / null)` | `namzu exec hello`, spawn to the request reaching the server, with stdin a terminal, an open pipe nobody writes to, and `/dev/null`. |
| `modules at --version`, `modules at tui first frame` | ES modules loaded, counted by a loader hook in a separate run. |
| `peak rss kB` | Peak resident memory of the process (Linux, from `/proc`). |

Every run gets a fresh `HOME` and `NAMZU_HOME` under `--work` (a temporary
directory by default), with `WSL_DISTRO_NAME`, `WSL_INTEROP` and `CI` unset and
`/mnt/*` removed from `PATH` (`--no-strip-mnt` keeps it). The compile cache
directory is a link to one shared folder, as a person's cache outlives a launch;
`--cold-cache` gives every run an empty one. Options: `--runs N`, `--build
<bin.js>` (compare two builds), `--only version,help,tui,exec`, `--out
<file.json>`, `--models-delay <ms>` (hold the fake server's `GET /models` back that
long, to show that nothing waits for it). The interactive screen needs `node-pty` from `@namzu/cli`. Each
metric is reported as median and range over the runs, after one warm-up run.
The budget gate below is what CI runs; the full table above stays a manual tool.

### The budget gate

```
node scripts/bench-startup.mjs --check
```

`--check` is the same machinery as a gate, and CI runs it (the
`Startup and resume budget gate` step, on both the pull-request and the
direct-push path). It measures these on the built CLI, each as a fresh
process per sample and the **median of at least five** (`--runs` below five is
refused): `version`, `help`, `exec` to the first model request with stdin an
open pipe and with `/dev/null`, `tui-ready`, the three phases of the terminal start (`tui-first-frame`, `tui-discovery`, `tui-session-ready`, read from the start-up record, wall time only) and `resume-request`, which is
`namzu exec --resume <id>` on a generated session of 400 turns (about 2,400 log
records and 3.3 MB, written through the SDK's own log writer so the format is the
shipped one) to the first model request. A resume that did not carry the session's
history is itself a failure, so the metric cannot quietly measure a fresh start.

Each metric is reported as wall time and CPU time (user plus system, on a ten
millisecond clock tick) and both are held to a budget. The budgets are in
`scripts/bench-startup.budgets.json`, not in a flag or an environment variable,
because a budget a run can loosen is a measurement. A limit is the reference
median x `ciScale` (3, how much slower a shared runner may be; a first, loose figure because no CI runner had been measured when it was set, to be re-derived from the first runs) x `headroom`
(1.25, run-to-run noise), with a floor of `minLimitMs` for the tiny figures. The
references were measured on 2026-11-01 pinned to two cores
(`taskset -c 4,5`), the largest of three runs' medians, rounded up to the next 10 ms (the figures below are the committed references):

| Metric | Wall ms | CPU ms |
|---|---|---|
| `version` | 40 | 30 |
| `help` | 40 | 30 |
| `exec` request, stdin pipe | 610 | 410 |
| `exec` request, stdin `/dev/null` | 490 | 400 |
| `tui-ready` | 670 | 760 |
| `tui-first-frame` | 420 | |
| `tui-discovery` | 30 | |
| `tui-session-ready` | 940 | |
| `resume-request` | 3,440 | 3,830 |

The gate also fails when a key typed at the first frame is not in the composer once the session is ready.
The three phase references were measured on 2026-11-30 (two cores, Node 24.22, the largest of three runs' medians:
first frame 382, 399 and 416 ms; discovery 18, 18 and 28 ms; session ready 809, 855 and 932 ms). No earlier reference
was changed.

### What ready means

`tui-ready` (670 ms) and the 1.1 to 1.2 seconds a clean start was found to take on a 32-core machine are not
in conflict: they end at different points of the same start. `tui-ready` stops at the composer's `❯` glyph, which is
drawn with the first frame, before provider discovery and before the session is built. The longer figure stops where the footer's
"starting…" goes away, the moment a message can be sent. The 670 ms reference was calibrated against the first
frame, so a slowdown in the session build passed the gate; the phase metrics measure it. On the same two-core
machine the first frame is at about 0.4 seconds and the session is ready at about 0.9.

This change does not make the start ready sooner. A repeat measurement against the build before it (three runs per
cell, interleaved, polled every 100 ms) found the same ready time to within the polling step, with and without a key
typed. What it adds is a footer that names the step that is running, keys that are kept, and the record that shows
where the time goes; the time itself is still spent mostly in the session build (see the record below).

The terminal takes typing from the first frame. Until the session is ready the footer says which step runs:
`discovering providers…` only while discovery runs (it takes a few milliseconds on a clean machine, more where
credential files are slow to read), then `starting…`. Keys typed meanwhile stay in the composer. An Enter pressed before the session is ready
holds the message (one at a time), the footer says `sends when ready · esc cancels`, and the message is sent as the first
thing once the session is ready; Esc puts it back in the composer, and a start that ends at the provider picker or
fails returns it to the composer too, so nothing typed is lost. A second Enter while one waits keeps its words in
the composer and says so. Two faults of the input stream showed once keys were kept, and are repaired
(`packages/cli/src/tui/early-input.ts`): Ink's keyboard check puts back the keys of its first 200 ms, which had
been read already, so they reached the composer twice; and keys that queue behind the busy first second are read
together, so `hello` and its Enter arrived as one chunk and the Enter was typed into the message. The same happens
whenever the program is busy, a reply being drawn included, so the stream is split at all times, not only during
the start: text, each Enter and each escape sequence read together are handed over as separate keys, and the Enter
sends exactly as a pressed Enter does. A bracketed paste (`ESC [ 200 ~` to `ESC [ 201 ~`) stays one piece, with its
carriage returns as text, even when it arrives in several reads and when the boundary between two reads cuts one of its markers. A folder that has to ask about trust keeps its message waiting through the question.

### The start-up record

Invalid `namzu debug startup` options exit 64 and identify the option or value.

Every interactive start and every `namzu exec` / `-p` start keeps a few named spans, so a slow start can be read
instead of guessed at. The last 20 starts are in `logs/startup.jsonl` under the Namzu home, one line each
(`packages/cli/src/startup-record.ts`). Times are milliseconds on the process's own clock; 0 is the moment it started.

```
namzu debug startup [--last <n>] [--spans] [--json]
```

prints the last starts as a table, newest first, each with its slowest steps named first (a step that sits inside a
longer one is listed before it, so the answer names the slow part and not the whole). `--spans` lists every step of
each start; `--json` prints the same facts for scripts. The spans:

| Span | What it covers |
|---|---|
| `module_load` | process start to the start of `main`: the modules loaded before anything runs |
| `cli_setup` and `cli_setup.runtime_import`, `.tui_import` | `main` to the terminal being launched; the runtime and the terminal screens are imported inside it |
| `first_byte`, `first_frame` | the first bytes on the terminal; the first frame committed |
| `discovery` and `discovery.windows_home`, `.credential_reads` | reading preferences and finding providers; on WSL the call into Windows that asks for the paired home; reading the credential files |
| `session_index` | opening the session store and bringing its index up to date |
| `session_build` and `session_build.<part>` | building the session: the provider driver, capabilities, the browser package, computer use, memory migration, plugin files, agent definitions, the sub-agent runtime, skills, plugins, MCP servers, reasoning |
| `ready` | the start could take a message (a terminal), or the session was built (`exec`) |

It holds names and numbers only: no path, no prompt, no file contents, no key. It adds one append of about 1 KB when the start is
ready: measured inside a real start it took 0.08 to 0.4 ms (open, write, size check, close). It never creates the
Namzu home, never fails a start, and `NAMZU_STARTUP_RECORD=off` stops it. The first run of the record on a clean
start showed 400 ms of a 1.17 s start in `session_build.browser_import` (loading `@namzu/browser` for a feature a
default start does not use), a cost the footer's old label had hidden.

Resuming that session costs about 3.4 seconds before the first request, against
about 0.5 for a new one; the reference records where it stands today, not where it
should be. Lower a reference when a change makes something faster, and raise one
only with the reason in the commit that raises it.

### The model list does not hold the composer

The terminal opens its composer as soon as the saved or automatic model is
known. A provider that cannot name a model's reasoning-effort levels from what
it already knows (most gateways and local servers) is asked for its model
listing, and that round trip used to sit between the first frame and a usable
composer. Now the session opens on the chosen model at once; the listing is
fetched in the background and the effort menu appears when it arrives. A message
sent before then goes to the chosen model with the provider's default effort,
and a launch `--effort` is not applied to it: the flag is checked against the
menu, so it takes effect when the menu arrives (a notice says if the model does
not offer it). Hypermode keeps working while the menu loads: it is independent of effort, so
it needs nothing from the menu, and turning it on says `Effort stays …`
whether or not the levels have arrived. If
the listing fails, the effort menu never appears for that session and nothing
says so; sending is unaffected. `/model` reads its own listing when opened and
says plainly when it cannot. `namzu exec` and ACP session creation still wait,
because they publish the effort levels in their first answer; Desktop's composer
does not wait on the list.

Terminal ready with the fake server's `/models` delayed (median of 7, quiet
machine):

| `/models` delay | Before | After |
|---|---|---|
| 0 ms | 678 ms | 678 ms |
| 300 ms | 973 ms | 696 ms |
| 1,000 ms | 1,734 ms | 716 ms |

### Reference numbers

Measured on WSL2 (Node 24.19), median of 7, warm file cache. Your numbers will
differ; the point is the proportions.

| Metric | Before | After | After, first run (cold compile cache) |
|---|---|---|---|
| `namzu --version` | 484 ms | 53 ms | 48 ms |
| `namzu --help` | 487 ms | 49 ms | |
| Modules at `--version` | 1,154 | 26 | 26 |
| Terminal, first byte | 650 ms | 483 ms | 660 ms |
| Terminal, first frame | 704 ms | 535 ms | 713 ms |
| Terminal, ready | 1,102 ms | 655 ms | 850 ms |
| `exec` to request, stdin a terminal | 996 ms | 589 ms | |
| `exec` to request, stdin an idle pipe | 1,254 ms | 666 ms | |
| `exec` to request, stdin `/dev/null` | 991 ms | 579 ms | |

What is left is mostly the SDK barrel (`@namzu/sdk` is one entry point of about
235 exports, about 250 ms to load) and the terminal's own screens. The SDK has
no narrower entry points yet, so the terminal and every command that runs still
load all of it.
