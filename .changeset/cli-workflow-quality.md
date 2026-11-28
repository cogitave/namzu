---
"@namzu/cli": minor
---

Workflows are written and shown more honestly. The `workflow` tool now refuses a script that can only run one agent (exactly one `agent(` call and no `parallel`, `pipeline`, loop or `.map`): do that work inline or with the Agent tool. If you start a one-agent workflow on purpose, add a second independent unit. The tool description and the hypermode reminder tell the model to measure first for find-all jobs, give agents a schema and merge in code, verify each candidate, and return full records. The workflow row and the line `Workflow <name> finished · <time> · <N> agents · <tokens>` now show the total tokens of every agent, not only what they wrote, so a 6.8M run no longer reads as 30k.
