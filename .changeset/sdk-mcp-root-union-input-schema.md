---
"@namzu/sdk": patch
---

An MCP server whose tool declares its input as a top-level `anyOf` or `oneOf` now has that choice converted to a union: each branch and its properties reach the model, and a call matching any one branch passes validation. Before, the root union was dropped, the tool was bridged as taking no arguments, and its calls came back rejected for fields the model was never shown.
