---
type: Reference
title: Background jobs in the CLI
description: How a command started with run_in_background outlives its turn, how the model waits on or learns that it ended, what /tasks shows, and how a job runs inside the sandbox.
resource: packages/cli/src/tui/agent.ts
tags: [cli, jobs, shell]
status: stable
generated: { by: human:bahadirarda, at: 2026-09-02T00:00:00Z }
---

# Background jobs in the CLI

# Starting one

The model passes `run_in_background: true` to `bash` for work that legitimately outlasts a tool call: a dev server, a watcher, a long build. The call returns the job's id at once and the turn goes on. The `job` tool reads a job's output (`action: read`, with the previous call's `next_offset` to see only what is new), lists them, or stops one. A foreground command that runs past its `timeout` becomes such a job too instead of being killed (see [Timeouts and output](../sdk/bash-tool.md#timeouts-and-output)); `/tasks` and the `N shells` pill show it like any other, and Desktop lists it in [its Background tasks pane](desktop.md#the-background-tasks-pane). A job's exit is announced to the model, so it does not poll; `wait_for_job` (below) is for a result needed inside the current step, and `job` with `action: read` in a loop is never the way — `job`'s own description says so.

# What a job is called

`bash` takes an optional `description`, a few plain words for what the command does ("Run full test suite"). A job started with one (a `run_in_background` call, or a command that was moved to the background) keeps it as `BackgroundJob.description`, and the CLI uses it wherever it names the job to a person: the row when it ends (`Background command "Run full test suite" finished (exit code 0)`), the `/tasks` list, and a `Task:` line in the job's detail view. A job without one is named by its command, shortened to its first line with a leading `cd <folder> &&` dropped. The model's cursor line at the end of a `job` or `wait_for_job` result (`[job <id> is exited with code 0; next_offset 2010; the whole output is in <path>]`) is not shown in the transcript; the model still reads it.

# Where a job's output is kept

Every job's whole output (stdout and stderr, in the order they arrived) is also
written to a file, `<scratch folder>/jobs/<job id>.log`, in the session's
[scratch folder](where-files-go.md#the-scratch-folder-is-always-there). The folder is
private (mode 0700, the file 0600) and the file stops at 256 MiB with a line
saying so while the job runs on. The model is told the path in the result that
starts the job ("Its output is saved to <path>; do not redirect it into a file of your
own", and that it is told when the job exits) and in every `job read` and
`wait_for_job` result ("the whole output is in <path>"). Before this the
output lived only in the registry's 1 MiB tail, so a model that ran a long
build in the background redirected it into a log in the working directory,
which is where such files ended up in a person's folder. The tail still feeds
the live views and `/tasks`; the file is for reading what the tail dropped.
A monitor's output is kept the same way. A job in a sandbox, and a session
without a scratch folder, have no file and no path is given.

# Moving a running command to the background

A command the model started in the foreground does not have to be waited on or stopped. After it has run for two seconds its row gains a dim `(ctrl+b to run in background)` (inside tmux, which keeps the first press, `(ctrl+b ctrl+b (twice) to run in background)`). Three things move it to a background job, which keeps running, shows under `/jobs` and the shells count, and is announced when it ends:

- **Ctrl+B** while it is offered. With no command to move, Ctrl+B is the cursor-left key it always was.
- **A message** sent while it runs (Enter, not Tab): the command moves so the message reaches the model at once instead of waiting for it.
- **Esc**, which interrupts the turn: the row says `Interrupted · The command continues in the background` and the command is not killed. This holds for any command running at that moment, a `sleep` included; Ctrl+C still leaves Namzu.

The model is told the command moved, why, and that it will be told when the command ends. When the session is at its job limit, runs in a sandbox or has `NAMZU_DISABLE_BACKGROUND_TASKS` set, the command is not offered and Esc stops it as before. See [The bash tool](../sdk/bash-tool.md#moving-a-running-command-to-the-background).

# A job that cannot start

A job and a foreground `bash` call start through the same function, `spawnHostShell` (`packages/sdk/src/tools/command-shell.ts`), so they cannot disagree about the shell. On Windows that is Git Bash (`bash.exe -c`, hidden, stdin from the null device, killed as a tagged tree, see [The bash tool](../sdk/bash-tool.md#git-bash-on-windows)) and, only when Git for Windows is not found, `cmd.exe /d /s /c` run under UTF-8: an outer cmd switches the console to code page 65001 and starts the real cmd, with the command carried in the environment so that letters the OEM page lacks (`ğ`, `ş` on CP850) are not flattened to `g` and `s` before the command runs; quoting, `%`, `&`, `|`, redirection and the exit code behave as in a plain `cmd /c`. `windowsHide` is set and no `detached` (that flag opens a console window there); elsewhere it is `<shell> -c`, in its own process group.

When the process cannot be created at all (no such shell, a missing working directory, which is named as such rather than as a missing `cmd.exe`), `bash` with `run_in_background` answers with an error that begins "Could not start the command:" instead of "Started background job". Should a job's start fail later, the registry records `error` on it and writes the same sentence to the job's stderr, `job read` and `wait_for_job` report the status as `failed to start: <reason>`, and no `exitCode` is invented. Output a Windows console wrote in its OEM code page (850, 857 and so on) is decoded in that page; output that is valid UTF-8 stays UTF-8.

On Windows a command's descendants that detach from the shell are not tracked after the shell exits; `taskkill /T` stops the tree while it is still linked.

When the host exits, every job still tracked is signalled with SIGKILL. A recorded pid that is not an integer above 1 (or is the host itself) is never signalled, since `kill(-1)` and `kill(0)` address every process of the user or the host's own group; such a job is treated as already gone.

# Job ids

A job's id is `b` followed by eight characters of `0-9a-z`, drawn from `crypto.randomBytes` (for example `b1k3x9q2z`). It is the model's handle: `bash` returns it, `job` and `wait_for_job` take it, and the person never sees it: the tool rows read `Wait for background job`, `Read background output` and `Stop background job` without it, and the sentences of a job result that name it (`Job <id> is killed.`) read `The job was stopped.` on the screen while the model still gets the id. It is random rather than counted, so an id from an earlier session or a resumed conversation can never name a different, newer job; the registry also never hands out an id it already holds. Ids are opaque: nothing may parse them or rely on their shape. `job` and `wait_for_job` refuse only input that cannot be an id (empty, over 128 characters, or containing whitespace or control characters) with a plain error; any other id, whatever its shape, goes to the registry, and an unknown one answers `No background job <id>.` The SDK exports `createBackgroundJobId()` for a host that supplies its own registry and `isBackgroundJobId(id)`, a helper that answers whether an id looks like one the SDK minted; the tools do not use it as a gate.

# Output the model reads

The registry keeps a job's output as the process wrote it, escape sequences included, and its output file is raw. `job` read and `wait_for_job` return that output to the model as it is, escape sequences included; the model reads what the command printed. The screen is what removes them (see below).

The `/tasks` detail view draws the output with the colour it was printed in and drops cursor and screen codes, so a coloured test run reads as it would in a terminal; any other control character in the output, and an escape in the command itself, is shown as `\u{…}` text rather than obeyed. The one-line result a `job` read or `wait_for_job` row shows in the transcript is plain text.

# Watching and managing shells in the TUI

While a shell job runs, a line below the composer footer shows `N shells` (and `N monitors` beside it while a monitor runs) and points to `/tasks`. The line stays visible after the model's reply and updates when a job starts or ends, including during a turn. It does not take the Down key from the delegated-agent panel.

`/tasks` (alias `/bashes`) opens the `Background` dialog, a session-scoped list of everything running behind the conversation, with the subtitle `N active shells · N active agents` and sections `Shells`, `Monitors`, `Local agents` and `Completed` (subagents that ended). Work that ended leaves the list on its own 30 seconds after it ended (the row you have open stays until you leave it); running work never does, and every count counts running work only. An ended job's output stays readable with the `job` tool, and the transcript keeps the row that said how it ended. A turn's closing line says `· N running in the background` when some work is still running after the reply. Each row is a status icon, the command (or agent label) and one word: `running`, `done`, `error`, `stopped`, `failed` or `killed`; the job's id is never shown. An empty dialog reads `No tasks currently running`. Move with Up/Down and press Enter on a command for `Shell details` (`Monitor details` for a monitor): `Status:` (`running`, `done (exit code: 0)`, `error (exit code: N)`, `stopped`), `Runtime:`, `Command:` and the retained `Output:`. The detail view follows new output while the job runs; Up/Down or Page Up/Page Down scroll, `g` goes to the oldest retained output, and `G` returns to the live tail. Press `x` on a running job in either view to stop it, Esc to go back to the list or close it, and `q` to close the view. While a stop is pending, the stop hint disappears until that action settles. A stop is the operator's direct action on that session's process group; it does not ask the model to call a tool.

The output view is bounded and shows when earlier bytes were dropped (`Earlier output was dropped (64 KB).`) or omitted from the screen. Terminal control characters are displayed as text, so job output cannot move the cursor or alter the view. `/tasks list` prints a plain text summary (state and command, no ids) into the transcript when that is more useful than opening the view.

An exit that arrives while no model turn is open appears in the transcript and is included in the next request as an observation. Its command and status are request context, not system instructions. Once the kernel acknowledges an exit, the CLI does not announce it again.

# Watching a command

`bash` with `run_in_background` answers "tell me when it finishes": the model is told when the job exits, so it ends its turn or keeps working and does not poll or wait. A step that waits for a person (a command printing a sign-in URL) is run this way with no `timeout` wrapper, and the model tells the person what to do. `wait_for_job` is only for a result needed inside the current step, never for a person. A leading long `sleep`, a chain of short sleeps or a short `timeout` wrapped round a sign-in or an until-loop is refused with a pointer to a background until-loop or a monitor. To be told about each line a command prints while it runs, the model uses the `monitor` tool; see [Monitors in the CLI](monitor.md). A monitor is a job of the session, so `/tasks` lists it and the job tool can read or stop it, but the footer counts it apart from shells.

# Watching the session itself

The jobs above belong to a session that runs in one terminal. To look at that session from a second terminal, while a turn runs or after it ended, use `namzu watch`: it follows the session's log and never answers an approval or a question; the one thing it can do besides is say something to the session as yourself (`namzu send`, or `m` in the watcher), which only a terminal that reads messages takes. See [Watching a session from another terminal](watching-a-session.md). A job's own output is not in the log; it is read with the `job` tool or `/tasks` in the terminal that owns the session.

# Waiting for one

**Where `wait_for_job` is loaded.** A host that a background job's end can wake (the terminal and Desktop: `HostDescriptor.wakesOnJobEnd` in `config/session-options.ts`, passed as the session option `wakesOnJobEnd`) ends the turn on a background command and is told when it exits, so blocking is the harder way to wait and `wait_for_job` is **deferred** there: it is named in the `<deferred_tools>` catalogue and its schema arrives through `search_tools` like any other deferred tool. To wait until a condition is true, the model runs an until-loop in the background and ends its turn, or gives the same loop to `monitor`, where its exit or an output line is the event. A host that ends with its turn or has no ledger to wake from (`exec`, `exec --json`, `-p`, `drain`, a scheduled run, a bare ACP client, a Pal) keeps `wait_for_job` loaded and unchanged, and its environment block still tells the model to wait inside the turn. The tool's description says it is only for a result needed inside this step in a host that cannot be woken later. One function, `eagerToolsFor({ wakesOnJobEnd })`, decides the resident set, and a per-host test reads each entry point's real request.

By default, `wait_for_job` blocks inside one tool call until a job ends, and returns its bounded output — the shell-job counterpart to the coordinator's `wait_for_task`. It costs one call and no waiting turns, instead of a `job read` (or `job list`) sent on every turn until the job happens to be done.

The wait is bounded two ways, and either one gives up **without stopping the job**:

- a total bound (`timeout_ms`, default 5 minutes, capped at 1 hour) that counts elapsed time and is never refreshed;
- an idle bound (`idle_timeout_ms`, default 2 minutes) that counts time since the job's output last grew, and resets on every new byte — a job that is still producing output is never cut off for being slow, only for going quiet.

Either timeout is a successful observation, with `data.timedOut` naming `idle` or `wall`; it does not mean the job failed. The result includes the output read so far and an absolute UTF-8 byte `next_offset`. Pass that value as `from_offset` to the next `wait_for_job`, or to `job read`, to receive only later bytes. The waiter keeps at most the last 32 KiB of output in a result and names any earlier bytes it omitted. It separately names bytes the job registry has already dropped from its retained output. A cursor after omitted bytes remains usable for later output; the notice makes the gap explicit. The defaults come from `NAMZU_JOB_WAIT_TIMEOUT_MS` / `NAMZU_JOB_WAIT_IDLE_MS`, with `NAMZU_JOB_WAIT_MAX_MS` as the ceiling either call may request.

# Waiting for output

For a server that should stay running, use one condition wait:
`wait_for_job({ id: "b1k3x9q2z", output_contains: "Server ready", output_stream: "stdout" })`.
The exact literal is limited to 4096 UTF-8 bytes. `output_stream` defaults to
`either`; stdout and stderr are searched separately, including across chunks.
`from_offset` excludes earlier bytes and cannot be ahead of the produced output.

The call reports `matched`, `exited`, `stopped`, `timeout` or `aborted` in
`data.outcome`, with the job's actual status and cursor. A marker proves only
that text was observed; check HTTP health separately if needed. Wall and idle
bounds apply, but this observation never stops the process or expresses intent
to wait until exit. The parent turn can finish while the server stays running.
Unavailable history, unsearched channel history and omitted result bytes are
reported explicitly. A missing marker cannot prove it never appeared in lost
output. The live tool row says “Wait for job output”; `/tasks` continues to own
inspection and stopping. Hosts without output observation refuse this mode
instead of silently waiting for exit.

# Permissions

Reading, listing or waiting on a session's background jobs is read-only and skips
an extra approval by default, including in plan mode. Starting a command and
stopping a job retain their normal approval requirements. Ownership and sandbox
boundaries still apply; another session's job remains inaccessible.

To request review even for output observation, set `permissions: { job: ask }`
or `permissions: { wait_for_job: ask }` in the CLI configuration. Explicit ask
rules take priority over the read-only default; deny rules continue to block.
Auto mode and an intentional prior approval still follow the selected
permission policy.

# Learning that it ended

`wait_for_job` is the model asking; the notices below tell it without being asked, for a job nothing is blocked on:

- **During a turn**, the kernel sends a `[Background job update]` notice as a user-role message right after the tool batch that follows the exit, inside a `<namzu-notice-<marker> kind="job">` frame (the marker is random per frame) that says Namzu sent it and the operator did not write it — no polling, and never inside a tool result — and emits `background_job_exited`. The session listener shows a transcript row as soon as the exit occurs: `● Background command "npm test" finished (exit code 0) · 12s` (green dot), `… failed with exit code 2` (red) or `… was stopped` (yellow).
- **At the end of a turn**, for a job the model awaited, the turn suspends rather than settling over it; the same line arrives as a `runtime-context` message (`{ type: 'runtime-context', kind: 'job-exit' }`) when the wait releases. See *Waiting at the end of a turn* below.
- **On the way out**, for an awaited job whose exit lands after that hold's grace has already run out — so the job was about to be named abandoned — but before the turn finishes settling, `deliverArrivedJobExits` still catches it: the same `runtime-context` message reaches `Turn.messages` instead of the job landing on `abandonedJobIds`.
- **Between turns, or after the turn's last delivery point**, the session hears the exit itself: the transcript row appears at once, and the interactive terminal starts a turn at once that carries the exit, so the model reports on it without the person typing (as it does for a finished [workflow](workflows.md)). A command the operator stopped does not wake the model; its exit rides with the next message as before. A host with no one to take that turn (a failed turn waiting for the operator, a prompt open) carries the exit with the next message.

The session keeps each exit until the kernel acknowledges that its notice became a message of its own or a recorded `job-exit` context, or a later completed turn carries it in its opening context. An exit after the last tool result may still occur before the turn settles; that exit wakes the next turn itself (or rides with the next message when the exit was a stop the operator asked for). An early failed or aborted send does not consume a pending exit. The transcript shows one row per exit, whether the kernel also emits its event or the session first observes the process closing. The exception below is about what the model reads, not duplicate transcript rows.

If the process cannot start, its job still finishes and announces one exit when the child closes. It has no process exit code: the spawn error is not a command's exit status. An error from a process that already started does not by itself end the job; the registry waits for that process to close.

A job whose exit a tool result has already handed the model is not announced again. `wait_for_job` returning a job's exit, and `job` read of a stopped job, withdraw the notice that would repeat the same exit and tell the session it was delivered, so an idle session does not wake the model for it either. A job that is still running, or a wait that gave up at its bound, withdraws nothing.

A notice names the job, the command, how it ended (exit code, signal or stop), when, how long it ran (`after 14s`) and, when the job saves its output to a file, where (`Its output is saved to <path>`); the job id is what the `job` tool reads. The same words are used by every host. The terminal's wake for a command that ended on its own carries this notice too, with its output when the whole of it is short; a stop you asked for keeps the one-line form. In `exec`, `exec --json` and `-p` a command still running when the model ends its turn is waited for, as the tool result says (see *Waiting in a one-shot run* below); ACP starts no turn of its own, so there an end rides with the next prompt.

**Which hosts keep an exit between turns.** The interactive terminal keeps exits in its own ledger and wakes an idle session for each one, as above. `exec`, `exec --json` and ACP have no such ledger, so they pass `jobExitsInInbox` and the session's inbox (the one that holds a monitor's events, `session.monitors`) keeps the end of every background command too, once, in the same notice. In `exec`, `exec --json` and `-p` the run waits for a command that is still running (see below), and a command that has already ended when the turn finishes is reported in one more turn; a stop the operator asked for is not. ACP starts no turn of its own, so the exit rides with the next prompt.

**Waiting in a one-shot run.** After the last turn, if any background command or monitor this run started is still running, `exec`, `exec --json` and `-p` stay open. Each exit notice or monitor event that arrives starts one more turn (at most eight reporting turns in a run, workflow reports included), and the last turn's answer is the result. The run exits when nothing is left running. A job the person stopped does not hold it, and does not start a turn by itself. The wait has one ceiling for the whole run: 10 minutes by default, set in milliseconds with `NAMZU_PRINT_BG_WAIT_CEILING_MS` (`0` waits with no ceiling; a value that is not a whole non-negative number is ignored and the default applies). It is the same number that limits one `monitor` in such a run. At the ceiling the jobs still running are stopped and one line goes to stderr (in `exec --json`, a `notice` event): `Background work still running <duration> after the last turn (<n> commands, <m> monitors); stopping it. Set NAMZU_PRINT_BG_WAIT_CEILING_MS=0 to wait with no limit.` The result says how the wait ended in `backgroundWait` (`finished`, `ceiling` or `interrupted`), present only when the run waited. A job the model already read to its end with `wait_for_job` or `job` is acknowledged by the kernel with the same job id, whichever of the two happens first, so it is neither kept nor woken for: the model has already seen it, and the screen already drew its row.

**The record.** A message the kernel or a host records for a job's end or a monitor's output carries, beside its text tag, a typed `origins` list on its `runtime-context` source: `[{ kind: 'job-exit', jobIds: ['b1'] }]` for the end of a job, `[{ kind: 'job-event', jobIds: ['b2'] }]` for a monitor's output, notices and end. One message may name both kinds. The field is additive: older records have none, and a reader that ignores it loses nothing. `isRuntimeContextMessageSource` accepts it and refuses a malformed one (an unknown kind, a non-string id, more than 64 ids).

A notice carries the job's output when the whole of it is at most 2048 bytes and the retention cap dropped none of it; it rides in an untrusted frame, since the command wrote it. A larger output is read with the `job` tool, as before.

The command the notice quotes is bounded too: a command longer than 300 characters is cut to its first and last stretch with the number of characters left out between them, so a long pipeline or heredoc is not pasted into every later session that learns the job ended. The whole line stays in the job's record, which the `job` tool lists.

An unattended session can cap how many times in a row a finished job wakes the model on its own. Set `NAMZU_MAX_CONSECUTIVE_WAKES` to a positive integer: after that many automatic wakes no further exit wakes the model, the exits stay pending and ride with the next message, and only a message a person types resets the count. Unset, or anything that is not a positive integer, never limits (the default). The SDK exports the same counter as `WakeBudget` for a host that wakes its own sessions.

# Waiting at the end of a turn

A turn that ends without calling a tool leaves the `[Background job update]` message with no tool batch to follow, so a turn that stopped while a job was still going used to settle straight over it. That is precisely the moment the model has nothing left to do but wait — and a recorded session did exactly that, by hand, with a `sleep 30` between polls.

So the kernel suspends instead. When the model stops calling tools and a job it awaited is still running, the turn waits — a real timer, no provider request, no tokens — for whichever comes first:

- **the job exits** → the notice is delivered and the model gets one more turn to use it;
- **the operator types** → the message is delivered and the model gets that turn instead; the job is untouched, because ending a wait is not ending the work;
- **the grace runs out** → the turn settles and names the job on the turn's `abandonedJobIds`, which is a statement, not a stop.

A job that ends in the moment between the last of those and the turn settling is delivered on the way out, as the same `runtime-context` message on `Turn.messages`, and is not named on `abandonedJobIds` — it finished, so claiming the turn walked away from it would be false. The kernel acknowledges that delivery to the session; an exit after the last delivery point remains pending for the next turn.

The grace is half of what the turn has left before it must start finishing — the same grace a delegated task gets, since one wait covers both — under a ceiling of its own for the job half: **two minutes**, or `NAMZU_JOB_HOLD_MAX_MS`.

Both halves of that matter, because they bind in different configurations:

- **A turn with a `timeoutMs`** takes the grace OUT of what is left rather than adding to it, so time a `wait_for_job` call already spent has shortened the hold by the same amount.
- **A turn without one** — the CLI's default, no turn deadline — has no remainder to halve, so the task grace would be its flat ceiling of an hour. For a delegated task that is sound, because an hour is also the longest the task may live. A background job has no such bound: `tail -f` outlives any ceiling. The two-minute job ceiling is what stands in for the missing deadline, so a `wait_for_job` that ran its hour out is followed by two more minutes at most, not by a second hour.

Two minutes because the hold is buying a turn in which to USE the exit, not watching the job: a job that stayed quiet through its `wait_for_job` bound is rarely two minutes from finishing, and letting the turn end is not losing the news — with no turn in flight the session announces the exit itself, which is the cheaper of the two places to hear it. Where a delegated task is outstanding as well, the turn waits the task's grace, because that is how long it was waiting anyway. The iteration limit bounds all of it — a job that never exits cannot hold a turn open past any of these.

**Awaiting is something the model says, never something the kernel infers.** Only an exit wait (`wait_for_job` without `output_contains`) marks a job awaited, and only for the rest of the turn that named it. A dev server, a watcher, a `tail -f` — anything started with `run_in_background` and never awaited for exit — holds nothing open, which is the whole point of having started it that way. There is no flag on `bash run_in_background` that changes this: the exit wait is the signal. The suspend also starts nothing and stops nothing; it only decides whether there is a turn left worth taking.

The intent lasts for the rest of the turn, so an exit wait on a process meant to keep running adds the job ceiling to every later settle point in that turn. Observe a server's marker with `output_contains` or inspect it with `job read`; use the default exit wait for work that should end.

# Lifetime

A job is its **process group**, not its shell. A command that backgrounds its real work (`python3 -m http.server 8765 &`) returns from the shell at once; the job stays `running` while any process it started is alive, ends with the shell's exit code when the last one is gone, and a stop takes the survivors with it.

Jobs belong to the **session**, not the turn: a server started in one turn is still there in the next. They are stopped when the session closes (`/exit`, `Ctrl+D`, the process ending). The `/tasks` dialog and `/tasks list` show every command started this session with its state — running for how long, exited with which code, stopped.

Here, session means the live CLI agent session. `/new` and `/resume` change the conversation inside it; they do not stop or reassign its shell jobs. The same `/tasks` list remains available until the CLI agent session closes. A separate Namzu process has its own job registry and cannot address these jobs.

# Under a sandbox

A job runs inside the boundary. The sandbox starts the process itself — the local provider does, under the same bwrap or seatbelt confinement, mounts and environment the foreground command gets — and the registry only keeps it: output, lifetime, ownership, and a stop that reaches bwrap's inner reaper. The kernel never runs a job on the host to get around a sandbox: a sandbox that cannot start a detached process has no registry in its tool context, and `run_in_background` says which case it is in rather than blaming the host.

`SandboxDetachedProcess` and the registry's `JobProcess` may also implement
`terminate(signal?): Promise<void>` for a remote boundary. The existing
`kill(signal): void` behavior remains available. When confirmed termination is
present, the registry waits for its promise and the wrapper's close before
announcing `killed` or `exited`. A failed confirmation rejects the stop call,
retains the job as `running`, and exposes optional `recoveryRequired: true` and
`stopError` on its `BackgroundJob` record. The diagnostic excludes raw transport
errors. The job retains ownership and capacity, cannot be forgotten, and can be
stopped again after recovery. Closing the host wrapper alone does not prove a
guest process tree ended.

# When the host exits

A job is stopped when the host process ends by `process.exit` or an uncaught exception: a synchronous `exit` listener sends SIGKILL to each running job's process group, starts no promise or timer, and does not wait for the processes to stop. Before it existed, a host that exited with a job running left the command and anything it forked running with no id to stop them. A host killed by a signal it does not handle runs no listener, so nothing here covers `SIGKILL` of the host itself. A remote job, which confirms its own termination, is not signalled from the listener.

# A process that left the job's group

A job is its process group, and a descendant that starts a session of its own (`setsid`, a double fork that detaches) is outside it. On Linux every command the host starts carries a `NAMZU_SHELL_TAG` value in its environment that its descendants inherit, and stopping a job (and the host-exit stop above) signals the group and then every process of the same user whose environment carries the tag. A descendant that clears its environment before forking escapes this too, and other systems, which have no `/proc` to search, signal the group only. A command can see the variable in its own environment. The same sweep runs when a foreground command is cancelled or times out, so a server a command started with `setsid` or `nohup` is stopped with it; start work that must outlive the command outside the shell tool.
