---
'@namzu/cli': patch
---

On WSL, starting `namzu` no longer freezes while it asks Windows where your Windows home is. The question is now asked in the background by the full path of `cmd.exe` (never through `PATH`), once for provider discovery, the shared Namzu Desktop sign-in and the network roster together, and the answer is kept in `<Namzu home>/cache/windows-home.json` so the next start already has it. A slow or broken Windows interop used to hold the screen for a full second on every start; it now costs a start at most 300 ms the first time and nothing after that for a minute, and a Windows profile that moved is picked up on the following start. Nothing changes on Linux or macOS, and nothing for you to do.
