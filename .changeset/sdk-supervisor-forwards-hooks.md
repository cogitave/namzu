---
'@namzu/sdk': minor
---

`SupervisorAgentConfig` accepts `pluginManager`: registered hooks now fire on a supervisor's own tool calls and turns, and every agent it spawns inherits the manager (a child's `configOverrides.pluginManager` wins), so `subagent_start` and `subagent_stop` fire for them. `SupervisorAgentConfig.maxHookRefusals` is now forwarded to the turn, so it caps a `turn_end` or `subagent_stop` hook that keeps answering `skip`. Both fields are optional and a host that sets neither sees no change; `AgentTaskContext` gains an optional `pluginManager`.
