---
'@namzu/sdk': minor
---

A `pre_tool_use` hook that rewrites a tool call's input (`updatedInput`) no longer slips the rewrite past the other hooks. When any hook rewrites, every `pre_tool_use` hook for that call now runs a second time on the rewritten input, and a refusal or a question from that round stands. An `allow` a hook gave to the original input does not carry over to the rewrite unless a hook repeats it for the rewritten input. The validation, protected-path, outside-root, authorization-rule and review checks already ran on the rewritten call and still do. What you may notice: a hook that rewrites runs twice for that call, so one with side effects must be safe to run twice, and a hook that rewrites every input to a different value has its second rewrite ignored (and its `allow` not counted). Hooks that rewrite nothing run once, as before.
