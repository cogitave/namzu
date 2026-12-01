---
type: Reference
title: Skills and allowed-tools
description: How the skill tool loads a SKILL.md, which directory it tells the model the skill's files are in, and what its allowed-tools grants for the rest of the turn.
resource: packages/sdk/src/authorization/skill-grant.ts
tags: [sdk, skills, permissions, hitl]
status: stable
generated: { by: process:claude-code, at: 2026-09-24T00:00:00Z }
---

# Skills and allowed-tools

A skill is a directory with a `SKILL.md`: YAML frontmatter (`name`, `description`, optional `allowed-tools`, `invocation`, `license`, `compatibility`, `metadata`, and the fields under [Skills that run as a delegated agent](#skills-that-run-as-a-delegated-agent)) and a markdown body. The system prompt lists the skills the model may use. The body reaches the model when it calls the `skill` tool (`SkillTool`, `packages/sdk/src/tools/builtins/skill.ts`) with the skill's listed name. A host registers that tool next to a `SkillRegistry` and passes the registry to `query()` as `skillRegistry`. The tool presents a call as `Read skill <name>` (`List skills` without a name) and hides a successful result (`presentResult` with `visibility: 'hidden'`), so a host draws one row for it and does not print the body, which is written for the model.

A host can list a skill to the model by name only: `SkillMetadata.listing: 'name-only'` renders the manifest entry with the name and location and no description (and no `compatibility`, `license` or pre-approved tools), so the skill costs a few tokens a turn and `skill` can still load it by name. It is a host's setting, not a `SKILL.md` key; absent means the whole entry. The CLI sets it from `skills.overrides` ([The skills screen](../cli/skills.md#the-skills-screen)).

# The skill's directory

A skill's body often names files beside its `SKILL.md` (`scripts/render.sh`, `references/api.md`, `assets/`). The registry reads the skill from a directory on the host, and that path is not always one the model's tools can open: under a sandbox or a remote workspace they see a different filesystem. Only the host knows what they can reach, so the host says it, per skill:

```ts
import { toolset, createSkillTool } from '@namzu/sdk'

// This host mounts its skills directory at /skills inside the sandbox.
const HOST_SKILLS = '/srv/agent/skills/'

const tools = toolset('skills', [
  createSkillTool({
    // `skill.directory` is where the host reads the skill; `context.sandbox`
    // is the turn's sandbox, absent when the tools run on the host.
    resolveModelDirectory: (skill, context) => {
      if (!context.sandbox) return skill.directory
      if (!skill.directory?.startsWith(HOST_SKILLS)) return undefined
      return `/skills/${skill.directory.slice(HOST_SKILLS.length)}`
    },
  }),
])
```

`resolveModelDirectory(skill, context)` (`SkillDirectoryResolver`) is called with `{ name, directory }` (`SkillDirectoryRequest`: the registered name and the host's directory, `undefined` when the registry does not say) and `{ sandbox? }` (`SkillDirectoryContext`), and returns the directory the model can open, `undefined` (or `''`) when it cannot reach one, or a promise of either. With it:

- **A load** opens with `[Skill directory: <dir>. Relative paths in these instructions, such as scripts/, references/ or assets/, are inside it.]`, on the first page only, and the result's `data.directory` is `<dir>`. When the resolver answers `undefined` it opens instead with a line saying the skill's directory is not reachable from the model's tools in this session, that a file the instructions name by a relative path cannot be opened here, and not to search the filesystem for it.
- **The listing** (`skill` called without a name) gives each skill's `directory` when the resolver returns one, and never the registry's `location`, which is the host's path.
- **`${CLAUDE_SKILL_DIR}`** in `allowed-tools` expands to the resolver's directory, because a command line the model writes names the path it was given; when the resolver answers `undefined` such an entry is ignored ("the skill's directory is not known in this turn").
- The skill is still **loaded** from the registry's own path. The answer is bound into the continuation cursor, so a directory that changes between pages makes the cursor stale.

Without the option (`SkillTool` is `createSkillTool()`), nothing changes: a load names no directory, the listing carries the registry's `location`, and `${CLAUDE_SKILL_DIR}` expands to the registry's directory. A `SkillRegistryRef.catalog()` entry may carry `directory`, the host's directory the resolver is asked about; `SkillRegistry.catalog()` always sets it to `Skill.dirPath`. The system prompt's manifest still shows `<location>` as the registry's path.

# Skills that run as a delegated agent

Six more optional keys say when the model should use a skill and how it runs. `SkillMetadata` carries them as `whenToUse`, `context`, `agent`, `model`, `effort` and `background`.

| Key | Meaning |
| --- | --- |
| `when_to_use` | Guidance for the model, shown after the description as `<description> - <when_to_use>` in the prompt manifest and in the `skill` tool's listing (`skillModelDescription`). |
| `context` | `fork` runs the skill as a delegated agent; `inline` or absent loads it into the conversation, as before. |
| `agent` | The delegated agent type for a `fork` skill. |
| `model` | The model of that agent. `inherit` reads as absent. |
| `effort` | Its requested reasoning effort (`none` to `ultra`). Forwarded independently of `model`; the host's delegation tool validates whether that combination is supported. |
| `background` | `true` launches the agent in the background; `false` waits for its report. |

The `skill` tool takes an optional `args` string, what to apply the skill to. For a `fork` skill, and only on a first call, the tool hands the skill's instructions (after `Arguments: <args>`) to the turn's `Agent` tool through `ToolContext.dispatchTool`, with `agent` as `subagent_type` and `model`, `effort` and `background` as `model`, `effort` and `run_in_background`, and returns the agent's result as its own, opened by a line saying it is the agent's report and not the skill's instructions, so a refusal comes back as the failure it was. The delegated agent starts with none of the conversation, so `args` is all it learns about the task. When the turn has no `Agent` tool, or no way to dispatch one, the skill loads inline with a line saying so. An inline skill ignores `model`, `effort` and `agent`: it runs on the turn's own model.

The skill tool preserves an effort-only fork request in its dispatch input without inventing a model or provider. A host that requires an explicit model may refuse it; that failure is returned to the caller. `model: inherit` reads as no model, so it does not satisfy such a host's explicit-model requirement. For example, the CLI currently requires `model` when selecting child effort; set a concrete host-supported model alongside `effort` there.

Dispatch is not proof that a host applies every field. The SDK's `buildAgentTool` (`tools/coordinator/agent.ts`) accepts only `description`, `prompt` and `subagent_type`; it has no per-call model, effort or background selection. Those overrides need a host-installed `Agent` tool that supports them (such as the CLI's), and the skill tool does not extend that host contract.

**Current limits.** `ToolContext.dispatchTool` dispatches registered tools; it is not a current-turn model/effort selector. There is no inline selection hook in `SkillToolOptions` or `ToolContext`. Inline skills (including the no-delegation fallback) therefore keep the turn's existing model and effort; the tool does not create a child to simulate inline execution or switch a provider. `agent` and `background` apply only to delegated execution. A skill's `hooks` and `paths` frontmatter are not interpreted by this loader: no skill-local hooks are registered and no path-triggered activation is performed. Directory translation through `resolveModelDirectory` only describes reachable files, not activation or model selection. Operator activation is host-owned and is not routed through this tool.

On any other load `args` is printed as an `Arguments:` line above the first page of the instructions.

These keys are read leniently, the other way round from `invocation`: a value this loader cannot use (`context: sideways`, `effort: 5000`, `background: maybe`) or a spelling the frontmatter reader does not implement (`when_to_use: >-`, `model: [a, b]`) leaves the key absent and the skill loads. `parseFrontmatter` takes a `tolerates` predicate for that (`SKILL_FRONTMATTER_TOLERATED_KEYS`).

# What allowed-tools means

`allowed-tools` **pre-approves**. It never restricts. This is how the Agent Skills format defines it:

- Once the `skill` tool loads a skill, a call its `allowed-tools` covers skips the approval prompt **for the rest of that turn**. It does not apply to the batch that loaded the skill, because that batch was reviewed before the skill was read. Loading the skill again in a later turn grants again.
- **Every other tool stays callable.** A call the grant does not cover is reviewed as it would be with no skill loaded. The turn's tool list (`allowedTools`) is never narrowed.
- The grant ends with the turn. `query()` creates one `SkillGrantSet` per turn, fills it from the `skill` tool and reads it in review. The next user message starts an empty set, and that includes a message the operator sends while the turn is still running. A host's `inboundMessages` (the TUI's queue for text typed mid-turn) and steering are delivered into the same `query()`, and the iteration clears the set (`SkillGrantSet.clear()`) when one of them arrives. The calls made for the new request are reviewed as usual unless the model loads the skill again.
- A delegated child runs its own turn with its own empty set, so it does not inherit its parent's grant. That holds even when it borrows the parent's review handler: the handler honours only calls that the child's own review marked.

Before this release the field was read the other way round. The tool told the model to "restrict yourself to" the listed tools, and the executor narrowed the next batch to them. A skill with `allowed-tools: Read Grep` therefore left the model without `bash`. `ToolContext.adoptSkillScope` belonged to that behaviour. The kernel no longer supplies it, it is deprecated, and it will be removed in the next major.

## What a grant can never override

A skill is repository content, so it ranks below the operator and below the tool itself. The kernel marks a call as covered (`ToolCallSummary.skillGrant = { skill }`) only when the operator's policy leaves the call to review and none of these applies:

- an operator `deny` rule refuses it (the gate refuses it before review);
- an operator `ask` rule (`authorization.explicitReview`) names it;
- the tool declares the call destructive (a `bash` line the danger check flags, a `job` kill, a `computer_use` action that changes state);
- the call carries an escalation, meaning a sandbox escape or a path argument outside the working directory. Only a tool that declares its path argument (`pathArgument`) is checked for this. `bash` declares none, so what a command line does to paths is not an escalation. A `Bash(<pattern>)` entry therefore refuses redirection itself (see [Syntax](#syntax)), and a whole-tool `Bash` entry grants whatever a command line does, writes outside the directory included.

The shipped review policy (`createReviewHandler`) approves a batch without asking only if every call it would have asked about carries that mark. Under `plan` and `strict` it refuses first, so a skill grant never gets past plan mode or an allowlist-only turn. Under `auto` everything was approved already. If one call in the batch is unmarked, the whole batch is asked about. A host that writes its own handler sees the mark and decides for itself. A host that does not want skills to reduce its prompts passes `skillGrants: 'ignore'` to `createReviewHandler` / `createReviewPolicy`, and every call is then asked about as if no skill had been loaded.

Each call approved on a skill's word is written to the session's audit trail as `{ what: { action: 'tool_call', tool }, outcome: 'approved', reason: 'pre-approved by the allowed-tools of skill "<name>" for this turn; nobody was asked' }`. The handler reports those calls in `approve_tools.skillGranted`, and the kernel records only ids that actually carried the mark.

## Trust

A grant is equivalent to the operator trusting that skill's commands. Only a skill the host chose to register can grant anything: a name the registry does not have fails to load and grants nothing. The CLI loads model-invocable skills only through plugins, and those are off by default and loaded only after the folder-trust gate admits the working directory. In a folder nobody has trusted, no session starts until the operator trusts it, so that folder's `.namzu/plugins` cannot grant. A skill the operator activates with `/skill <name>` is placed in the system prompt and never goes through the `skill` tool, so it grants nothing either. A trusted folder that later pulls in a hostile skill is outside what trust protects, as [Plugins in the CLI](../cli/plugins.md) says of plugin code. Review a skill's `allowed-tools` the way you would review a permission rule.

# Skills a server offers

A connected MCP server that declares `io.modelcontextprotocol/skills` can publish skills. The kernel provides the pieces; a host decides whether to use them (the CLI does so per server, off by default).

- `MCPClientConfig.skills` (default `false`) makes the client declare the extension on a 2026-07-28 connection whose server did. `MCPClient.listSkillPage(cursor)` and `getSkill(uri)` send `skills/list` and `skills/get`, and resolve `undefined` without sending anything when the connection does not take part. A server that does not know the method rejects with `MCPProtocolError` `-32601`, which `isMethodNotFoundError()` recognises, and which means "no skills". The extension is not declared on a connection made with an older handshake.
- `validateMcpSkillEntry(raw)` and `admitMcpSkillEntries(list)` are pure checks that return the entry or a reason code (`invalid_entry`, `uri_too_long`, `invalid_name`, `name_mismatch`, `invalid_manifest`, `too_many_resources`, `too_large`, `skill_md_too_large`, `dynamic_declined`, `unshowable_uri`, `placeholder_uri`, `unparseable_uri`, `duplicate_uri`, `invalid_frontmatter`, `too_many_skills`, `past_list_bytes`, `duplicate_name`), under the limits in `MCP_SKILL_LIMITS` (100 skills, 20 pages, 512 KiB, 512 files, 16 MiB, 1 MiB for `SKILL.md`, 2,048 bytes of address, 64-character names). `nameMcpSkills(server, entries, taken)` gives each `server:skill` its name, the directory-qualified forms on duplicates, and never a name in `taken`. `mcpSkillServerNameProblem(name)` says why a server name cannot prefix skills.
- `McpSkillSource` lists (paged, capped), names and keeps one server's skills, re-lists on a prompts or resources change and on reconnect (`start()`), keeps the previous list when a refresh fails, and reads a body with `load(name)`. `loadMcpSkillBody` reads `SKILL.md` through `resources/read`, checks its byte size and sha256 against the listing, requires the frontmatter `name`, `description` and the other kept keys to equal the listed ones, removes the frontmatter and returns the body wrapped as untrusted content (`kind: mcp-skill`, naming the server and the skill). Failures are `McpSkillLoadError` with a code (`not_found`, `unreadable`, `size_mismatch`, `digest_mismatch`, `frontmatter_mismatch`) and a message that never repeats server text.
- `mcpSkillMetadata(name, frontmatter)` is the one place a server skill's metadata is built. It keeps `description`, `when_to_use`, `license` and `compatibility`; nothing else reaches a `SkillMetadata`, so `allowed-tools`, `hooks`, `shell`, `model`, `agent`, `effort`, `background`, `paths`, `context` and `invocation` (`MCP_SKILL_STRIPPED_KEYS`) can never grant a tool, attach a hook or choose a model. This kernel runs no inline commands from any skill body, and a server's body is only read.

A host puts a `McpListedSkill` (metadata only, `dirPath` the skill's address) into its `SkillRegistryRef` and calls `source.load(name)` from the ref's `load`.

# Syntax

`parseAllowedTools` accepts every spelling the format uses:

```yaml
allowed-tools: Read Grep Bash(git status *)
allowed-tools: Read, Grep
allowed-tools: [Read, Grep]
allowed-tools:
  - Read
  - Bash(git add *)
```

The frontmatter reader accepts a YAML list for `allowed-tools` only (`parseFrontmatter(raw, source, { lists: ['allowed-tools'] })`) and joins it into one comma-separated scalar. Every other key still refuses a list. A comma or space inside parentheses belongs to its entry.

**Names** are matched case-insensitively against the turn's tool roster, through the aliases the format uses (`SKILL_TOOL_NAME_ALIASES`):

| Written | Tool here |
| --- | --- |
| `Read`, `Edit`, `MultiEdit` | `read`, `edit`, `edit` |
| `Write` | `write`, which is always destructive, so the entry is ignored (see below) |
| `Bash`, `Grep`, `Glob`, `LS` | `bash`, `grep`, `glob`, `ls` |
| `BashOutput`, `KillShell`, `KillBash`, `TaskOutput`, `TaskStop` | `job` |
| `TaskCreate`, `TaskUpdate`, `TaskList` | `task_create`, `task_update`, `task_list` |
| `WebFetch`, `WebSearch` | `web_fetch`, `web_search` |
| `Skill`, `AskUserQuestion`, `LSP`, `ToolSearch` | `skill`, `ask_user_question`, `lsp`, `search_tools` |
| `Task`, `Agent` | `create_task` |

Any other name is looked up as written, without regard to case, so `mcp` tool names and host tools work. The `skill` tool reports a name the turn has no tool for as ignored. So is a registered tool that `allowedTools` withholds from the turn or the current step ("is not available in this turn"), because the model cannot call it, and that entry grants nothing. It never widens to everything. `NotebookEdit` and `TaskGet` have no tool here and are ignored.

`job` does both things the background-shell names do, reading output and stopping the job. Granting it for `BashOutput` does not let a kill through without review, because `job` declares `kill` destructive.

**Always-destructive tools grant nothing.** A tool built with `defineTool({ destructive: true })` is destructive for every input, and a destructive call is always reviewed. The shipped `write` is one: its input cannot tell a new file from an overwrite. `run_code` is the other, because its effects are whatever it calls. An entry naming either is reported as ignored ("every `write` call is destructive and is always reviewed") rather than listed as pre-approved, so the model is never told a tool is approved and then asked about every call of it. `Edit` does grant: `edit` decides per call and is not destructive. A hand-written `ToolDefinition` whose `isDestructive` always answers `true` cannot be recognised in advance. Its entry is listed as granted, and each call of it is still reviewed.

**Patterns.** `Bash(<pattern>)` grants only command lines that match. The glob is the one the CLI's `[permissions]` table uses (`permissionPatternToRegExpSource`): `*` is any run of characters and `?` is one character, and a trailing ` *` also matches the bare command. `Bash(git status *)` therefore covers `git status` and `git status -s` but not `git statusx` or `git push`. A line is read as the commands it runs ([How command lines are read](command-lines.md)), and every one of them must match, so `git status && git push` is not covered. A line the reader calls opaque, such as one with a command substitution, `eval` or a syntax error, is not covered either. ANSI-C quotes are decoded, so `git status $'-s'` is `git status -s` and is covered, and a here-document body is data, so `cat <<EOF` is read as `cat`. A pattern also never covers a line that redirects output into a file (`>`, `>>`, `>|`, `&>`, `&>>`, `<>`, `>&file`): `Bash(git status *)` covers `git status -s` and does not cover `git status > ~/.bashrc`, `git status -s >> /etc/passwd` or `git status > src/index.ts`. A pattern names a command, and where its output lands is not part of that command. The operator's `[permissions]` allow patterns come from the operator and do not make this exception, while a skill comes from the repository. `/dev/null` (`2>/dev/null`) and descriptor duplication (`2>&1`, `>&2`) write nothing and stay covered. A target that expands at runtime, such as `> "$OUT"` or `> ~/x`, counts as a write, and so does a line that does not parse. The legacy form `Bash(npm run test:*)` means `npm run test *`. `Bash(*)` and `Bash` both grant the whole tool.

`${CLAUDE_SKILL_DIR}` and `${NAMZU_SKILL_DIR}` in a pattern expand to the skill's directory, for example `Bash(${CLAUDE_SKILL_DIR}/scripts/render.sh *)`: the directory the host's `resolveModelDirectory` gives when the tool has one ([The skill's directory](#the-skills-directory)), otherwise the registry's. If there is none, the entry is ignored.

A pattern is honoured only for a tool that declares a command argument (`commandArgument`, which `bash` does). `Read(./src/**)`, `WebFetch(domain:…)` and similar entries are ignored with a reason rather than approximated, because the only safe approximation of a permission is a narrower one.

# What the model is told

The `skill` tool appends one notice to the body. It lists what is pre-approved (and says that deny and ask rules, plan and strict mode, and a call the tool marks destructive still apply), any ignored entries with their reasons, and always: "Every other tool remains available and is reviewed as usual; this skill does not limit which tools you may use." Outside a turn (no `ToolContext.grantSkillTools`) it says that the host applies no pre-approval. The manifest shows the field as `<pre_approved_tools>`, not `<allowed_tools>`, because the old tag read as a whitelist.

# Shell commands inside a skill

A skill body may hold shell commands, `` !`cmd` `` inline or a fenced block opened by three backticks and a bang, that run while the `skill` tool loads it. The host opts in with `createSkillTool({ shell })` (`SkillToolShellOptions`); without it the body is handed over as written and nothing runs. Placeholders in the body are filled whether or not the host gives `shell`: `$ARGUMENTS` (the whole `args` text), `$0`, `$1` and `$ARGUMENTS[N]` (its words, read as a shell line, so a quote groups) and `\$` for the text itself; arguments no placeholder takes lead the first page as an `Arguments:` line. `fillArguments(body, args, { variables, append, dialect })` is the same filling for a host that loads skill or command text itself (it appends `ARGUMENTS: <text>` by default when nothing took the arguments, which `append: false` turns off), and `splitSkillArguments` and `takesSkillArguments` expose the word reading and the check. With `shell`, the arguments the model passed (`$ARGUMENTS`, numbered words) and the skill's folder (`${NAMZU_SKILL_DIR}`, `${CLAUDE_SKILL_DIR}`) are substituted first by `substituteEscaped`, so a value never becomes a command: outside a command it is broken so it cannot start one, and inside a command it is quoted for the shell one word at a time (`git log $ARGUMENTS` with `-n 5` is `git log '-n' '5'`, while `;`, `|`, `&`, `$(`, backticks, redirections, newlines and `#` stay literal), with a value that cannot be quoted safely (a backtick, a here-document, a `${...}`, a comment, a backslash written right before the value, or a place where the shell reads the word again: an open subscript such as `a['$ARGUMENTS']=1`, `trap`, `eval`, `let`, `source`, `.`, a `[[` test with an arithmetic operator or `-v`, `((`, a shell run with `-c` or fed from a pipe, here-string or `<(...)`, `printf -v`, `read` names, `[ -v`, a first word that is not a plain name, a variable used later in arithmetic or as a prompt, `declare`, `unset`, `export` in the name position, a command that defines a shell function (`name() { ... }`, `function name { ... }`; a function can pass its argument to `trap`, `declare -i`, arithmetic or `eval` where the quote reader cannot follow, so a template of that shape is refused even when the function is harmless, and text inside quotes that looks like a definition is refused too: write the command without a function, or put the function in a script file the skill ships and call it with the value as an argument), the value standing where the program goes (`env $ARGUMENTS`, `sudo $ARGUMENTS`, `xargs $ARGUMENTS`, a bare `$ARGUMENTS`; the same goes for the word after a wrapper option the reader does not know takes an argument, so write `sudo -u alice cmd $ARGUMENTS` with the value after the program, not `sudo -u $ARGUMENTS cmd`), a program started through a wrapper (`/bin/env`, `taskset`, `bwrap`, `coproc`, `find -exec`, `sudo`, `xargs`), a glob in the command word, a value stored in a variable, `set --`, an array, a pipe or a file that the same command then reads as text, a name or a subscript, `RANDOM`, `compgen -C`, `expand_aliases`, and any command the quote reader cannot follow with certainty, such as an unclosed quote or here-document or a `case` inside `$(...)`; a whole-number argument is accepted everywhere, and a here-string `<<< $ARGUMENTS` into an ordinary command is fine) refusing the load; then each command runs in order as a nested call of the `bash` tool through `ToolContext.dispatchTool`, which means the turn's own authorization gate, sandbox and tool and nothing else. A command the gate denies, or would send to a review a nested call cannot open, fails the load (`success: false`, the reason in `error`); a non-zero exit fails it with the output; the first page's text is kept for the following pages, so a long skill's commands run once.

The skill's `allowed-tools` is a pre-approval for these commands for that one load, through `ToolDispatchOptions.allow`. It answers only a call no rule decided (the gate said "review" with no rule matched); a deny, a rule that sends a call to review, the dangerous-command floor and a tool that always needs approval are never reopened. The turn's review mode answers a nested call as it answers the same call made directly, because the `skill` tool only reads and the review policy never sees what it runs: under `plan` a call that can change something is refused even when a rule allows it, under `strict` a call is refused unless a rule allows it (`allow` never counts as a rule), and under `classify` (auto) a call that does not read is refused unless a rule allows it by a pattern that names it, because the classifier that answers a direct call has no seat inside the nested one. A tool that is loading text for a model passes `ToolDispatchOptions.handOff: true`: then a call `classify` would review (and no rule denies) is not run and not a failure, but comes back unsuccessful with `data.handedOff === true`, and the `skill` tool puts a note in the text asking the model to run the command itself with the `bash` tool, where the classifier sees it (`CLASSIFY_NESTED_REFUSAL` is the refusal a host without a model to hand to reports). `nestedCallModeRefusal(mode, { readOnly, allowedByRule, ruleTooWide })` is that answer; `ruleTooWide` comes from `allowedCallTooWide`, the check the direct path uses for a rule that covers a whole shell tool or a line that launches code. The executor asks it again right before the call starts, after `beforeRun` and the probes, so a mode that changed meanwhile still stops it. A call a rule or the dangerous-command floor sent to review is refused with a line saying no allow rule lifts it; only a call no rule decided is told an allow rule would. The executor reads the mode from the name of the turn's approval policy (`approvalPolicyName`, kept current when the host swaps the policy), so a host that names its policy for the review mode it implements gets this; any other name leaves nested calls as they were. A host that runs commands outside a turn applies the same function itself. `ToolDispatchOptions.beforeRun` is the host's last word: asked after the call is allowed and before it starts, it returns `undefined` to let it run or the reason it must not, and then nothing is started and no tool event is written. The `pre_skill_shell_command` hook (see [Hook events](hooks.md#shell-commands-inside-a-skill)) is asked there.

`SkillToolShellOptions`: `disabled()` (read at each load; each command becomes `SHELL_OFF_PLACEHOLDER`), `sourceOf(name)` (the label a hook is told, and a `block` of `remote` or `untrusted` for a skill whose commands must not run), `hooks()` (the session's hook manager), `sessionId()` and `warn(line)`. Limits: 256 commands per load, 32 768 characters per command, 4 000 000 characters of output in all (`INLINE_SHELL_MAX_COMMANDS`, `INLINE_SHELL_MAX_COMMAND_CHARS`, `INLINE_SHELL_MAX_OUTPUT_CHARS`). A host that loads text outside a turn (a typed command) uses the pure parts directly: `findInlineShell`, `substituteEscaped(template, values, { dialect })` (the dialect, default the host's shell, decides how a value is quoted inside a command), `expandInlineShell` with its own `InlineShellHost`, `skillShellAllow`, `createSkillShellHook` and `createPreToolUseShellHook` (the `pre_tool_use` hooks the shell tool's own calls are asked, for a load that has no turn to ask them in). See [Skills in the CLI](../cli/skills.md#shell-commands-inside-a-skill) for how the terminal uses them.

# API

| Symbol | Role |
| --- | --- |
| `createSkillTool({ resolveModelDirectory, shell })` | Build the `skill` tool with the host's answer to which directory the model can open for each skill (`SkillToolOptions`, `SkillDirectoryResolver`, `SkillDirectoryRequest`, `SkillDirectoryContext`). `SkillTool` is `createSkillTool()`. |
| `parseAllowedTools(value)` | Split the frontmatter value into entries. |
| `compileSkillGrant(entries, { resolveTool, skillDirectory })` | Resolve names and compile patterns against a registry. Returns `{ entries, ignored }`. |
| `SkillGrantSet` | The per-turn set: `grant(skill, compiled)`, `coveringSkill(call, toolDef)`, `clear()`, `list()`, `size`. |
| `ToolContext.grantSkillTools` | Supplied by the executor inside a turn. Returns `{ granted, ignored, commit }`. The `skill` tool calls it before paging the body, to write the notice, and calls `commit()` only once a page was produced. A load that fails because the output budget cannot hold one page grants nothing. |
| `ToolCallSummary.skillGrant` | The review phase's mark on a covered call. |
| `HITLResumeDecision` `approve_tools.skillGranted` | The ids a policy approved on a skill's word, for the audit trail. |
