---
type: Reference
title: Language server code navigation
description: How the stdio code navigation provider synchronizes source files with a language server.
resource: packages/lsp/src/stdio.ts
tags: [sdk, lsp, code-navigation]
---

# Language server code navigation

The stdio provider in `@namzu/lsp` opens source files from disk before
requesting definitions, references, hover text, or symbols with a file scope.
It sends the file URI, an extension-based language ID, a version, and the
UTF-8 text. Concurrent requests for the same file share the synchronization.

The provider reuses an unchanged document and closes and reopens it with a
higher version after detecting an on-disk change. Each document read is
bounded to 8 MiB. An unreadable or oversized file produces a `failed`
result. Disposal sends close notifications for open documents before
requesting server shutdown.

Server-to-client requests are ignored and cannot consume a pending client
request, even when both requests use the same JSON-RPC ID.

A symbol search without a file scope uses the server's workspace index.
Pass a file scope when the server needs an open file to identify a project.
