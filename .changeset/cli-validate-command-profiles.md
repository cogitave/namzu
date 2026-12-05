---
"@namzu/cli": patch
---

Reject unknown `--profile` names before commands run. Apply the selected profile to MCP, hook, skill, and config inspection. Commands that work on saved MCP entries and `plugin list` explain when to omit the flag, and config writes direct you to edit the profile in its declaring file.
