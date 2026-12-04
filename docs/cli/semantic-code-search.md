---
type: Reference
title: Semantic code search
description: Configure the embedding provider, control indexing, and find project code by meaning in the terminal and Desktop.
resource: packages/cli/src/integrations/semantic-search/index.ts
tags: [cli, desktop, tools, search]
status: stable
---

# Semantic code search

The `semantic_search` tool finds code by meaning. Use it for questions such as
“where does a connection retry after a timeout?” when you have no exact string
or symbol to give `grep`. In interactive terminal and Desktop conversations
the model finds it through the deferred tool catalogue.

The tool takes a natural-language `query` and an optional project-relative
`path` to a file or directory. Each hit includes the relative path, cosine
similarity score, inclusive one-based line range, and source text. The
default minimum score is 0.4, and the default result limit is 50. Set
`min_score` or `limit` to change them. The maximum result limit is 200.

## Configure embeddings

In your user `config.yaml` under `NAMZU_HOME`, set an embedding provider and
an installed embedding model. Your conversation can keep using its own model.

```yaml
semanticSearch:
  provider: ollama
  model: your-embedding-model
  mode: auto
```

| Key | Value |
|---|---|
| `semanticSearch.provider` | `ollama`, `lmstudio`, or `openai-compatible`. |
| `semanticSearch.model` | Model identifier accepted by the embedding endpoint. |
| `semanticSearch.baseUrl` | Optional HTTP API root. The local presets use loopback ports 11434 and 1234 with `/v1`. The compatible preset defaults to the hosted endpoint. Other compatible endpoints take a custom URL. |
| `semanticSearch.apiKeyEnv` | Optional name of the environment variable that holds the API key. The hosted compatible preset uses `OPENAI_API_KEY` by default. |
| `semanticSearch.mode` | `auto` enables indexing with a configured loopback endpoint. `on` also enables remote endpoints. `off` disables indexing and searching. The default is `auto`. |

**Indexing sends eligible source code to the embedding provider.** Search
queries go to the same provider. Loopback connections go directly to the local
server and require no external network connection once the embedding model is
installed. Remote indexing requires explicit opt-in. The setting is accepted
from the user and managed config files. Project settings and profiles cannot
choose a destination or grant consent.

In Desktop, **Settings → Tools → Semantic code search** changes the mode.
From the terminal, use `namzu config set semanticSearch.mode on` to opt in,
or set the mode in your user config file. Open a new conversation to load an
enabled tool or change its provider. Turning it off prevents subsequent
embedding requests from conversations already open.

## Index files and commands

The index lives under
`<NAMZU_HOME>/projects/<slug>/semantic-search/`, using the same project identity
as [conversation state](project-state.md). It stores source blocks, vectors
and file hashes. If the data folder is inside the source tree, indexing is
disabled for that folder. Each working folder and embedding model has its own index
within the project. A conversation indexes files under its working folder and
refreshes after file changes settle for about half a second. Only changed
files are embedded again. Deleted and newly ignored files are dropped during
refresh.

The index follows the project's `.gitignore` and Namzu's file-discovery
ignore rules, including `.ignore`. It never indexes `.env` and `.env.*`
files, key and certificate files (`.key`, `.pem`, `.p12`, `.pfx`, `.p8`,
`.crt`, `.cer`, `.der`, `.jks`, `.keystore`, `.ppk`, `.kdbx`), credential
stores (`.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `credentials.json`,
SSH private key names, `.ssh`, `.aws`), Namzu's own data (`.namzu`), anything
the project ignores, links, binary files, generated directories, and files
over 1 MB. Watching refresh is bounded to 1,000 folders and stops when the
conversation ends; a search still rescans the rest. JavaScript
and TypeScript use syntax boundaries when the parser succeeds. Other text
uses line boundaries. Blocks aim for 1,000 characters with a 50-character
minimum and a small allowance for overlap. The tool is available in host
sessions with access to the project files.

- `namzu index status` reports the effective setting and whether the current folder has an index.
- `namzu index rebuild` re-embeds the current folder using the configured provider when indexing is on.
- `namzu index off` turns indexing off in your user settings. Existing indexes stay under the project data folder.
