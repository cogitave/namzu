---
type: Reference
title: The bash tool
description: Which shell the builtin bash tool runs a command in, on the host and in a sandbox, what it strips from the environment, and how the permission rules follow that choice.
resource: packages/sdk/src/tools/command-shell.ts
tags: [sdk, tools, bash, permissions, sandbox]
status: stable
generated: { by: process:claude-code, at: 2026-09-23T00:00:00Z }
---

# The bash tool

`BashTool` (`packages/sdk/src/tools/builtins/bash.ts`, name `bash`) runs one command line and returns its output. Its `command` argument is its `commandArgument`, so permission rules read it as the commands it runs ([How command lines are read](command-lines.md)). That reading is only right for the shell that runs the line, and the tool is built so the two cannot differ.

# Which shell runs the command

On the host the shell is resolved once per process (`hostCommandShell`, `packages/sdk/src/tools/command-shell.ts`):

1. `NAMZU_BASH_SHELL`, when set, names the shell outright. `NAMZU_BASH_SHELL=/bin/sh` restores the shell the tool used before it ran bash. On Windows, `NAMZU_BASH_SHELL=cmd` (or a path to `cmd.exe`, so `%ComSpec%` works) keeps cmd.exe.
2. Otherwise the first `bash` in an absolute `PATH` directory, then `/bin/bash`, then `/usr/bin/bash`.
3. With no bash, `/bin/sh`.

On Windows the order is different, because the `bash` on a Windows `PATH` can be WSL's launcher, which runs the command in another system. Git for Windows' bash is looked up in a fixed order (`findGitBash`): `NAMZU_BASH_SHELL`, then `%ProgramFiles%\Git\bin\bash.exe`, then `%ProgramFiles(x86)%\Git\bin\bash.exe`, then the per-user install `%LOCALAPPDATA%\Programs\Git\bin\bash.exe` (skipped when `LOCALAPPDATA` is unset), then the install that holds the first `git` that `%SystemRoot%\System32\where.exe git` lists (its `bin\bash.exe`, one or two directories above the `git.exe`). A `git.exe` found inside the working directory is skipped, so a repository cannot plant the program that runs. Nothing is read from the registry and `where bash` is never asked. Without Git for Windows the tool falls back to cmd.exe and `windowsShellNotice()` carries the one-time notice shown in the session (`Git for Windows not found — shell commands run in cmd.exe and each one asks for approval. Install Git for Windows for full support.`).

The command runs as `<shell> -c <command>`: non-interactive, not a login shell, no startup files. bash in its default mode, not POSIX mode. On Windows with Git Bash the command runs as `bash.exe -c <command>` and is read in the `bash` dialect; the Windows-only details are below. Without Git Bash the tool keeps Node's platform shell (normally CMD) and reports the explicit `cmd` dialect. The CMD reading is conservatively opaque: command-specific allow rules and skill patterns decline it, and the existing unknown-program escalation requests exact-call review. A whole-tool gate allowance does not bypass this escalation. SDK query prompts disclose each active command tool's execution dialect, including minimal and cached prompts; sandboxed tools describe the guest's `sh` dialect instead of the Windows host.

An application running a confirmed script can select an installed interpreter
explicitly with `installedCommandShellForDialect('bash' | 'sh')`. The matching
`findCommandShellForDialect(dialect, probe)` accepts an injected probe for a
host's own resolution checks. Both return `undefined` when that interpreter
is unavailable; neither substitutes one dialect for the other. Pass the
returned `CommandShell` as `execHostShell(command, { ..., shell })` to use the
same process supervision, output capture and environment handling as the
live bash tool. Resolve it again before a later unattended run, since an
interpreter can be removed after confirmation. Native Windows returns no
explicit POSIX interpreter from these helpers. A matching
`NAMZU_BASH_SHELL` override must name an absolute executable path for an
explicitly selected script shell, so confirmation and fire cannot resolve a
relative name from different working folders.
When no matching override is set, explicit resolution prefers `/bin/bash`
or `/usr/bin/bash` (and `/bin/sh` or `/usr/bin/sh` for `sh`) before looking
through absolute `PATH` directories. This keeps a later `PATH` change from
silently replacing a standard interpreter for a scheduled run.

bash reads one startup file even non-interactively, the one `BASH_ENV` names, and it takes shell functions (`BASH_FUNC_*`) and parser options (`SHELLOPTS`, `BASHOPTS`) from its environment. Each of those could change what a line means after the rules read it: a function named `git` makes `git status` run something else, and `BASHOPTS=extglob` changes how `!(…)` parses. So they are removed from the environment of the spawned bash, together with `ENV`. The environment gains `NAMZU_SCRATCH`, the session's scratch folder under a short name (a link `<private temp root>/s-<8 hex>` to the real folder; the real path when the link cannot be made; unset for a sandboxed turn, which has no scratch folder; a value the host put in `turnConfig.env` wins), and `NAMZU_STARTED_BY_SESSION=1` (last, whatever the caller handed in): every command the tool runs, its background jobs and what they start carry it, so `namzu send` can tell a command a session ran from a person's own terminal ([Watching a session](../cli/watching-a-session.md#not-from-a-tool-or-an-agent)). `/bin/sh -c` never read them, so a command sees the same environment it did before, minus variables only bash acted on.

`bash` takes an optional `description` (at most 200 characters), the model's own few words for what the command does; a background job started with it, or a foreground command moved to the background, keeps it as `BackgroundJob.description` for a host to show instead of the command line (`BackgroundJobRegistryRef.start` and `adopt` take it). Background jobs (`run_in_background`) run in the same shell (`packages/sdk/src/runtime/jobs/registry.ts`), started by the same `spawnHostShell`; see [a job that cannot start](../cli/background-jobs.md#a-job-that-cannot-start). To be told about each line a long-running command prints, rather than when it finishes, the model uses the opt-in [monitor tool](monitor-tool.md), which starts the same kind of job and delivers its stdout lines as events.

A finite background command is not waited for: the model is told when it exits, ends its turn or keeps working, and does not poll. `wait_for_job` without an output condition is for a result needed inside the current step.
For a persistent server, set `output_contains` to its exact readiness marker and
optionally `output_stream` to `stdout`, `stderr` or `either`. This bounded
observation can return while the process remains running and never holds a
finishing turn open until exit. It does not establish service health. The
registry API, byte cursors, independent pipe matching, cancellation and explicit
retention gaps are described in [Observing background output](tool-execution.md#observing-background-output).

## Read-only lines

`isReadOnly` and `isConcurrencySafe` of the builtin tool are decided per call from the command line (`isReadOnlyCommandLine`, `authorization/readonly-commands.ts`). A line is read-only when every command in it is on the vetted list and nothing in it is decided at run time. A read-only call runs without review in `prompt` and `accept-edits`, is allowed in `plan`, and runs beside other read-only calls instead of alone.

What is vetted:

- Commands that read and print, with any arguments: `cat`, `head`, `tail`, `wc`, `stat`, `ls`, `echo`, `diff`, `du`, `df`, `id`, `uname`, `basename`, `dirname`, `realpath`, `readlink`, `cut`, `tr`, `column`, `sort`-free helpers such as `tac`, `rev`, `fold`, `fmt`, `nl`, `od`, `hexdump`, `strings`, `cmp`, `comm`, `paste`, `which`, `type`, `seq`, `sleep`, `true`, `false` and the rest of that list.
- Commands with fixed shapes: `pwd`, `whoami`, `alias` (no arguments), `cd` (one), `history [N]`, `arch [-h]`, `ifconfig [iface]`, `ip addr`, `node -v`, `python3 --version`, `claude -h`, `docker ps|images` (not pointed at another host or context), `uniq` (flags only), `jq` (not `-f`, `env`, `include`), `find` without `-delete`, `-exec`, `-execdir`, `-ok`, `-okdir`, `-fprint*`, `-fls`, `-files0-from`.
- A plain `timeout DURATION prog ...`, decided as `prog`: the wrapper only puts a deadline on the command, so `timeout 30 git status` is read as `git status` and `timeout 2 sed -n 1,5p f` as that printer. Only that plain form unwraps; an option of `timeout`'s own (`-s`/`--signal`, `-k`/`--kill-after`, `--preserve-status`, ...), a duration that is not there or is not one `timeout` takes (`soon`, `1m30s`), a wrapper or program name in quotes, a line with nothing left after it, and a program an enabled plugin supplies under the wrapper's own name all ask, and so does a command the shell answers itself (`cd`, `alias`, `history`), because the wrapper starts an executable that cannot reach the builtin. No other wrapper is unwrapped here: `env`, `nice`, `command`, `sudo` and the rest still ask.
- Commands whose every flag must be in a table with the kind of value it takes: `git diff`, `status`, `log`, `show`, `shortlog`, `blame`, `branch`, `tag`, `ls-files`, `ls-remote`, `cat-file`, `describe`, `for-each-ref`, `grep`, `merge-base`, `reflog`, `remote`, `remote show`, `rev-list`, `rev-parse`, `stash list`, `stash show`, `worktree list`, `config --get`; `grep`/`egrep`/`fgrep`, `rg`, `file`, `sort`, `tree`, `base64`, `sha256sum`/`sha1sum`/`md5sum`. A flag in no table refuses the line, which is why `git diff --output=f`, `git -c k=v status`, `--exec-path` and `--config-env` are never read-only, and why `git fetch` is not on the list. `git branch` and `git tag` are read-only only when listing; a name that would create one is not.

What refuses a line: a `$` outside single quotes — the start directory, `$PWD` or `${PWD}`, is the one exception, read as that directory written out, alone or as the leading part of a longer word, so `grep -r foo "$PWD/src"` is decided like the same line with the path typed out; the expansion may not name another variable (`$PWDfoo`) and a default value (`${PWD:-.}`) is decided at run time, so both still ask, and so does any line that also runs `cd`, after which the variable no longer names the start directory — a substitution, a subshell, a group, a background `&`, a here-document, a redirection other than to `/dev/null` or a descriptor copy or an input from a plain file, a `~user` or UNC path, a glob on a command that is not a plain reader, a leading assignment other than the harmless set (`LANG`, `TZ`, `NO_COLOR`, ...), `cd` next to `git`, a program written with a path or in quotes, and a call that runs in the background or leaves the sandbox.

A read-only line is still subject to the path floor: `cat /etc/hosts` outside the roots is asked about, and for a line the read-only recogniser accepts the floor reads `$PWD`/`${PWD}` as the directory the line starts in, so `cat "$PWD/../secret"` is asked about exactly as `cat ../secret` is. Any other line keeps `$PWD` as a word decided at run time, so a write through it (`rm "$PWD/x"`, or after `PWD=/etc`, `export`, `read`, `declare`, `for`, `eval`, `cd`) is asked about. An unquoted `$PWD` is read as the directory only when every character of the directory is a plain one (letters, digits and `._/@%+,:=~-`); otherwise splitting or globbing could change what the word names, so on a read-only line it is asked about. `sed` is read-only only as a printer: `-n` (also `-E`, `-r`, `-s`, `-u`) with one script of print commands over line numbers (`sed -n '1,40p' f`, `sed -n '5p;$p' f`, `2~3p`, `3,+4p`); `-i`, `-e`, `-f`, `--`, substitutions, `w`, `r`, `e`, `d`, blocks and regular-expression addresses all refuse the line. `awk` (also `gawk`, `mawk`, `nawk`) is never read-only, a plain `awk '{print $1}' f` included: it is a launcher (an awk program can run a command, write a file or open a socket), so every awk line goes to the normal review. No command reads a process's environment as a read-only line: a word or `<` target naming `…/environ`, or a glob under `/proc`, refuses it, as `env` and `printenv` do. `git --no-optional-locks` and `git --no-pager` before a vetted subcommand change nothing, `git status --ignored=<mode>`, `git ls-files --format`, `git grep -I` and `git grep -a` are not vetted (a bare `--ignored` is). A repository's own `.git/config` or `.gitattributes` can name a program that `git status`, `diff`, `ls-files`, `grep` and `blame` (`core.fsmonitor`), `git diff` (`diff.external`, `filter.<name>.clean`) and `git diff`, `log -p`, `show` and `blame` (`diff.<driver>.textconv`) then run. The recogniser reads the line, not the repository, so for those commands the defence is that the project is trusted; a line that is read-only here is not safe in a repository you do not trust. `-c`, `--config-env`, `--exec-path`, `--git-dir` and `--ext-diff` are refused. `cd` followed by read-only commands is read-only; `cd` next to `git` or `gh` is not, because the folder it enters may hold a repository whose configuration runs programs. `gh` is read-only only as one of these forms, with the flags its table names: `gh pr view|list|diff|checks|status`, `gh issue view|list|status`, `gh repo view`, `gh run list|view`, `gh release list|view`, `gh workflow list|view`, `gh label list`, `gh auth status` and `gh search repos|issues|prs|commits|code`. Everything else asks: `gh api` (any method), `--web`, `-q`/`--jq`, `-t`/`--template`, `--output`, `--hostname`, a global flag before the subcommand, `GH_HOST=`, `GH_REPO=`, `GH_PAGER=` or any other `GH_*`/`PAGER` assignment, `checkout`, `clone`, `config`, `alias`, `extension`, and any first word that is not a core command (an extension runs arbitrary code). `gh` sends its stored token to the host a repository argument names, so a value with a scheme (`://`), an `@`, a `~`, a network path or two or more slashes (`--repo host/owner/name`) is refused; `--repo owner/name` is the ordinary form. `gh` pages output only on a terminal and the tool captures through a pipe, so a configured pager does not run. Not ported: `awk`, `ps`, `lsof`, `ss`, `date`, `man`, `xargs`, `fd`, `docker logs|inspect`, `printf`, `[[`, `test`, and its check of the working directory for a planted bare repository.

## Job-exit delivery to a host

A host can pass a session-owned `BackgroundJobRegistry` as
`QueryParams.backgroundJobs` and its session id as `backgroundJobOwner`, so jobs
survive the turn that starts them. Subscribe to the registry's `onExit` to
show an immediate status update and retain each exit for the next turn. The
turn sends a notice as a `job-exit` context message after the tool batch, or at
the end of the turn, when it can. `QueryParams.onJobNoticeDelivered(jobIds)` acknowledges only
those notices, after they enter the turn's messages. The host can remove the
acknowledged ids from its pending set. An exit after the last delivery point
receives no acknowledgment and should be passed to the next model turn; an
exit event by itself is not proof that the model received it. The [CLI job
view](../cli/background-jobs.md#learning-that-it-ended) uses this handoff.

# In a sandbox

A sandbox runs the guest's own binaries, and a microVM or Kubernetes image may have no bash. The tool passes the guest `/bin/sh -c '<launcher>' sh '<command>'`, where the launcher runs `bash -c` when `command -v bash` finds one and `/bin/sh -c` when it does not (`sandboxShellSpawn`). The command travels as an argument and is never spliced into the launcher's text. The startup variables above are dropped from the `env` the tool hands the sandbox; the guest's environment is otherwise the sandbox's allowlist. A background job in a sandbox (`Sandbox.spawnDetached`) goes through the same launcher.

# How the rules follow the choice

`ToolDefinition.commandDialect` says which dialect a tool's command line is read in. The bash tool answers:

| Where it runs | Shell | Dialect |
|---|---|---|
| Host with bash | `bash -c` | `bash` |
| Windows host with Git for Windows | Git Bash `bash.exe -c` | `bash` |
| Windows host without it, or `NAMZU_BASH_SHELL=cmd` | `cmd.exe /d /s /c` | `cmd` |
| Host without bash, or `NAMZU_BASH_SHELL` naming a shell that is not bash | `/bin/sh -c` | `sh` |
| Sandbox, including a call approved to leave it | bash if the guest has it, else `/bin/sh` | `sh` |

A non-zero sandboxed result is read for who refused it (`attributeSandboxFailure`, `packages/sdk/src/sandbox/denial.ts`; `SandboxExecResult.attribution`). On the bwrap and Seatbelt tiers, a read-only-filesystem error, or a permission error naming a path outside the root, the added directories and scratch space, adds a bracketed note that this *looks like a sandbox denial* (inferred from the error text, not proven) and that a retry will fail the same way, so the model asks to leave the sandbox instead. A launcher setup failure (a `bwrap:` line other than a failed exec, an `unshare:` or `sandbox-exec:` line) is reported as a runner failure rather than as the command failing: `success` is false, the error says so, and `data.sandboxAttribution` carries `denial` or `runner-failure`.

In the `sh` dialect every construct bash and a POSIX shell such as `dash` read differently makes a line opaque: `$'…'`, `$"…"`, `|&`, `&>`, `&>>`, `<<<`, `;&`, `;;&`, arrays and `+=`, `[[`, `((…))`, `$[…]`, `for ((…))`, `select`, `function`, `coproc`, `time`, brace expansion, `{fd}>` redirections, bash-only `${…}` forms, and a few quirks of bash's line handling. An opaque line is never approved by an allow rule or a skill's `Bash(<pattern>)` entry, so it goes to review. A line that is not opaque means the same in either shell, which is why a sandboxed line can be read in `sh` without knowing what the guest has.

The query executor asks the tool for its dialect on every call it authorizes, with `sandboxed` true whenever the turn has a sandbox (`ToolExecutor.commandDialect`), and passes it to the gate (`ToolCallContext.commandDialect`) and to skill grants (`SkillGrantSet.coveringSkill`). A caller of `AuthorizationGate` or `evaluateRule` that does not pass one gets `sh`.

# Timeouts and output

Command output reaches the model as the command printed it, terminal escape sequences (colour, cursor movement) included: the `output` text of a `bash` result (host and sandbox), the output a `job` read and `wait_for_job` return, and the live `tool_progress` message are raw, as are `facts.stdout` and `facts.stderr`, `createHostOutputDecoder` and `decodeHostOutput`, a background job's output file and the registry's retained output. Deciding what to draw is the host's: the CLI draws the colour and removes cursor and screen controls (see [Terminal design](../cli/terminal-design.md#colour-codes-in-command-output)), so a command that colours its output through a pipe never shows `\u{001b}[32m` as text. The progress line is the last 160 characters of the latest line, kept whole when the cut would fall inside an escape sequence; a partial line can still end inside one, and a host that draws `tool_progress` text must drop it. `plainTerminalText(text)` (exported by `@namzu/sdk`) does that and the rest for a host that shows plain text: it drops CSI, OSC (an OSC 8 link keeps its visible text) and other escape sequences, a sequence cut off at the end of the text included, and applies carriage return, backspace and `ESC [ K` the way a terminal does, so a progress bar shows its last frame and not every redraw; newline and tab stay, other control characters go. Desktop hands its window progress text through it (progress that is only codes, such as a spinner clearing its line, is dropped so the last real line stays), and the AG-UI adapter sends the `TOOL_CALL_RESULT` content and replayed tool messages of `bash`, `job`, `wait_for_job` and `run_code` through it; the result of any other tool is sent as it is. The AG-UI adapter does not forward `tool_progress` at all. The SSE bridge (`createSseBridge`) still sends `tool.progress` messages raw, as printed.

`NAMZU_BASH_TIMEOUT_MS` sets the default timeout (two minutes) and `NAMZU_BASH_MAX_TIMEOUT_MS` the most a call may run for (ten minutes; a larger `timeout` is clamped to it rather than refused, and a timeout message reports the deadline that was applied). A foreground command still running when its timeout elapses is **moved to the background, not killed**, wherever the turn has a job registry (`context.backgroundJobs.adopt`; the CLI session and any host that passes `QueryParams.backgroundJobs`). The same process becomes a job under the turn's owner, with what it had printed so far as the start of its output, and the call returns normally with that output and a line naming the job: it did not finish within its `Ns` timeout, was not stopped, and will be announced when it ends; the `job` and `wait_for_job` descriptions say how to await, read or stop it. The call result's `data` carries `jobId`, `background: true`, `timedOut: true` and `movedToBackground: true`, and the CLI lists it with the other shells like a `run_in_background` job. A Stop of the call after that does not touch the job. The kill stays, with `timedOut` and the old message, when there is nothing to take the process over (no registry, a sandboxed turn, a `dangerously_disable_sandbox` escape), when the command is only a `sleep` (alone or heading a chain), when the owner is at its job limit, and when `NAMZU_DISABLE_BACKGROUND_TASKS` is set to anything but empty, `0` or `false`; with that variable set `run_in_background` is also refused. Before this change every timeout killed the command: set `NAMZU_DISABLE_BACKGROUND_TASKS=1` to get that back. A job's output is kept by the registry (1 MiB tail) and read through `job`; where the host gives the registry an `outputDirectory` (the kernel does, as the `jobs` folder of the session's scratch folder), every byte is also written to `<dir>/<job id>.log` (mode 0600, up to 256 MiB), `BackgroundJob.outputFile` and the result's `data.outputFile` carry the path, and the start result, `job read` and `wait_for_job` say it in words. The tool's description tells the model that long and background output is saved for it and not to redirect output into files of its own. `NAMZU_BASH_MAX_BUFFER_BYTES` caps captured output on the host (100 MiB). Inherited credential-shaped variables are withheld from the host command (`packages/sdk/src/tools/env-scrub.ts`); when a failing command had some removed, its result carries the count in `data.withheldEnv` and no note in its text, and the kernel tells the model once, in a framed user-role notice of its own (`kind="credentials"`) after the tool batch, how many were removed (never which), that they read as unset, and to ask the user for one when a failure looks like a missing credential. The notice is sent again only when the count changes, and not again while the conversation still holds it. A result states what happened (job id and state, the timeout and that the command was not stopped); how to wait for, read or stop a job is in the descriptions of `bash`, `wait_for_job` and `job`.

## `node` on the shell's PATH

The runtime is often started by an absolute path whose directory is not on the user's PATH, so `node --test` would fail with exit 127 while Namzu itself runs on that binary. A host command, a background job and a sandboxed command therefore get the directory of the running node binary (links resolved) at the END of their `PATH`, but only when no `node` resolves on the `PATH` they would otherwise have (`utils/node-on-path.ts`, `withNodeOnPath`). A `node` the user has installed always comes first, and the user's `PATH` is never reordered. Nothing is added when the running program is not a plain node binary (an embedded runtime), or when `PATH` is unset. The environment facts tell the model when this applies (see [Context and compaction](../cli/context-and-compaction.md#execution-environment-facts)).

A command that exits 127 because `node`, `npm`, `npx`, `pnpm`, `python`, `python3`, `cargo` or `rustc` is not found ends its output with one bracketed line: the program is not on the shell's PATH, look it up once (`command -v`, or the tool's usual install folder) and call it by that full path, on WSL a Windows install is `<name>.exe` and takes Windows paths (`wslpath -w`), and keep the command that works (`commandNotFoundHint` in `tools/builtins/exit-semantics.ts`). Any other missing command keeps the plain failure.

## The working directory between calls

A `cd` in a foreground command carries over: the next `bash` call of the same session starts in the directory the last one ended in. Nothing else does; variables, functions and aliases are gone. The shell writes its physical directory (`pwd -P`) to a private file as the command's last act, and the tool reads it back (`packages/sdk/src/tools/builtins/bash-cwd.ts`). A command that ends the shell itself (`exit`) records nothing, so the directory stays as it was.

The new directory must lie inside the turn's roots: the working directory, the directories added for the session and any path this call was approved to reach. A command that ends outside them is put back at the working directory and its result ends with `Shell cwd was reset to <working directory>`. A carried directory that has since been removed is dropped and the call starts at the working directory. The exit status is the command's own.

This applies to a host shell on a POSIX system. A sandboxed command (including an approved escape), a Windows shell and the file tools do not use the carried POSIX directory: relative paths in `read`, `write` and the other file tools still resolve against the working directory. A host background job starts in the carried directory but does not change it.

Host authorization must use the same directory as execution, not assume the session's original directory. `effectiveBashWorkingDirectory(sessionId, workingDirectory, { sandboxed?, shell? })` returns that directory synchronously; `shell` defaults to the resolved host shell, and a missing session id, a sandboxed call, a Windows shell or a shell without a path returns the original working directory. Call it afresh for each authorization. The SDK's shell protected-path, outside-root and catastrophic-removal checks use this directory to resolve operands while keeping the original session roots as the authorization boundary. A carried cwd inside `.git/hooks`, for example, does not turn a relative `pre-commit` write into an ordinary project-file write. The original working-directory removal floor is retained as well.

The query executor pins the directory checked for each prepared builtin bash call. If an earlier command in the same batch, or another overlapping command, changes it before execution, the call is refused and must be retried for a fresh check; it is never silently run in the newly carried directory. Nested dispatch cannot open operator review, so a nested call with a protected-path, removal, outside-root or other escalation is refused and must be issued directly. These checks do not grant access or replace host permission rules.

Protected-path writes require per-call human review in `bypass` and `classify` as well as other modes; without a reviewer they are refused. A classifier or remembered broad allowance is not approval to plant a hook or change tool configuration.

## A printed file counts as read

A file a successful `bash` call printed is on the session's read ledger, so `edit` accepts it without a separate `read`. A line counts only when every segment is a plain file printer (`cat`, `nl`, `tac`, `less`, `more`, `rev`, `bat`, `head`, `tail`, `sed -n` with a print-only script), a command that changes nothing (`echo`, `printf`, `true`, `pwd`, `ls`, `wc`, `stat`, `file`) or `cd <dir>` joined to what follows by `&&`, and the line has no redirection into a file. File operands must be plain words: a glob, a variable, a substitution or `~` earns nothing for that operand. Operands resolve against the call's working directory, plus any `cd` in the line.

- `cat` and `nl` with no range, and `sed -n p`, record the whole body. `head`, `tail`, a `sed -n` range, a ranged `bat`, and any printer whose output feeds a pipe record a window: enough for `edit`, never taken as the whole file, and it does not replace a whole body already held.
- A pipe is allowed only into another printer (`cat f | head -20`). Piped into anything else (`cat f | grep x`) the line earns nothing, since the model saw a filtered view.
- A failed command earns nothing. A file that changes after it was printed is refused by `edit` as stale, as after a `read`.
- A sandboxed turn earns nothing, because the ledger's keys there are sandbox paths.

## Long sleeps

Where the host has background jobs, a call that opens with `sleep` for 25 seconds or more (alone, or followed by `&&`, `;`, `||` or a pipe) is refused before it runs, and the result says to run a background until-loop (`run_in_background`, then end the turn: the exit is announced) or `monitor`. A chain of two or more `sleep <seconds>` sub-commands that add up to 25 seconds or more is refused the same way. A `timeout` of less than ten minutes wrapped round a sign-in or an until-loop, found in any sub-command (after `VAR=value`, `env`, `timeout` or `gtimeout`) by its command words (`login`, `./login.sh`, `gh auth`, `until`; a flag such as `--auth` or a path such as `/auth/health` does not count), is refused in the foreground and as a background launch: a sign-in waits for a person, and a short cap ends it first, so the result says to drop the wrapper. The guard recognizes a first sub-command exactly shaped as `sleep <numeric seconds>`; it is a waiting-workflow hint, not a shell security parser. A suffixed operand such as `sleep 30s`, a variable operand, a sleep later in a chain, a shorter one, and any call with `run_in_background` (for the sleep checks; the timeout-wrapper check applies to it too) are not affected, nor is a host without background jobs or with them switched off.

## Moving a running command to the background

A foreground command can also be handed to the job registry by the person, wherever the call could be moved at its timeout (a registry with `adopt`, no sandbox, `NAMZU_DISABLE_BACKGROUND_TASKS` unset). Three things move it, none of them stopping it:

- **The person asks.** After the command has run for two seconds (`FOREGROUND_HANDOFF_AFTER_MS`) the call offers itself through `context.backgroundJobs.registerForeground`; the registry's `foregroundCommands(owner)` lists the offers, `backgroundForeground(owner, 'user')` takes them over and `onForegroundChange` says when the list changed. The CLI binds this to Ctrl+B.
- **A message must reach the model.** `backgroundForeground(owner, 'message')`; the CLI does it when the person sends a message while the command runs, so the message is not held until the command ends.
- **The person interrupts the turn.** An abort whose reason is a user cancellation (`TurnCancelled('user')`: Esc in the CLI) hands the process over instead of killing it, at any time, and a command that is only a `sleep` moves too. An abort that a parent, a budget or a hook caused still kills the command.

The call returns normally with what the command printed so far and a line saying why it moved (`handedOffMessage`); `data` carries `jobId`, `background: true`, `movedToBackground: true` and `backgroundedBy` (`user`, `message`, `interrupt` or `timeout`), without `timedOut` unless the deadline moved it; the typed `facts` carry `background: true`, `continued: true`, the `jobId` and, for a timeout, `timeLimitMs` (the limit that moved it), which a host draws as "continues in the background" and uses to find the job. If the owner is at its job limit or the host cannot take the process over, the command stays where it is, and an interrupt kills it as before. `NAMZU_DISABLE_BACKGROUND_TASKS` turns all of this off.

## A command has no input

A foreground command gets no keyboard. `spawnHostShell` starts it with stdin on the null device (`['ignore', 'pipe', 'pipe']`) on every platform, so `read`, `cat` or a Python `input()` meets end-of-file at once instead of waiting for the command's timeout. A caller that feeds a child, such as a shell hook writing its event JSON, passes its own `stdio` and keeps a pipe. Background jobs were already started this way. There is no terminal either, so a program that opens `/dev/tty` fails immediately.

The model is told the same thing: the tool description and the message that says a command moved to the background both carry `COMMAND_HAS_NO_INPUT` (`bash.ts`), which says a question or password prompt cannot be answered there and to use a non-interactive flag, pass the answer in the command, or ask the person. The sandbox path hands the command to the backend's `exec`, which supplies stdin only when a call gives it text, so it is unchanged.

## Git Bash on Windows

Reading cmd.exe lines is not possible for the permission rules, so with cmd every command line was "a program decided at runtime" and needed a person in every mode, and a model's POSIX syntax did not run. With Git Bash both go away. What differs from a POSIX host:

- The spawn is hidden (`windowsHide`), not detached, with stdin on the null device, so a command that reads input sees end-of-file instead of waiting for its timeout. The environment gains `GIT_EDITOR=true`, and a unique `NAMZU_SHELL_TAG`.
- A redirect to the Windows null device (`>nul`, `2>NUL`, `&>nul`, `>>nul`) is rewritten to `/dev/null` in the tool's input, before the permission rules read the line and before it runs. In bash `nul` is an ordinary file name, which Windows then cannot delete. A line with `<`, `$` or a backtick is left alone.
- Killing a command ends the whole tree. `taskkill /T /F` alone misses what Git Bash forked, because the process that forked has already exited and the command's Windows parent no longer exists (`sleep 60; echo done` leaves `sleep`). So the kill first finds every process whose environment carries the shell's tag, from inside the msys runtime, and ends them, then runs `taskkill /T /F`.
- The model is told. The system context reads `Execution shell for bash: bash (Git Bash on Windows, host).` and the tool description gains `WINDOWS_BASH_GUIDANCE`: Git Bash (POSIX sh), not cmd.exe or PowerShell; `/dev/null` not `NUL`, forward slashes, `$VAR` not `%VAR%` or `$env:VAR`; PowerShell is started as a program and bash reads the line first, so a script goes in single quotes (`powershell -NoProfile -Command '$x = 1; $x + 1'`) or, when it is longer or has quotes, through a quoted heredoc (`powershell -NoProfile -Command - <<'PS'` … `PS`), never in double quotes, where bash replaces every `$name` before PowerShell sees it. A program or file is opened with `powershell -NoProfile -Command 'Start-Process program.exe'`; bash reads a lone `/c` as a path, so `cmd.exe /c start …` does not run (`cmd.exe //c start …` does). `-File` is not for scripts with non-ASCII text, since Windows PowerShell 5 reads a `.ps1` without a BOM as ANSI. A text file is written with `[System.IO.File]::WriteAllText($path, $text)`, which is UTF-8 without a BOM; `Set-Content -Encoding utf8`, `Out-File` and `[System.Text.Encoding]::UTF8` add one in Windows PowerShell 5. The environment facts repeat the short form.
- Paths are the host's: `cwd` is the Windows path and Git Bash shows it as `/c/…` or `/tmp/…`. `!command` in the composer is the operator's own shell and stays on cmd.exe.

## Native Windows metadata migration

`ShellDialect` now includes `cmd`. The native Windows `hostCommandShell().dialect` and unsandboxed `BashTool.commandDialect()` changed from `sh` to `cmd`, and with Git for Windows installed they are now `bash`. To keep cmd.exe on such a machine set `NAMZU_BASH_SHELL=cmd`. Consumers must handle this third value in exhaustive
switches and pass it into authorization reads. Do not relabel CMD as `sh` to
retain previous command-pattern allowances: POSIX single quotes and escaping
can hide commands that CMD executes. Use an exact-call review or an explicitly
selected POSIX interpreter. `NAMZU_BASH_SHELL` remains an explicit POSIX
interpreter override; Windows `bash.exe` and `sh.exe` paths are recognized.
There is no automatic PowerShell or WSL selection (a `powershell` tool for machines without Git Bash is not built). Sandboxed Linux guest
commands continue to be read as `sh` even on a Windows operator device.

## The dangerous-command floor

A gate configured with `denyDangerousPatterns: true` carries a `deny_dangerous_patterns` rule first in its list, ahead of every operator rule. It reads the commands a shell line runs (`packages/sdk/src/authorization/dangerous-commands.ts`, on the shell lexer), not the raw text, so a word in quotes, an `echo` argument, a heredoc body or a comment is never a match, and a real `sudo` after `;`, `&&`, `|`, in a subshell, in `$( )` or in a `bash -c` payload still is. It has two tiers:

- **Stop** (decision `deny`, every mode): a recursive removal of the file system root, the home folder, a top-level directory, or a variable that may be empty followed by one; `mkfs` on a device; `dd` with `of=/dev/…` (not `/dev/null` and friends); a fork bomb; `chmod 777 /`. `rm -f /usr/local/.wtest` is not one.
- **Ask** (decision `review`): `sudo`, `doas`, `pkexec`, `su -`, `ssh user@host`, `eval` of a dynamic string, a `curl` or `wget` piped into a shell. A mode that asks puts the question to the person, who can allow it once; `bypass` and `auto` approve it like any other review. It is not an ask rule (`explicitReview` and `askRule` are not set on the call).

The floor also reads through the programs that run another program: `xargs` and `find -exec`/`-execdir`/`-ok` (so `xargs sudo …` asks and `xargs rm -rf /` stops), a head word that is a variable the line sets (`S=sudo; "$S" ls`) or a substitution that only prints a name (`$(echo sudo) ls`). `find <root, home or top-level directory> -delete`, or with `-exec rm`, stops when no test (`-name`, `-type`, `-mtime`, …) narrows the match; `find / -name '*.o' -delete` is not one. `mkfs` is a stop only when an argument is a device (`mkfs.ext4 disk.img` is not; a path only known at run time asks), `shred /dev/…`, `wipefs -a /dev/…` and a redirection to a device (`> /dev/sda`) stop, and `/dev/shm`, `/dev/pts`, `/dev/tcp` and `/dev/udp` are not devices for `dd` or a redirection.

`denyDangerousPatterns: 'strict'` keeps the previous behaviour: every entry of the raw-text list (`DANGEROUS_PATTERNS`) is a `deny` in every mode, matched anywhere in the text. A rule `{ type: 'deny_dangerous_patterns', strict: true }` is the same thing written as a rule.

A refusal's reason is the specific one: `Blocked by the authorization gate: this command removes the file system root.` followed by `Nothing ran. Do not retry it or a reworded form; tell the user what you were trying to do and let them run it or decide.` The first line is what a host shows the person (`ToolFacts` `failure.note`).

The `bash` and `monitor` tools keep their own check as a second line. It stops only the first tier, so it never takes back a command the gate let through as a question.
