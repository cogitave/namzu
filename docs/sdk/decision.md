---
type: Guide
title: Decision models
description: Provider-agnostic System-1 decision models (yes/no, choice, score), the Azure and HTTP drivers, the fail-open decide tool and the CLI decision config block.
resource: packages/decision
tags: [sdk, decision]
---

# Decision models

`@namzu/decision` wraps System-1 decision models: fast, non-generative models
that return a typed decision rather than text. Three shapes exist:

- **yes/no**: the probability that the answer is true (`{ p }`, 0 to 1).
- **choice**: one of several options plus a probability per option.
- **score**: a level (an index into a list of level names) plus a probability per level.

The package is private and bundled into the CLI, never published to npm. The
drivers have no runtime dependencies; the agent-facing `decide` tool pulls in
`zod` and peer-depends on `@namzu/sdk` (for `defineTool`), the only workspace
import.

## The interface

```ts sketch
interface DecisionModel {
  yesno(state: string, instructions: string, opts?: DecisionRequestOptions): Promise<YesNoDecision>
  choice<const T extends string>(state: string, instructions: string, options: readonly T[], opts?: DecisionRequestOptions): Promise<ChoiceDecision<T>>
  score(state: string, instructions: string, levels: readonly string[], opts?: DecisionRequestOptions): Promise<ScoreDecision>
}
```

Failures throw `DecisionError`, which carries the HTTP `status` and the
service's error `code` when there is one. `opts.signal` aborts the request.

## Azure AI Foundry driver

`AzureFoundryDecisionModel` talks to Microsoft-Decision-1 on Azure AI Foundry.
It takes the resource `endpoint`, the Foundry `deployment` name, and a
`getToken` function returning an Entra bearer token, so the package needs no
Azure SDK. A `fetch` can be injected for tests.

Each call is a `POST` to `<endpoint>/providers/microsoft/v1/systemone` with
`Authorization: Bearer <token>` (or `api-key: <key>` when the config gives
`getApiKey`, for a resource that allows key authentication; a resource with local
authentication disabled accepts only the token) and a body of
`{ model, state, questions: { q } }`.

All three question types are verified live:

| Method | Question | Answer (`answers.q`) |
|---|---|---|
| `yesno` | `{ type: 'noul', instructions }` | `{ noul }`, P(true) |

When the caller passes `opts.criteria` (a sentence saying what makes the answer yes), both drivers send it the way the services' published references describe a yes/no question's `criteria`: an object whose `true` and `false` keys are each optional, here `criteria: { "true": "<sentence>" }`. A plain sentence is never sent as `criteria`. A service that follows that shape sees one request.

When a service answers 400 and names the question's `criteria` as what it refused (a validator's issue list with the path `questions.q.criteria`, or, for a body that is not an issue list, a message saying criteria is missing, null or required), the same question is asked once more with no `criteria` field and the sentence appended to `instructions` after a blank line and the label `The answer is yes when:`. That form is remembered for that address and model for the life of the process (in memory only), so later calls go straight to it and pay no extra request. When the 400 body is a validator's issue list, only its paths decide: an issue about `state` is never retried, whatever its message says. Any other 400, a 401, a 404 and a timeout are never retried, and a 400 that still names `criteria` or `instructions` after the folded form is thrown unchanged. Choice and score questions are never altered.

The Azure driver uses the same object and the same fallback. Its vendor's published page documents the optional `true` and `false` object; no live call has been made against that endpoint, so the fallback stays.

| `choice` | `{ type: 'choice', instructions, criteria: { <option>: null, … } }` (2 to 255 options) | `{ choice, probabilities, confidence }` |
| `score` | `{ type: 'score', instructions, criteria: [<lowest>, …, <highest>] }` (2 to 10 levels) | `{ score, probabilities, legend, confidence }` |

`score` is the probability-weighted average of the level indices, so it can fall
between levels (`ScoreDecision.score`); `level` is the most probable level.
`confidence` is one minus the answer's normalised entropy, how peaked the answer
is, not how often it is right.

## HTTP driver

`HttpDecisionModel` talks to any service that implements the same request and
answer shapes over plain HTTP. It takes a `url`, an optional `model`, an
optional `apiKey` (sent as a bearer token; keyless when absent) and optional
extra `headers`. A `fetch` can be injected for tests.

## Choosing a driver

`createDecisionModel(config)` returns a `DecisionModel` for a config whose
`provider` is `'azure'` (`endpoint`, `deployment`, `getToken`) or `'http'`
(`url`, `model?`, `apiKey?`, `headers?`).

## The `decide` tool

`createDecisionTool(model)` builds the agent-facing `decide` tool. Its input is
`{ kind: 'yesno' | 'choice' | 'score', context, question, criteria?, options?, levels? }`
and its result is the typed decision. `criteria` is for `yesno` only and is passed on as `opts.criteria`. The tool is optional and advisory: the
agent chooses whether to call it and may ignore the answer.

The tool has a five-second deadline for the entire decision call. On expiry
it aborts the model request and returns a successful result saying the model
is unavailable, even if the model ignores cancellation. Model errors and
invalid answers use the same result. Probabilities must be between 0 and 1,
choices must come from the supplied options, and scores must stay within the
offered scale.

## Configuring it in the CLI

The CLI mounts `decide` on the host agent and on Pal agents when the config
file has a `decision` block. Without the block the tool is not mounted.

```yaml
# Azure AI Foundry
decision:
  provider: azure
  endpoint: https://my-resource.services.ai.azure.com
  deployment: my-decision-deployment
  tokenEnv: AZURE_FOUNDRY_TOKEN   # optional; this is the default
```

```yaml
# Azure AI Foundry, on a resource that allows API keys
decision:
  provider: azure
  endpoint: https://my-resource.services.ai.azure.com
  deployment: my-decision-deployment
  apiKeyEnv: FOUNDRY_KEY           # sent as api-key; cannot be combined with tokenEnv
```

```yaml
# Any HTTP decision service
decision:
  provider: http
  url: https://decisions.example.com/v1/decide
  model: my-model          # optional
  apiKeyEnv: DECISION_KEY  # optional; keyless when unset
```

Auth is declarative: the config names the environment variable that holds the
credential (`tokenEnv`, `apiKeyEnv`) and never carries the value, and a variable
it names wins. The variable is read each time a decision is requested. With none
named, the CLI uses the key saved when the model was connected from the terminal
(in the private credential store, under the id `decision`; see
[Decision points](../cli/decision-points.md#connecting-a-decision-model)): sent
as `api-key` to an Azure resource and as a bearer token to an HTTP server, read
once per run. An Azure block with no key at all uses an Entra token, as below.

`decision: true` in the user config is shorthand for the model connected from the
terminal, with the default points; the full block above is read as it was.

### Signing in with Azure instead of a key

An Azure block that names no `apiKeyEnv` and has no saved key sends an Entra
bearer token. The token is `AZURE_FOUNDRY_TOKEN` (or the variable `tokenEnv`
names) when it is set. With no `tokenEnv`, and the variable unset, the CLI asks
the Azure CLI once, asynchronously (`az account get-access-token --resource
https://cognitiveservices.azure.com`, found on `PATH`), and keeps the answer until
five minutes before it expires, so a signed-in session renews itself. If `az` is
not installed or not signed in, the call carries no credential and fails open like
any other decision failure. A config that names `tokenEnv` means that variable
only. Managed identity is not resolved.

A block with an unknown
`provider`, a missing required key or a key from the other provider is refused
at load, like any other malformed setting. The block is file-only, never set
from the environment, because it names an endpoint that conversation context is
sent to.
