---
'@namzu/sdk': minor
'@namzu/cli': minor
---

A command file or skill given arguments it has no `$ARGUMENTS` for no longer refuses them: the text is appended as a last line, `ARGUMENTS: <text>`, after a blank line (nothing is appended when no text was typed). This turns a refusal into a feature, so a script that relied on the error to detect a template without a placeholder will now get a normal run; add `$ARGUMENTS` where the text belongs to keep it out of the end of the prompt.

New placeholders: `$0`, `$1`, ... and `$ARGUMENTS[0]`, ... take one word each, read as a shell line (`"two words"` is one word; an unclosed quote or a text over 10,000 characters is split on spaces), a numbered placeholder with no word is left as written, and `\$ARGUMENTS` or `\$1` writes the placeholder text. A prompt that already contained `\$` before `ARGUMENTS` or a digit now loses the backslash. Named arguments declared in frontmatter (`$name`) are not supported; such a placeholder stays as written. Inside a shell command a numbered word stays one quoted argument, and the appended line is plain text escaped like any value, so it cannot start or hide a command.

The `skill` tool now fills placeholders in a skill body even when the host gives no `shell` (as plain text: nothing runs there, so nothing is escaped or refused), leaves the body exactly as written when the call carries no `args`, and shows the `Arguments:` line only when no placeholder took them. A skill preloaded into an agent gets `$ARGUMENTS` as empty even without shell commands. `@namzu/sdk` exports `fillArguments`, `splitSkillArguments` and `takesSkillArguments`, `fillArguments` takes an `escape: false` option for hosts that run no command, and `substituteEscaped` accepts a `reader` option.
