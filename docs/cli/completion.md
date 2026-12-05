---
type: Guide
title: Shell completion
description: Enable tab completion for Namzu commands, actions, and flags.
resource: packages/cli/src/commands/completion.ts
tags: [cli, shell, completion]
---

# Shell completion

Run `namzu completion <shell>` to print a completion script. If you omit the
shell, Namzu uses the shell named by `SHELL` when it recognizes it and uses
Bash otherwise. Use `namzu completion --help` to see the install commands.

## Bash

Add this line to your Bash startup file, or run it to enable completion in
the current session.

```bash
eval "$(namzu completion bash)"
```

This also works with Bash 3.2. For faster startup, generate the script once
and source it from your Bash startup file. Refresh the saved script after
updating Namzu.

```bash
namzu completion bash > ~/.namzu-completion.bash
```

```bash
source ~/.namzu-completion.bash
```

## Zsh

Add this line to `~/.zshrc`. If your configuration already runs `compinit`,
add just the `source` command after that call.

```zsh
autoload -Uz compinit && compinit && source <(namzu completion zsh)
```

Zsh completes file and directory names in positional arguments and option
values, such as `namzu exec --cwd <path>` and `namzu exec --output-schema <file>`.
Type `-` to see flags when entering a new argument.

## Fish

Save the script where Fish loads completions. Run this again when you update
Namzu to refresh the saved list.

```fish
mkdir -p ~/.config/fish/completions
namzu completion fish > ~/.config/fish/completions/namzu.fish
```

## PowerShell

Run this line in your current session or add it to `$PROFILE`.

```powershell
namzu completion powershell | Out-String | Invoke-Expression
```

Press Tab after `namzu ` for commands, after `namzu schedule service ` for
actions in that group, or after `namzu mcp add --` for flags. The script gets
its candidates from the same command definitions as `namzu --help`.
