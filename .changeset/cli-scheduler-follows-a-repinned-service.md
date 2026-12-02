---
'@namzu/cli': minor
---

A running scheduler now moves to a re-installed service by itself. When you install a new copy of the CLI in another folder (a versioned install, another node version manager folder) and run `namzu schedule service install` from it, the daemon that is already running sees that the service now names a different entry point or node, stops starting runs, waits for the runs it started and exits 0, and the supervisor starts the new command. Before, it kept watching the old folder, which never changes, so you had to stop and start the service yourself, possibly while a job was running.

Nothing is removed and nothing changes unless you re-install. On systemd and the Windows tasks `install` leaves the running daemon to finish its runs; on launchd it still boots the agent out, as before, and the runs survive and are adopted. A daemon started by hand, a service manifest for another home, one that cannot be read, or a pin to a file that is missing changes nothing.
