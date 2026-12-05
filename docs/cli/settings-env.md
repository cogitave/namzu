---
type: Concept
title: Settings env block
description: The env setting that exports variables to every command, hook and tool server a session starts, how its layers combine, and which names a project file may not set.
resource: packages/cli/src/config/settings-env.ts
tags: [cli, config, settings, security]
generated:
  by: namzu/settings-env
  at: 2026-11-29
---

# Settings env block

`env` is a mapping of variable names to text in a settings file:

```yaml
env:
  NODE_ENV: development
  FEATURE_FLAG: 1
```

When the settings are read, each entry is exported to the process environment, so a command the
model runs, a hook, and a tool server started over stdio all inherit it. A number or `true`/`false`
is exported as its text. A name that is not a plain variable name (letters, digits, underscores, not
starting with a digit) or a value with a NUL character is refused when the file loads. A
credential-shaped name (`*_TOKEN`, `*_KEY`) in your own or the managed file reaches the commands the
model runs too: you wrote it on purpose, so the shell tool's removal of inherited credentials leaves
it in. A credential-shaped variable that was merely in the environment you started Namzu from is
still removed from those commands.

## Layers

Name by name, the later layer wins: your own file, the project file, the project's local file, a
selected profile, the `--settings` layer, then the managed file. An entry that disappears from the
files (the settings are read again for a new conversation) is put back to what the variable held
before. `env` is never read from the environment itself, and only the file sets it.

## What a project file may not set

Your own file, a `--settings` layer you passed and the managed file may set any name. The project
file, its local file and a profile declared in either are written by whoever made the repository, so
they may not set a name that changes what runs or where a credential goes:

- command resolution and start-up: `PATH`, `SHELL`, `ENV`, `BASH_ENV`, `HOME`, `LD_*`, `DYLD_*`, `XDG_*`,
  `BASH_FUNC_*`, editor and pager names;
- code loaded by a runtime: `NODE_OPTIONS` and every `NODE_*` except `NODE_ENV`, `PYTHON*` path and
  start-up names, `RUBYOPT`, `PERL5OPT`, `JAVA_TOOL_OPTIONS` and similar;
- Git and SSH: `GIT_*`, `SSH_*`, `GPG_*`;
- traffic and trust roots: `*_PROXY`, `SSL_CERT_*`, `CURL_CA_BUNDLE`, `NPM_CONFIG_*`, `PIP_*`;
- credentials and their addresses: names ending `_KEY`, `_API_KEY`, `_TOKEN`, `_SECRET`, `_PASSWORD`,
  `_BASE_URL`, `_API_URL`, `_ENDPOINT`, and the `AWS_*`, `AZURE_*`, `GOOGLE_*`, `OPENAI_*`,
  `ANTHROPIC_*` and other provider families;
- provider addresses and credential homes with no key-like ending: `OLLAMA_*`, `LMSTUDIO_*`, `CLAUDE_*`,
  `CODEX_*`, `OPENCODE_*`, `OTEL_*`, `KUBE*`, `OPENSSL_*`, `ELECTRON_*`, `VSCODE_*`, `ZDOTDIR`, `DISPLAY`,
  compiler and linker names and flags (`CC`, `LDFLAGS`, `RUSTFLAGS`), and names ending `_ASKPASS`,
  `_CONFIG_DIR`, `_CONFIG_HOME`;
- everything Namzu itself reads: `NAMZU_*`.

A test walks every variable the CLI and the provider drivers read and fails when one that is not
refused here is not also listed as harmless (terminal and locale facts).

Names compare ignoring case. A refused name is dropped (the others stand) and the start of the session
says which file's entries were ignored and that your own file is where to set them. A project file is
read only for a folder you trusted; an untrusted folder's `env` is never read.

## Where it shows

The row is file only in Settings and `namzu config`: the values may be secrets, so they are not read
out.

## Limits

The variables are set on the process, so a host that keeps several projects open in one process
(Desktop) carries the entries of the project that was read last. A variable Namzu reads while loading
its own settings (a `NAMZU_*` switch) is read before the block is exported, so setting one here does
not change that load.

## Custom model endpoint scope

The `customEndpoints` list belongs to the user configuration. An active user
profile, launch settings, or managed settings can replace the whole list. Project and local
project settings cannot direct model requests or credentials to an endpoint.
Desktop edits the user list when it is the effective list. See
[Named custom endpoints](model-profiles.md#named-custom-endpoints) for the
fields and credential storage.
