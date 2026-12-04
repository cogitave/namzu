---
'@namzu/sdk': patch
---

On macOS with the sandbox on, `/usr/bin/python3`, `git`, `clang` and the other Apple command line tool shims now start. They load `libxcrun` from the active developer directory, which the profile did not let them read, so the command failed with `unable to load libxcrun`. The profile now allows read-only access to `/Library/Developer/CommandLineTools`, `/Applications/Xcode.app/Contents/Developer` and xcrun's lookup cache file; nothing is writable there and the network stays denied. Nothing a caller does has to change.
