---
"@namzu/cli": minor
---

New `namzu plugin init <name>` writes a starter plugin folder (a `plugin.json`, one example skill and a README) that passes `namzu plugin validate`. It refuses a folder that already exists and never writes into it. Options: `--description <text>`, `--dir <folder>`. Nothing existing changes.
