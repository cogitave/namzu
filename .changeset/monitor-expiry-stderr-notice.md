---
'@namzu/sdk': patch
---

A monitor that expires with no events delivered, after its command wrote to stderr, now says so in its expiry notice and names the `job read` call that shows the output. stderr is still never an event; before, the model got only "no events delivered" and could not tell a failed command from a quiet one. `expiryNotice` takes an optional third argument (`{ stderrJobId }`); callers that omit it get the same text as before. Nothing to change on your side.
