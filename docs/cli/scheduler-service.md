---
type: Reference
title: The scheduler service
description: How `namzu schedule service install` runs the scheduler under systemd, launchd, Windows Task Scheduler and WSL — the files it writes, the single owner and its standby, upgrades, status and exit codes, notifications, uninstalling, and manual checks per platform.
resource: packages/cli/src/schedule/service/
tags: [cli, schedule, service, systemd, launchd, windows, wsl]
status: stable
generated: { by: process:claude-code, at: 2026-09-23T00:00:00Z }
---

# The scheduler service

[Namzu Desktop](desktop-scheduled.md) runs scheduled tasks while it is open, including in the
tray. Install the optional service to run tasks while Desktop is closed or on a machine using
only the CLI. One scheduler owns each `NAMZU_HOME` at a time. Desktop waits when the service
answers, and both use the same lease, run records and catch-up rules. Stopping the service
leaves Desktop scheduling available. Quit Desktop before moving or purging schedule data it uses.

`namzu schedule service install` has your platform's service manager keep the scheduler running.
The service always starts

```text
"<absolute node>" "<absolute namzu CLI>" schedule service daemon --home "<NAMZU_HOME>"
```

with both paths resolved at install: no shell, no PATH lookup, no profile.
`install` is safe to run again (after moving node, or to repair it).
When registered from the command line bundled with Desktop on Windows, the task uses the
app's executable in Node mode with the bundled CLI entry. The task can start after sign-in
with Desktop closed.

The service commands live under `schedule service`; the job commands
(`add`, `list`, `run`, `pause` and the rest) stay directly under `schedule`.
The old top-level spellings (`schedule install`, `status`, `start`, `stop`,
`logs`, `uninstall`) no longer run: typed, each prints one line naming the new
spelling and exits 64. One old spelling is kept silently: a service installed
before this change starts `schedule daemon`, and that form still runs the
scheduler, so an installed service does not break. Reinstalling
(`namzu schedule service install`) rewrites the unit, task or property list to
`schedule service daemon`.

```sh
namzu schedule service install [<name>] [--platform auto|systemd-user|launchd|windows-task|wsl-windows-task] \
                       [--home <dir>] [--at-boot] [--dry-run]
namzu schedule service move <name> [--dry-run] [--wait 10m]
namzu schedule service status [<name>] [--json]
namzu schedule service stop [<name>] | start [<name>]
namzu schedule service logs [<name>] [--follow] [--job <name>] [--since 1h]
namzu schedule service uninstall [<name>] [--keep-data | --purge-data] [--wait 10m | --interrupt-runs]
namzu schedule service list [--json]
```

`--dry-run` prints the unit, property list or task XML it would write, and
the home it would use; it creates nothing. With a `<name>` the service is that
name and its home is `~/.namzu/services/<name>` (created if missing): the
home is the default Namzu home's, whatever `NAMZU_HOME` says, so every service
you create sits in one place you can find, back up and manage. `--home <dir>`
is still an explicit choice of the person. Without a name, `install` is the
scheduler of the current home, as before, named `namzu-scheduler` for
`~/.namzu`, else `namzu-scheduler-<8 hex of the home's hash>`.

`--name <n>` no longer exists: typed, it prints one line naming
`namzu schedule service install <n>` and exits 64. A name may not end in
`-schedule-workspaces`, which a home's no-project jobs use for their scratch
folders (`services/<name>-schedule-workspaces/<job id>`, beside the home, never
inside it).

When no name is given the service gets the default name above, and that default is what the
index below records. The name you give is the name you type: `service list`, `status`,
`start`, `stop`, `logs` and `uninstall` all use it on every platform, WSL included.

`install` refuses a CLI running from the npx cache (it is not kept) and a node
that is not an absolute path.

## Per platform

| Platform (`auto` picks) | Supervisor | Starts | Keeps it alive |
|---|---|---|---|
| Linux with a systemd user manager | `~/.config/systemd/user/<name>.service` | at login; at boot with `--at-boot` (linger) | `Restart=always` |
| macOS | `~/Library/LaunchAgents/com.namzu.scheduler[…].plist` | at login | `KeepAlive=true` |
| Windows | Task Scheduler `\namzu\<name>` | at logon | a trigger repeating every 5 minutes |
| WSL | Task Scheduler `\namzu\<name>-wsl-<distro>` (the task carries the distro so two distros never collide; the service is still `<name>`), through `wsl.exe` | at Windows logon | a trigger repeating every 5 minutes |

### `script`/`script+agent` jobs, per backend

A [`script`/`script+agent` job](scheduled-tasks.md#kinds)'s body is bash or
`sh` only — there is no PowerShell dialect the floor and the job's rules can
read a whole script body in. What actually runs it follows the backend:

- **`systemd-user`** (Linux) and **`launchd`** (macOS): the daemon and every
  `__fire` child are ordinary Linux/macOS processes, so a script runs
  through whichever of `bash`/`/bin/sh` the host resolves for the `bash`
  tool, unchanged.
- **WSL** (`wsl-windows-task`): Task Scheduler only keeps the distro running
  through `wsl.exe`; the daemon, and therefore every `__fire` child it
  spawns — including a job's script — is a **Linux process inside the
  distro**. A script runs on the Linux side exactly as under `systemd-user`.
  There is no automatic bridging to the Windows side for a job's own
  script. To reach Windows from a bash script, shell out to
  `powershell.exe` **by absolute path** with `-Command '<literal text>'`
  (never `-EncodedCommand`, refused outright — see [What a run may
  do](scheduled-tasks.md#what-a-run-may-do)); the floor can still read the
  literal text as one of the outer command's words.
- **Native `windows-task`** (Windows, not WSL): `add`/the `schedule` tool
  **refuses to create** a `script`/`script+agent` job outright. The
  interactive `bash` tool's loose `sh`-dialect approximation of `cmd.exe`
  is an acceptable bar for a human watching a live turn, but not for a
  script a human confirms once and never reviews again. Revisit once a
  `cmd`/PowerShell dialect exists in the shared lexer.

### Linux: systemd

```ini
[Unit]
Description=namzu scheduler (NAMZU_HOME=/home/you/.namzu)
StartLimitIntervalSec=0

[Service]
Type=simple
ExecStart="/usr/bin/node" "/usr/lib/node_modules/@namzu/cli/dist/bin.js" "schedule" "daemon" "--home" "/home/you/.namzu"
Environment="NAMZU_HOME=/home/you/.namzu"
Restart=always
RestartSec=10
SuccessExitStatus=80
RestartPreventExitStatus=80
KillMode=process
TimeoutStopSec=20

[Install]
WantedBy=default.target
```

Values are quoted by systemd's rules (`%` and `$` doubled). `KillMode=process`
leaves runs in progress alone when the daemon stops or restarts: they finish,
record their result, and the next daemon adopts them. `--at-boot` runs
`loginctl enable-linger`; `uninstall` turns linger off only if install turned
it on.

### macOS: launchd

A LaunchAgent with `RunAtLoad`, `KeepAlive=true`, `ThrottleInterval=10`,
`ProcessType=Background`, `AbandonProcessGroup=true` (the same intent as
`KillMode=process`) and `LimitLoadToSessionType=Aqua` (the graphical session,
where notifications can be shown). The daemon's own output goes to
`NAMZU_HOME/schedule/daemon/launchd.{out,err}.log`. Installed with `launchctl
bootstrap gui/<uid>`, falling back to `user/<uid>`.

A LaunchAgent reading `~/Documents`, `~/Desktop` or `~/Downloads` meets macOS's
privacy protection: a prompt nobody sees, or a refusal. `add` warns for such a
folder, and a run that cannot list its folder stops with `blocked-config`
naming the cause. Grant the scheduler's node Files and Folders access, or keep
scheduled projects elsewhere.

### Windows and WSL: Task Scheduler

The task has two triggers: at your logon, and a time trigger repeating every
five minutes forever, with `MultipleInstancesPolicy=IgnoreNew` (a repetition
while the daemon runs does nothing) and no time limit. Task Scheduler's
restart-on-failure reacts to a task that fails to launch, not to a non-zero
exit, so the repetition is what brings the daemon back after a crash or `wsl
--shutdown` — within five minutes. The task names your account (`DOMAIN\user`,
from `whoami.exe`) on its principal and its logon trigger, which is what lets it
register without administrator rights. It runs only while you are logged on:
WSL does not start from a task that runs without a logon session. The task XML
is written UTF-16LE with a byte-order mark and deleted after registration.

The action runs `conhost.exe --headless`, so no console window appears.

Under **WSL** the daemon runs inside the distro:

```text
C:\Windows\System32\conhost.exe --headless C:\Windows\System32\wsl.exe -d <distro> -u <user>
  --cd / --exec /usr/bin/env NAMZU_HOME=<home> <node> <cli> schedule service daemon --home <home>
```

The `wsl.exe` process the task holds both starts the distro after a reboot and
keeps WSL from shutting it down while idle, which a systemd unit inside the
distro cannot do — hence Task Scheduler even when the distro runs systemd.
`--platform systemd-user` stays available inside WSL; it has no Windows
notifications (below).

`wsl.exe` re-reads its command line on the Linux side, so a node, CLI or home
path with anything but letters, digits and `. _ / @ + -` is refused rather than
escaped. `install` checks that interop answers (a Windows program starts and
exits 0) and refuses with the reason if it does not (`[interop] enabled=false`
in `/etc/wsl.conf`). The Windows programs are found at their fixed locations
under the drive mount root (`[automount] root` in `/etc/wsl.conf`, `/mnt/` by
default), never through PATH, and recorded in the manifest. They are started in
`C:` under that root, as is the PowerShell that shows a Windows notification. Runs get a PATH without the
Windows drive entries, the one-letter directories under the mount root
(`/mnt/c`, `/mnt/d`, … by default). A failed lookup through them costs seconds.

A job with a [browser grant](scheduled-tasks.md#browser-access) drives the
Windows Chrome or Edge from inside WSL, as the TUI does, through
`powershell.exe` at its fixed path. A service has no `WSL_INTEROP`, under
Task Scheduler's `wsl.exe` or a systemd user unit alike; the run finds an
interop socket under `/run/WSL` and hands it to `powershell.exe` only, as the
[notifications](#notifications) do. The browser starts without a window
(`--headless=new`) unless the job has `--browser-headed`, and the profile's
user data stays on the Windows side under `%LOCALAPPDATA%\namzu\browser\profiles\<name>`.
A run whose interop, `powershell.exe` or browser is missing is `blocked-config`
before the model is called; it never falls back to a Chromium inside WSL,
which would start signed out.

## One owner, and its standby

Ownership of a home is a fenced lease in `schedule/daemon/`: `lease.<fence>.json`
files published with `link`, the highest fence owning, renewed every 30 seconds
and expiring after 90. A second daemon — a supervisor starting one while
another runs, or you running `namzu schedule service daemon` by hand — **does not
exit**: it logs `scheduler on standby` and takes over when the owner's lease
expires. The owner checks its fence is still the highest before starting any
run, and one that finds itself fenced out stops dispatching at once. Independently
of the lease, every scheduled time is claimed with a file only one process can
create, so a run never starts twice. `schedule service daemon --once-or-exit` exits 75
instead of waiting.

`namzu schedule service stop` and `uninstall` also leave `schedule/daemon/stop.json`,
which service daemons for that home check at least every 30 seconds and exit on.
It reaches what the service manager cannot: a daemon on standby (it has no
endpoint), and, under WSL, a daemon whose Windows task was ended — ending
`wsl.exe` does not end the Linux process. `start` and `install` remove it; a
`schedule service daemon` started by hand while it is there says so and exits.

A daemon that exits because of it exits **80**, which the systemd unit names in
`RestartPreventExitStatus=`: a stopped scheduler started again (by hand, or by
anything else) exits once instead of being restarted every ten seconds.
`schedule service stop` also keeps the service from starting at the next login: it
**disables** the systemd unit (`systemctl --user disable --now`), the launchd
agent (`launchctl disable`, then `bootout`) and the Windows task, and `start`
enables them again.

## Upgrades

The daemon checks the installed CLI on every tick. After `npm i -g @namzu/cli`
or `namzu update` it stops starting runs, waits for the runs it started, and
exits 0; the supervisor starts the new code. While it waits it does not evaluate
schedules either, so an occurrence that comes due during the wait is left to the
daemon that takes over: it runs late, or is recorded as missed under the job's
catch-up policy, and a one-shot still runs. A `schedule run` during the
wait, or one accepted earlier that was still waiting for a free slot or its
folder when the wait began, is queued on disk and started by the daemon that
takes over. The wait
lasts as long as the longest run in progress.

### Installing from a new copy of the CLI

A versioned install, or a different node version manager folder, puts the CLI
in a new place. Run `namzu schedule service install` from the new copy and the
daemon that is already running moves over by itself: besides the installed CLI,
each tick compares the entry point and node recorded in `schedule/service.json`
(`binPath`, `nodePath`) with the ones the daemon runs. When they differ it
drains exactly as above and exits 0, and the supervisor starts the new pinned
command. After that restart the two are equal, so it does not drain again.

Only a daemon the service started follows the manifest: when the daemon starts,
the manifest's pin must be its own entry point and node. A daemon you start by
hand from another copy, or one the supervisor starts from an older pin after a
failed re-install, never drains for the manifest, so it cannot stop with no
supervisor to restart it, or restart in a loop against one.

The daemon also keeps running when there is no manifest, when the manifest is
for another home, when it cannot be read or parsed (logged once, with the
reason, until it reads again), and when the entry point or node it names does
not exist. Before it drains it runs `<node> <bin> --version` (10 seconds at
most); if the new command does not start, it keeps running, says so once, and
tries again a minute later, so a half-installed copy does not replace a healthy
scheduler with a crash loop. A re-install that fails at the supervisor leaves
the manifest's pin on the command the supervisor still starts.

What `install` does to the running daemon depends on the supervisor:

- **systemd**: rewrites the unit and runs `daemon-reload` and `enable --now`;
  a unit that is already active is not restarted, so the daemon finishes its
  runs, exits 0 and `Restart=always` starts the new `ExecStart`.
- **Windows task and the WSL Windows task**: `schtasks /Create /F` replaces the
  task definition and `/Run` is a no-op while an instance runs
  (`MultipleInstancesPolicy` is `IgnoreNew`). The daemon exits 0 after its
  runs and the five-minute repetition starts the new command.
- **launchd**: a loaded agent keeps the command it was loaded with, so `install`
  boots it out and loads the new plist. That stops the daemon at once, but its
  runs are separate processes that survive (`AbandonProcessGroup`) and the new
  daemon adopts them; nothing drains.

The manifest is written last, after the supervisor's own definition, and moves
its pin only when the supervisor accepted the new definition, so a daemon never
exits before the supervisor knows what to start.

## Named services

Every `schedule` command acts on the scheduler of the current `NAMZU_HOME`. To stop,
start or inspect another one by name, without setting `NAMZU_HOME`, `install` records each
service in a per-user index, `schedule/services.json` in the default Namzu home
(`~/.namzu`, whatever `NAMZU_HOME` is), written atomically and stamped `v: 1`:

```json
{ "v": 1, "kind": "schedule-service-index",
  "services": [{ "name": "autodev", "home": "/data/autodev", "platform": "systemd-user", "installedAt": "2026-11-22T10:00:00.000Z" }] }
```

- `install <n>` refuses a name the index maps to a different home (both homes are
  named; uninstall the other one or pick another name; when the other one is outside
  `services/`, the line also names `service move <n>`). Installing the same name for
  the same home again updates the entry.
  Installing a different name for a home that already has one replaces that home's entry:
  one home has one service, so a name always resolves to the service that has it.
- `uninstall` removes the entry, also when the supervisor's service was already gone.
- `status`, `start`, `stop`, `logs` and `uninstall` take an optional service name
  (`namzu schedule service stop autodev`). The command then acts exactly as if run with
  `NAMZU_HOME` set to that service's home (same manifest, same supervisor calls, same
  output) and says once which home it resolved to. A name given while `NAMZU_HOME` points
  elsewhere wins, and one line says so. Without a name nothing changes. An unknown name
  fails with the known names and the hint `namzu schedule service list`.
  A WSL service installed by an older version was registered as `<name>-wsl-<distro>`;
  `<name>` finds it too, `service list` shows it as `<name>`, and the next `install` for
  that home rewrites the entry. Reading never rewrites the index.
  The name goes right after the verb; a word left over anywhere else (`stop --json beta`,
  `stop beta extra`) is refused with a usage error instead of being ignored.
- A damaged index, or one written by a newer namzu, is never rewritten: `install` still
  installs and says the service was not listed by name, `list` and a named command report
  one line (`the service index <path> cannot be read: <reason>; fix or move it`), and
  `uninstall` finishes the removal before it tries the index and then says it was not
  updated. Entries that are not well formed (no name, home or platform) are skipped.
- `list [--json]` shows every indexed service with its name, home, platform and state:
  `running`, `not running`, `not installed`, or `missing` when its home folder is gone.
- The job commands (`list`, `show`, `history`, `pause`, `resume`, `run`, `remove`, `edit`,
  `confirm`, `prune`, `add`) take `--service <name>` the same way:
  `namzu schedule pause nightly --service autodev`.
  Without `--service`, a job is found by name in the current home and every service's
  home (see [Scheduled tasks](scheduled-tasks.md)); `namzu schedule list` and the TUI's
  `/schedule` show each service's jobs under its name, and `/schedule confirm` (a person's
  confirmation, as for the current home) acts on the service's home.

## Moving a service into the Namzu folder

A service installed before this change keeps its home wherever it was created.
`namzu schedule service move <name>` brings it to `~/.namzu/services/<name>`:

1. It refuses, changing nothing, when the destination exists, when the home is
   the Namzu home itself or contains it, when the service is not installed in that
   home, when a run is in progress (`--wait 10m` waits for runs the way `uninstall`
   does; a run cannot be interrupted here, its files would move under it), when
   the old home and the Namzu folder are on different file systems (it never
   copies and then deletes; the line says how to move the folder by hand and
   run `install <name>`), and for a WSL service registered under an older
   `<name>-wsl-<distro>` name (uninstall it and install it by name).
2. It stops the daemon through the supervisor, renames the home (and the
   `<home>-schedule-workspaces` folder beside it, when there is one) to the new
   place, rewrites the index and the service manifest, and reinstalls the unit,
   task or property list for the new home. A service that was running is started
   again; one that was stopped stays stopped. `--at-boot` (linger) and the first
   install time are kept.
3. `daemon.env` and every other file that may hold a secret move with the folder and are
   never opened or printed.
4. `--dry-run` prints the plan and changes nothing.
5. The move is undone if it cannot finish its first half: when the index or the
   manifest cannot be written, the folders are renamed back and the old unit keeps
   serving them (exit 1). If only the unit reinstall fails afterwards, the home and
   the index already agree on the new place and the line says to run
   `install <name>`. A run is re-checked right before the rename; a manual
   `schedule run now` started in that last instant is not covered, so do not start
   runs while a move is in progress.

What inside the home stores the home's path, and what the move does with it:

| Where | What the move does |
|---|---|
| `schedule/service.json` (`namzuHome`) and the unit, task or property list | rewritten by the reinstall |
| the services index | entry points at the new home |
| a no-project job (`workspace: none`): `folder` and `trust` paths | rewritten to the moved scratch folder |
| a job with a project folder | stores the project folder, not the home: nothing to rewrite |
| history, run logs, conversations | may quote the old path as a record; left as written |
| any other `.json` file that still contains the old path | listed by name in the move's summary, never rewritten |

**Confirmations.** A job's confirmation digest covers its folder, trust and the
other security fields, never the home's path. A job with a project folder
stays confirmed. A no-project job's folder is inside the home's scratch folder, which has a
new path, so its confirmation no longer holds: the move lists those jobs and says
to run `namzu schedule confirm <job> --service <name>`. The move never confirms a job for a person.

## Status

`namzu schedule service status` shows the service, what the supervisor says, whether the
daemon answers (pid, version, standby, draining), the notification backend, the
number of jobs and runs in progress, each run waiting for approval with the
command that answers it (`awaitingApproval: [{ job, sessionId, resumeCommand,
waitingFor, handoff? }]` in `--json`; a run a page parked for you reads
`<job> needs you: <reason>; when that is done: <command>`, with
`handoff: { reason }`), the log file, and warnings: a node or CLI
path that no longer exists, or a CLI version that differs from the installed
one.

For Task Scheduler the supervisor line gives the task's last result in words,
with the number `schtasks` printed kept in parentheses (and in hexadecimal,
which is how Windows documents it): `Task Scheduler: Running, enabled, last
result: running (267009, 0x41301)`. While the daemon runs, the five-minute
re-check is refused by `IgnoreNew`, and the last result reads `an instance was
already running, so a new one was not started; expected, since the task checks
every five minutes (-2147020576, 0x800710E0)` — not a failure. Also in words:
`succeeded` (0), `ready to run` (0x41300), `disabled` (0x41302), `not run yet`
(0x41303), `ended by a person or a stop` (0x41306), `the program was not
found` (0x80070002), `ended when its console closed` (0xC000013A), and the
scheduler's own exits, `another one owns this NAMZU_HOME` (75) and `namzu
schedule service stop asked it to` (80). Any other result is its number with the
hexadecimal beside it. It used to print the bare decimal (`last result
267009`), which says nothing.

| Exit | Meaning |
|---|---|
| 0 | the daemon answers, or wrote its heartbeat in the last 90 seconds |
| 69 | installed, but the daemon is not running |
| 2 | not installed and not running |

The daemon's log is `schedule/daemon/log/daemon-YYYY-MM-DD.jsonl`, fourteen days
kept, with job names and ids only — never a prompt or a model's words. `namzu
schedule service logs [--follow] [--job <name>]` reads it; `--run <id> --job <name>`
prints one run's own output.

The daemon answers `status`, `reload`, `run-now`, `stop` and
`drain-and-restart` on a loopback port whose address and token are in
`schedule/daemon/endpoint.json` (0600). Nothing on it carries a prompt or runs
a tool.

## Notifications

| Backend | When | How |
|---|---|---|
| `wsl-toast` | WSL with interop | a Windows toast through `powershell.exe`, via interop |
| `windows-toast` | Windows | the same toast |
| `macos` | macOS | `osascript` |
| `freedesktop` | Linux with a session bus | `notify-send`, else `gdbus` |
| `none` | none of these | `status` says why |

Title and body are data: they reach the other program as argv items or
environment variables, never as script text. The PowerShell script is a
constant sent with `-EncodedCommand` and nothing after it; under WSL the
variables are named in `WSLENV`, or Windows would receive them empty. A systemd
user service inside WSL gets no `WSL_*` variables, so it is told it runs in WSL
by the kernel, never the Linux session bus, which nothing in WSL displays. It
has no `WSL_INTEROP` either, so the daemon finds an interop socket itself —
`/run/WSL/1_interop`, which WSL links for systemd to the distro's init, else
the newest `/run/WSL/<pid>_interop` — and hands it to `powershell.exe` alone;
the daemon's environment, and a run's, stay as they were. `status` names the
socket beside the backend. With interop disabled or no socket there, the
backend is `none` with that reason. `status` shows the backend the daemon
reported in its heartbeat, not the one the shell running `status` would pick.

## Uninstall

`uninstall` stops the daemon, waits up to `--wait` (default ten minutes) for
runs in progress (`--interrupt-runs` does not wait; they finish on their own),
removes exactly what `schedule/service.json` lists, checks each piece is gone,
and removes the manifest last. On Windows and WSL that includes the `\namzu`
Task Scheduler folder `install` created, once no task is left in it
(`schtasks /Delete` removes the task, never its folder, and `schtasks /Query`
does not show an empty one). It exits non-zero and names anything it could not
remove. Jobs and history are kept unless `--purge-data`.

## Manual checks

Tested here on WSL2 (Arch Linux, systemd PID 1): both the Task Scheduler and the
systemd paths. On a Mac and on native Windows, run these once:

1. `namzu schedule service install`, then `namzu schedule service status` exits 0 within 30
   seconds.
2. `namzu schedule add probe --prompt "Say hello." --when "in 2m" --permissions
   read-only`, confirm, wait: `namzu schedule history probe` shows `completed`,
   a notification appeared, `cd <folder> && namzu resume <session>` opens the
   run.
3. Log out and in (macOS) or reboot (Windows): `status` is healthy again
   without anything typed.
4. macOS: a job whose folder is under `~/Documents` either runs or stops with a
   `blocked-config` naming privacy protection — never silently empty.
5. `namzu schedule service uninstall --purge-data`: `launchctl print gui/$(id -u)/com.namzu.scheduler`
   or `schtasks /Query /TN \namzu\namzu-scheduler` finds nothing.
