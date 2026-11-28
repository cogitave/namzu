---
"@namzu/cli": patch
---

Four display fixes in the terminal. A `<details>`/`<summary>` section in a reply is drawn as a bold summary line over its body instead of leaving `</details>` on the screen. The live tail of a running command and the `/tasks` detail view no longer show colour codes as `\u{001b}[32m` text. The closing line `Worked for 6m 42s` now names a wait on the person of ten seconds or more (`· waited 4m 0s for you`), since the time worked leaves that wait out and the clock on the wall disagreed with it. Background-job rows and results no longer print the job id, and the outcome line is built from the corrected record (a failed run that a wider passing run settled is no longer listed).
