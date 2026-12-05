---
"@namzu/cli": major
---

`namzu exec` and `namzu -p` now exit 64 on an unknown single-dash option (a dash followed by a letter, such as `-z`, `-x` or `-m`) instead of sending it to the model as prompt text; a misplaced `-f`, `-q`, `-v` or `-V` gets the "global option, accepted before the command" message. A prompt that starts with a dash and a letter, for example `namzu exec "-x marks the spot"`, used to run and is now refused: put `--` before it (`namzu exec -- "-x marks the spot"`). A bare `-` and negative numbers such as `-5 degrees` still work unchanged.
