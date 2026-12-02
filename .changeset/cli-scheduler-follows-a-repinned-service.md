---
'@namzu/cli': minor
---

A running scheduler now moves to a re-installed service by itself. When you install a new copy of the CLI in another folder (a versioned install, another node version manager folder) and run `namzu schedule service install` from it, the daemon that is already running sees that the service now names a different entry point or node, stops starting runs, waits for the runs it started and exits 0, and the supervisor starts the new command. Before, it kept watching the old folder, which never changes, so you had to stop and start the service yourself, possibly while a job was running.

Nothing is removed and nothing changes unless you re-install. On systemd and the Windows tasks `install` leaves the running daemon to finish its runs; on launchd it still boots the agent out, as before, and the runs survive and are adopted. Only a daemon the service started follows the pin (its own entry point must have been the pinned one when it started), so a daemon you start by hand from another copy keeps running. A service manifest for another home, one that cannot be read, a pin to a file that is missing, or a new entry point whose `--version` does not start (it is tried again each minute) also change nothing, and a re-install that fails at the supervisor leaves the pin where it was.
