---
"@namzu/sdk": major
---

`parseScheduleSpec` now refuses an `at` instant with an explicit offset when its date or clock is not real. `at 2027-02-29T09:00:00Z` used to become 1 March and `at 2027-04-30T24:00Z` used to become the next midnight; both now throw `ScheduleValidationError`, as the local spelling already did. If you relied on the roll-over, write the intended date and `00:00` explicitly.
