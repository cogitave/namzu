---
'@namzu/sdk': minor
---

A turn with an iteration cap or a time limit now reads one line before it is stopped. When the calls or the time left fall to the larger of a floor (5 calls, 2 minutes) and 10% of the limit, a `budget-nudge` turn-context entry says how much is left and asks the model to leave the work in a working state and write down what is unfinished; a second line follows at 2 calls or 30 seconds (3%). Each is said once, never in a run with no limit, and no limit moves. Additive: new `GuardCoordinator.budgetLeft`. A host that sends the whole history back and compares it byte for byte will see the new entry; a host with a very short cap sees the line near its end (never before half the cap is spent).
