---
"@namzu/cli": patch
---

`namzu --version` and `namzu --help` start faster. The text-width tables and the grapheme splitter are now built the first time a string needs them, and plain text is measured without them. The output of `--version`, `--help` and every command's help is unchanged, byte for byte, including the alignment of Turkish letters, emoji and wide characters. Nothing to do on upgrade.
