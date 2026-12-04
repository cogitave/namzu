<!-- okf
type: Reference
title: "@namzu/lsp"
description: >-
  Language-server-backed code navigation for Namzu agents. Definitions,
  references, symbols and diagnostics from a real server rather than from
  grep, with one server per language routed by file extension.
tags: [readme, package, lsp, code-navigation]
status: stable
generated: { by: human:bahadirarda, at: 2026-08-17T00:00:00Z }
-->

<div align="center">

<h1>@namzu/lsp</h1>

**Language-server-backed code navigation for Namzu agents.**

[![npm](https://img.shields.io/npm/v/@namzu/lsp.svg)](https://www.npmjs.com/package/@namzu/lsp)
[![build](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml/badge.svg)](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-FSL--1.1--MIT-blue.svg)](https://github.com/bahadirarda/namzu/blob/main/LICENSE.md)

[Install](#install) · [Usage](#usage) · [Documentation](#documentation)

</div>

---

Code navigation for an agent — definitions, references, symbols and
diagnostics — served by a real language server rather than by grep. One
server per language, routed by file extension, disposed with the session.
If either protocol stream closes while the process remains alive, in-flight
and later calls fail immediately and the process remains owned until disposal.

## Install

```bash
pnpm add @namzu/sdk @namzu/lsp
```

`@namzu/sdk` is a peer dependency. Install both.

## Usage

```ts
import { RoutingCodeNavigationProvider } from '@namzu/lsp'
import { getCodeNavigationTools, toolset } from '@namzu/sdk'

const rootDir = process.cwd()

const codeNavigation = new RoutingCodeNavigationProvider({
  routes: [
    { extensions: ['.ts', '.tsx'], server: { command: 'ts-server', args: ['--stdio'], rootDir } },
    { extensions: ['.py'], server: { command: 'py-server', rootDir } },
  ],
})

const tools = toolset('lsp', getCodeNavigationTools(codeNavigation))

// …and when the session is over:
await codeNavigation.dispose()
```

## Cancellation

Every call takes the turn's signal as an optional last argument:
`references(file, line, character, { signal })`, and the same for
`definition`, `hover`, and `symbols(query, scope, { signal })`. Aborting it
drops that request, sends `$/cancelRequest` so the server can stop working on
it, and answers `{ kind: 'interrupted' }` — never `failed`, and never an
empty list. The server is not treated as broken, so the next call still uses
it; a call made after the turn is already stopped returns `interrupted`
without spawning a server at all. The handshake is shared between callers, so
one caller's abort stops that caller waiting and leaves the start to finish
under its own startup timeout.

A server that never completes `initialize` fails with `{ kind: 'failed' }`
naming the binary and the timeout, rather than answering navigation queries
with an empty result.

## Documentation

- [Namzu docs](https://github.com/bahadirarda/namzu/tree/main/docs)

## License

FSL-1.1-MIT, converting to MIT two years after each release.
