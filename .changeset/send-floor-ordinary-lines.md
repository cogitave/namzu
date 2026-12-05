---
'@namzu/cli': patch
---

The command-line gate again lets ordinary shell lines through: a program named through `~` or a variable (`~/.local/bin/uv sync`, `$PYTHON -m pytest`), `source ~/.cargo/env`, `bash ~/x.sh`, `eval "$(ssh-agent -s)"`, and an interpreter run after the line wrote a file it is not handed (`echo x > f && node build.js`, `python3 -c '...'`). Lines that name the CLI's `send`, `mcp approve` or `acp --desktop`, or hand a written script to an interpreter, are still refused. Nothing to change on your side; a line you had worked around can be written as it was.
