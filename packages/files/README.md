<!-- okf
type: Reference
title: "@namzu/files"
description: >-
  File registry and blob-store contracts for Namzu runtimes. Two contracts
  with different lifetimes, three backends behind subpath exports, and an
  HTTP router that checks containment before it serves a download.
tags: [readme, package, files, storage]
status: stable
generated: { by: human:bahadirarda, at: 2026-08-17T00:00:00Z }
-->

<div align="center">

<h1>@namzu/files</h1>

**File registry and blob storage for Namzu sessions.**

[![npm](https://img.shields.io/npm/v/@namzu/files.svg)](https://www.npmjs.com/package/@namzu/files)
[![build](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml/badge.svg)](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-FSL--1.1--MIT-blue.svg)](https://github.com/bahadirarda/namzu/blob/main/LICENSE.md)

[Install](#install) · [Usage](#usage) · [Documentation](#documentation)

</div>

---

A message that carries a screenshot carries it forever — into the
transcript, into the store, and back to the provider on every subsequent
turn. This package gives those bytes an identity and a scope, so the message
carries a reference instead.

## Install

```bash
pnpm add @namzu/files
```

No peer dependency on the kernel — the contracts stand alone.

## Usage

The root export defines `BlobStore` for bytes and `FileRegistry` for file metadata
and scope links. A blob store supports `put`, `get`, `head`, and `delete`. Use
`isSafeRelativePath` to check relative paths supplied by a caller.

```ts
import { InMemoryBlobStore } from '@namzu/files/inmem'
import { LocalFsBlobStore } from '@namzu/files/local'

const temporary = new InMemoryBlobStore()
const onDisk = new LocalFsBlobStore({ root: '/var/lib/namzu/files' })
```

- `@namzu/files/inmem` keeps blobs in process memory for tests or temporary sessions.
- `@namzu/files/local` stores blobs under the supplied filesystem root.
- `@namzu/files/azure-blob` exports `AzureBlobStore`, configured with a
  `connectionString` and optional `container` and `keyPrefix`.
- `@namzu/files/http` exports `createFilesRouter({ registry, blobStore, authz })`.
  Mount its Fetch-compatible `handlers` in your server and supply resolved route
  parameters. The host's `authz` callback checks access to the requested scope.
  Handlers list project or thread files, serve content, and read project storage
  metadata.

### Download by path

The HTTP router's `downloadByPath` handler accepts an absolute path under a
configured download root. It checks only files linked to the authorized
thread with an eligible role. The router first tries the exact storage key,
then the path without its leading slash. For each matching root in
configuration order, it tries the root's final directory plus the relative
path, then the relative path alone. For example,
`/mnt/user-data/outputs/report.txt` can serve a blob stored as
`outputs/report.txt` or `report.txt`.

If those lookups miss, the router accepts a storage key ending in a slash
followed by one of the relative forms. Both `/outputs/report.txt` and
`/mnt/user-data/outputs/report.txt` can resolve to
`tenant-1/outputs/report.txt`. If multiple eligible records match by
suffix, the router returns `404 not_found`.

## Documentation

- [Namzu docs](https://github.com/bahadirarda/namzu/tree/main/docs)

## License

FSL-1.1-MIT, converting to MIT two years after each release.
