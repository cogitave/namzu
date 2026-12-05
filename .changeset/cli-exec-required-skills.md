---
"@namzu/cli": major
---

`namzu exec --skills <a,b>` now exits 64 before any model request when a named skill is unknown, disabled by `skills.disabled`, or unreadable; it used to skip it silently and exit 0. With `--json` the stream carries an `error` event per skill and then `done`. Scripts that listed skills that may not exist must drop those names (`namzu skills` lists what is available) or handle exit 64.
