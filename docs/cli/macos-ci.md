---
type: Guide
title: macOS test coverage
description: When the advisory macOS test workflow runs and how it isolates test state.
resource: .github/workflows/macos.yml
---

# macOS test coverage

The macOS tests workflow runs weekly on Mondays at 06:23 UTC, on manual dispatch, and on pull requests that touch the CLI, SDK, computer-use package, workflow or workspace dependency files.

Each job builds the workspace on a fresh hosted arm64 macOS virtual machine with Node 24. The SDK suite and the three CLI shards run in separate jobs, each with a scratch home directory for test state. The virtual machine also keeps any interactions with system services away from a contributor's account.

Failures appear in the workflow run for triage. The workflow is advisory and sits outside the merge and release gates.
