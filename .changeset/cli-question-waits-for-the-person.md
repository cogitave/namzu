---
'@namzu/cli': patch
---

A question the model asks now waits for you however long you take. Before, if you answered after two minutes (several questions, or a long think), the answers appeared in the transcript as "Answered ..." but nothing happened: the model had been told the question timed out, had ended its turn, and never saw what you said. Now the turn stays open with "Waiting for you" until you answer, then continues with your answers; no "done" line or away recap appears while a question is open. Stopping the turn (Esc, Ctrl+C) takes the question off the screen, including a free-text answer you were typing, and an old question's stop can no longer close the next question. The plan approval, "plan first?" and save-skill screens no longer end after thirty minutes either.
