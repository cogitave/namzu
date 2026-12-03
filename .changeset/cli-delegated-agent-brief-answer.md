---
'@namzu/cli': patch
---

Ask a delegated agent once more when its turn ended at a limit with no answer
assembled. The `Agent` tool used to hand the parent only the end of the child's
last statement, marked as possibly partial, so the work had to be delegated
again by hand. The child is now asked, in its own conversation and inside the
same delegating call, for the whole answer again in far fewer words, and the
parent reads that answer under the task id it launched. The partial tail is
reported only when that second ask also stops short, or when the child's
conversation can no longer be continued. Only a limit stop is asked over: a
refusal, a guardrail stop or a failure is returned as it is.
