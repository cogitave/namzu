---
"@namzu/sdk": minor
"@namzu/cli": minor
---

Schedule script jobs run on native Windows. `namzu schedule add --kind script` takes `--shell bash|sh|powershell`; without it the job records `bash`, or `powershell` on Windows when Git Bash is not found. On native Windows `bash` and `sh` are Git for Windows' own (`NAMZU_BASH_SHELL`, which the `bash` tool already reads, may name the full path of a `bash.exe` or `sh.exe`; any other program there is refused), and `powershell` is `pwsh`, else Windows PowerShell, passed as one encoded argument and limited to 8,000 characters. The shell is shown on the confirmation and bound by its digest, and the check and the run use it and no other: a job recorded with a shell the machine lacks stops with a reason and never runs under another shell. The shell checker cannot read PowerShell, so a PowerShell script is matched as text against the scheduled-run floor and the `deny` rules only, and the confirmation says to read it yourself. Before this, a script job was refused on native Windows. Nothing changes for an existing `bash` or `sh` job on Linux, macOS or WSL, except that omitting `--shell` is no longer an error.

SDK: `script.shell` on the `schedule` tool's `create` and on `ScheduleJobPreview` gains `'powershell'` (code that switches over it needs a default branch), and `findScriptShell`, `installedScriptShell`, `defaultScriptShellName`, `hostDefaultScriptShellName`, `powershellArgs` and `windowsShellOverrideProblem` are exported. An older namzu holds a `powershell` job instead of running it.
