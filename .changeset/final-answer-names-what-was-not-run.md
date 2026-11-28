---
'@namzu/sdk': patch
---

The coding working rules now tell the model to say in its closing answer what it did not run or check, and to name a count that covers only part of the work as partial (a subset of tests is called a subset). Nothing breaks; the sentence in `CODING_AGENT_WORKING_DOCTRINE` that says to claim only the checks that were run now also says to name what was skipped and to call a partial count partial.
