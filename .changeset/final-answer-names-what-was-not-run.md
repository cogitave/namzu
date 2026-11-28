---
'@namzu/sdk': patch
---

The coding working rules now tell the model to say in its closing answer what it did not run or check, and to name a count that covers only part of the work as partial (a subset of tests is called a subset). Nothing breaks; the wording of `CODING_AGENT_WORKING_DOCTRINE` gains one line, which also keeps the existing rule to claim only the checks that were run.
