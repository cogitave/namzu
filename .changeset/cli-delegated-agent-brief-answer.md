---
'@namzu/cli': patch
---

Ask a delegated agent once more when its turn was cut off at the output limit.
The `Agent` tool used to hand the parent only the end of the child's last
statement, marked as possibly partial, so the work had to be delegated again by
hand. The child is now asked, in its own conversation and inside the same
delegating call, for the whole answer again in far fewer words, and the parent
reads that answer under the task id it launched. The partial tail is reported
only when that second ask also stops short, or when the child's conversation can
no longer be continued; a continuation that never started leaves the first
run's stop reason and words in place. Only the output-token cut-off is asked
over: a step, token, cost or time limit bounds the work rather than this
answer's length, and a refusal, a guardrail stop or a failure is returned as it
is.

A delegated turn now carries the same output-continuation cap as the turn that
launched it. Without that cap the child is nudged for more until its step limit,
so its turn never settles at `output_limit` and the second ask above is never
reached; with it, a reply the child cannot finish ends there and is asked again
in brief.
