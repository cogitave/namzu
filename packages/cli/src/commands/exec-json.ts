/**
 * `namzu exec --json [--session <key>] "<prompt>"` — the headless one-shot as
 * a STREAM. Same engine as the default mode, but instead of buffering the
 * final text it emits one compact NDJSON line per `AgentEvent` to stdout
 * (`{"kind":"delta","text":…}`, `{"kind":"tool-start",…}`,
 * `{"kind":"error","message":…}`, `{"kind":"done"}`). A host process — a
 * desktop app embedding namzu, say — line-scans stdout and renders the turn
 * live: the equivalent of the TUI, driven from another runtime.
 *
 * History: with `--session <key>` the turn is bound to a persisted
 * conversation in the project the canonical cwd stands for (keyed by the
 * embedder's own session id, recorded on the conversation's
 * `session_started.origin`), so prior turns are folded from its session log as
 * context and the kernel appends this turn to that log as it runs — opaque
 * reasoning and complete tool turns included. That's what lets a reopened
 * session show and replay its past messages (`namzu history --session
 * <key>`). Without `--session`, prior history may be supplied on stdin as a
 * JSON `Message[]` and the turn works in an in-memory log: nothing is
 * persisted (a stateless one-shot).
 *
 * Status lines go to stderr as NDJSON (LOG-05), never stdout, so every
 * stdout line is a valid JSON event, and EVERY failure is reported in band,
 * including the ones that also carry an exit code.
 *
 * ## What the exit code means
 *
 * It used to be explained as "a turn that STARTED and failed exits 0; a refusal
 * to start exits non-zero", and that rule did not sort the cases it was applied
 * to. An unknown option, a missing prompt, a `--cwd` that is not there and a
 * tool server that will not connect are all refusals to start, and all four
 * exited 0 while an untrusted folder exited 77. Neither does the retry argument
 * the old comment appealed to: retrying an unknown option is exactly as
 * pointless as retrying an untrusted folder.
 *
 * The axis that does sort them:
 *
 *   CAN THE CALLER REACH THE TURN IT ASKED FOR BY CHANGING WHAT IT SENDS?
 *
 * - **Yes → `0`.** The host reads the `error` event and fixes its own
 *   invocation. An unknown option, no prompt, a `--cwd` that does not exist, a
 *   `--permission-mode` that is not a mode, an interactive command named
 *   headlessly, a provider id that is not a provider.
 * - **A turn that started and failed → `0`.** Unchanged: that is an outcome to
 *   render, and possibly to retry.
 * - **A requested skill is unavailable → `64`.** The host reads the skill error.
 * - **The preferences file could not be loaded → `78`.** The host reads the file diagnostic.
 * - **Not now → `75`.** The conversation already has an active turn — a
 *   paused one waiting on a decision or a drain, or one another process is
 *   running — so this turn was not begun. The event is
 *   `{"kind":"error","code":"turn_in_progress",...}` naming the turn.
 * - **No → non-zero, because a person has to go and do something.** `77` when
 *   the folder is untrusted — kept to that one condition, because being
 *   unambiguous is its entire justification. `1` for everything else in this
 *   group: a conversation that cannot be opened, no provider available, a
 *   credential or driver the session needs, a declared tool server that is not
 *   there, a command file that will not parse.
 *
 * `1` rather than a new code because the default mode of `namzu exec` — the
 * same one-shot, differing only in how it prints — already exits `1` for these
 * conditions and `77` for trust. A host that shells to one for a script and the other for a UI must not
 * be handed two tables for one fact.
 *
 * Dropping `--session` is NOT "the caller fixing it": it abandons what was
 * asked for rather than achieving it.
 */

import { addAbortSignal } from 'node:stream'
import {
	type Message,
	type SessionId,
	type StructuredOutputConfig,
	TurnCancelled,
	type TurnId,
	generateSessionId,
	jsonLinesSink,
} from '@namzu/sdk'
import {
	HOSTS,
	capabilityOptionsFromConfig,
	sessionOptionsFromConfig,
	turnOptionsFromConfig,
} from '../config/session-options.js'
import { unattendedTeams } from '../integrations/teams/unattended.js'
import { refusedByName } from '../schedule/policy.js'
import { headlessBrowser } from './exec-browser.js'

/** EX_TEMPFAIL: the conversation already has an active turn; try again later. */
const EXIT_TURN_IN_PROGRESS = 75

import { pendingProjectMcpServers } from '../config/load.js'
import { resolveTrustedProjectContext } from '../config/trusted-project-context.js'
import { EXIT_BAD_CONFIG, EXIT_FAIL, EXIT_OK, EXIT_UNTRUSTED, EXIT_USAGE } from '../exit-codes.js'
import { pendingServersMessage } from '../integrations/mcp/project-approval.js'
import type { DetectedProvider, Preferences } from '../integrations/providers/index.js'
import { PreferencesError } from '../integrations/providers/preferences.js'
import {
	closeSessions,
	loadConversation,
	openSessions,
	resolveConversation,
	setTitle,
} from '../integrations/sessions/store.js'
import { drainCommandLine } from '../integrations/sessions/uncheckpointed-turn.js'
import { cliLogger, contextLogging, installCliLogging } from '../logging.js'
import { warnBroadAllowRules } from '../permissions/broad-allow.js'
import { decideHeadlessTrust } from '../permissions/headless-trust.js'
import { launchRefusal } from '../permissions/launch.js'
import { resolvePermissionMode } from '../permissions/mode.js'
import {
	compilePermissionLayers,
	permissionLayersOf,
	warnLegacyMcpPermissionNames,
} from '../permissions/rules.js'
import { useSkillHooksByName } from '../skills/use-hooks.js'
import {
	beginStartupRecord,
	startupNow,
	startupReady,
	startupSpan,
	startupTime,
} from '../startup-record.js'
import type { TerminationHandling } from '../termination.js'
import type { AgentEvent } from '../tui/agent.js'
import { hostCommandNames } from '../tui/slashCommands.js'
import { expandHeadlessCommand } from '../user-commands/store.js'
import { CLI_VERSION } from '../version.js'
import {
	type ExecFlags,
	applyLaunchFlags,
	buildGate,
	launchMcpServers,
	loadSkillsContext,
	missingSkillMessage,
	resolveAddDirs,
	resolveWorkingDirectory,
	unknownOptionMessage,
} from './exec-flags.js'
import {
	EXEC_BACKGROUND_WAIT_CEILING_MS,
	backgroundWaitCeilingMs,
	monitorReportMessage,
	watchMonitors,
} from './exec-monitors.js'
import { MAX_REPORT_TURNS, commandSpend, reportMessage, watchWorkflows } from './exec-workflows.js'
import { parsePriorMessages } from './prior-messages.js'
import { describeSpendStop, resolveRunFlags } from './run-flags.js'
import { readStdin } from './stdin.js'
import { streamUserInput } from './stream-input.js'
import type { CommandHandlerArgs } from './types.js'

function defaultPrefs(detected: readonly DetectedProvider[]): Preferences | null {
	const first = detected[0]
	return first
		? {
				version: 3,
				providers: [{ id: first.entry.id }],
				subagents: { active: [] },
			}
		: null
}

/**
 * One line of the `exec --json` protocol: a JSON object and a newline on
 * stdout. The only place the stream is written, so a refusal that happens
 * before the stream starts (a flag the parser rejects) speaks the same way.
 */
export function writeJsonLine(o: unknown): void {
	if (process.stdout.writable) process.stdout.write(`${JSON.stringify(o)}\n`)
}

/**
 * The stream's first event after any notices: the working folder, the model,
 * the permission mode, the tool names, the tool servers and whether each is
 * up, and the slash commands. Read from the session as it stands before the
 * turn, so a tool that joins later is not listed.
 */
export function initEvent(
	session: Pick<
		Awaited<ReturnType<typeof import('../tui/agent.js').createAgentSession>>,
		'toolNames' | 'mcpConnected' | 'mcpFailed' | 'providerSummary' | 'modelSummary'
	>,
	permissionMode: string,
	cwd: string,
	sessionId: SessionId | null,
): Record<string, unknown> {
	return {
		kind: 'init',
		...(sessionId ? { sessionId } : {}),
		cwd,
		provider: session.providerSummary,
		model: session.modelSummary,
		permissionMode,
		tools: [...session.toolNames()],
		mcpServers: [
			...session.mcpConnected.map((s) => ({ name: s.name, status: 'connected' })),
			...session.mcpFailed.map((s) => ({ name: s.name, status: 'failed' })),
		],
		slashCommands: hostCommandNames(),
	}
}

/**
 * `exec --json`. `flags` are already parsed; `structuredOutput` is the loaded
 * `--output-schema`, or an error loading it that is reported in band.
 */
export async function execJson(
	{ ctx: bootstrapCtx }: CommandHandlerArgs,
	termination: TerminationHandling,
	flags: ExecFlags,
	structuredOutput: StructuredOutputConfig | { readonly error: string } | undefined,
	turnAbort: AbortController,
	onTurnStart: () => void,
): Promise<number> {
	let ctx = bootstrapCtx
	const write = writeJsonLine
	// A run that keeps no record has an id nothing can resume. Its events keep
	// the kernel's `sessionId` (deprecated on such a run, to be removed in a
	// later major) and gain `resumable: false` beside it. A kept run omits the
	// field, so absence means the id can be opened.
	const writeRun = (event: unknown): void => {
		if (conversationId !== null || typeof event !== 'object' || event === null) {
			write(event)
			return
		}
		const record = event as Record<string, unknown>
		write('sessionId' in record ? { ...record, resumable: false } : record)
	}
	/**
	 * Report and stop.
	 *
	 * Always in band, always terminated with `done`, and the code says only
	 * whether the caller can reach the turn by sending something else. The
	 * argument for each case is in this file's header; the two spellings exist
	 * so that every call site below has to state which side it is on rather
	 * than inheriting a default nobody re-reads.
	 */
	const fail = (message: string): number => {
		write({ kind: 'error', message })
		write({ kind: 'done' })
		return EXIT_OK
	}
	const refuse = (message: string): number => {
		write({ kind: 'error', message })
		write({ kind: 'done' })
		return EXIT_FAIL
	}

	// The turn's leash: the config file's limits, with a flag overriding each.
	const limitsFromFlags = {
		...(flags.maxIterations !== null ? { maxIterations: flags.maxIterations } : {}),
		...(flags.tokenBudget !== null ? { tokenBudget: flags.tokenBudget } : {}),
		...(flags.maxOutputTokens !== null ? { maxResponseTokens: flags.maxOutputTokens } : {}),
		...(flags.maxBudgetUsd !== null ? { costLimitUsd: flags.maxBudgetUsd } : {}),
	}
	if (flags.unknown.length > 0) return fail(unknownOptionMessage(flags.unknown))
	if (structuredOutput && 'error' in structuredOutput) return fail(structuredOutput.error)
	// `--continue` and `--resume` parse here because both modes share one
	// parser, and this mode reads neither. Accepting a flag and doing
	// nothing with it is the failure mode the shared parser was introduced to
	// end: a host that asked to reopen a conversation was given a stateless
	// turn, reported as an ordinary success, and the next turn had no history
	// with nothing anywhere connecting the two. Refused instead, and named,
	// because a host CAN fix this — `--session` is the flag it wanted.
	if (flags.forkSession) {
		return fail('exec --json does not take --fork-session; it belongs to the default mode.')
	}
	if (flags.noSessionPersistence && flags.session !== null) {
		return fail(
			'--no-session-persistence cannot be combined with --session; drop --session for a stateless turn.',
		)
	}
	if (flags.continueLast || flags.resume !== null) {
		return fail(
			'exec --json does not take --continue or --resume; they belong to the default mode. Bind history with --session <id>, which keys a persisted conversation in this folder.',
		)
	}
	// Same reasoning for the wait budget: this mode streams a pause to its
	// host as an event and the host decides when to resume; a flag it accepted
	// and ignored would promise a wait that never happens.
	if (flags.waitForProviderMs !== null) {
		return fail(
			'exec --json does not take --wait-for-provider; it belongs to the default mode. A host reads the paused event and resumes when it chooses.',
		)
	}
	const sessionKey = flags.session
	const streamed = flags.inputFormat === 'stream-json'
	if (streamed && flags.rest.length > 0)
		return fail('streamed input takes its prompts from stdin, not arguments')
	if (streamed && process.stdin.isTTY) return fail('streamed input requires a pipe on stdin')
	const inputs = streamed
		? streamUserInput(addAbortSignal(turnAbort.signal, process.stdin))
		: undefined
	let prompt = flags.rest.join(' ').trim()
	try {
		if (inputs) prompt = (await inputs.next()).value ?? ''
		else if (flags.inputFormat === 'text') {
			const piped = await readStdin({ deadline: Boolean(prompt) })
			prompt =
				prompt && piped.trim()
					? `${prompt}\n\n<stdin>\n${piped.trim()}\n</stdin>`
					: prompt || piped.trim()
		}
	} catch (error) {
		return fail(error instanceof Error ? error.message : String(error))
	}
	if (!prompt) return fail('no prompt — pass it as an argument or supply stdin with --input-format')
	const resolved = resolveWorkingDirectory(flags.cwd)
	if ('error' in resolved) return fail(resolved.error)
	const requestedCwd = resolved.cwd

	// Before the session store is opened, before anything is read or run in
	// that directory.
	//
	// Reported BOTH ways, which is the one place this command departs from
	// its "every failure is an in-band event and the exit code is 0" rule.
	// That rule is about a turn that STARTED and failed, which a host should
	// render and may sensibly retry. This is a refusal to start at all, and
	// a host that cannot tell the two apart will retry the one that must not
	// be retried — so the event carries the explanation and the exit code
	// carries the fact that nothing ran.
	const trust = decideHeadlessTrust({
		cwd: requestedCwd,
		trustFlag: flags.trust,
	})
	if (!trust.allowed) {
		write({ kind: 'error', message: trust.message ?? 'folder not trusted' })
		write({ kind: 'done' })
		return EXIT_UNTRUSTED
	}
	const cwd = trust.cwd
	const addDirs = resolveAddDirs(flags.addDirs, cwd, bootstrapCtx.launchCwd)
	if ('error' in addDirs) return fail(addDirs.error)
	ctx = resolveTrustedProjectContext(bootstrapCtx, cwd)
	const mcpServers = launchMcpServers(
		ctx.config.mcpServers,
		flags.mcpConfigs,
		flags.strictMcpConfig,
		ctx.config.plugins?.disableLaunchSources === true,
		flags.strictConfig,
		bootstrapCtx.launchCwd,
	)
	if ('error' in mcpServers) return fail(mcpServers.error)
	// See exec.ts: nobody can be asked here, so say once that project servers are waiting.
	try {
		const { pending } = pendingProjectMcpServers({ cwd })
		if (pending.length > 0) write({ kind: 'notice', message: pendingServersMessage(pending) })
	} catch {
		// A broken .mcp.json is reported by the load itself.
	}

	// Project command discovery belongs behind the target folder's trust
	// gate, alongside project config and instructions.
	const expansion = expandHeadlessCommand(prompt, {
		cwd,
		builtins: hostCommandNames(),
		...(ctx.config.skills ? { skills: ctx.config.skills } : {}),
	})
	if (expansion.kind === 'refused') {
		return expansion.fixable ? fail(expansion.reason) : refuse(expansion.reason)
	}
	const { prompt: extraSystem, missing } = await loadSkillsContext(
		cwd,
		flags.skills,
		ctx.config.skills,
	)
	if (missing.length > 0) {
		for (const skill of missing) write({ kind: 'error', message: missingSkillMessage(skill) })
		write({ kind: 'done' })
		return EXIT_USAGE
	}
	const finalPrompt = expansion.kind === 'expanded' ? expansion.prompt : prompt

	// Resolve the workspace's central Project for every turn. A session key
	// additionally binds a durable conversation; without one, stdin history
	// remains stateless and no Session record is created.
	let cli: Awaited<ReturnType<typeof openSessions>> | undefined
	let conversationId: SessionId | null = null
	let prior: Message[] = []
	if (!sessionKey && flags.inputFormat === null) {
		const parsed = parsePriorMessages(await readStdin({ deadline: true }))
		if (!parsed.ok) return fail(`invalid stdin history: ${parsed.error}`)
		prior = [...parsed.messages]
	}
	try {
		// Stateless runs use the agent's in-memory session log from the outset;
		// opening an index first would initialize durable state unnecessarily.
		if (sessionKey) {
			cli = await openSessions(cwd)
			conversationId = await resolveConversation(cli, sessionKey)
			prior = await loadConversation(cli, conversationId)
			// `--name`: the host conversation is listed under this name.
			if (flags.name !== null) {
				try {
					await setTitle(cli, conversationId, flags.name)
				} catch (error) {
					cliLogger().warn('could not name the conversation', {
						'exception.message': error instanceof Error ? error.message : String(error),
					})
				}
			}
		}
	} catch (err) {
		if (sessionKey) {
			// Refused, not run stateless.
			//
			// This used to set `cli = null` and fall through to the branch
			// below, which reads prior turns from STDIN — so a caller who named
			// a conversation got a turn answered against a different history,
			// or none, reported as an ordinary success. The default mode already
			// refuses the equivalent, in those words: someone who asked for a
			// specific conversation and got a new one that looks the same finds
			// out several turns later, having already acted on it.
			//
			// It cannot be softened into a warning, because we cannot say what
			// was lost. `resolveConversation` creates the key on first use, so
			// a fresh key legitimately has no prior turns — and the failure is
			// exactly what stopped us finding out which case this is. "Could
			// not look" is not "there was nothing there."
			//
			// In band, like every other failure here, because that is what the
			// host reads. No session has been built at this point in the flow,
			// so there is nothing to close on the way out.
			//
			// Non-zero, which is the correction #321 is about. `resolveConversation`
			// CREATES the key on first use, so this cannot be a key the host got
			// wrong — the only way here is the store itself: an unwritable
			// `.namzu`, a corrupt map file. Nothing the host sends changes that,
			// so a host treating 0 as "render the error and move on" would loop
			// on an environment fault it could have raised to a person. Dropping
			// `--session` is not a fix; it abandons what was asked for.
			return refuse(
				`could not open conversation "${sessionKey}": ${err instanceof Error ? err.message : String(err)}. Nothing ran, because continuing the wrong history is worse than not continuing. Drop --session to run this turn stateless.`,
			)
		}
		return refuse(
			`could not open workspace state: ${err instanceof Error ? err.message : String(err)}. Nothing ran, because generated state could not be bound to this working directory.`,
		)
	}
	// Always NDJSON on stderr, regardless of --log-format/NAMZU_LOG_FORMAT
	// — this is the machine-read channel §6.6 of the logging design
	// describes, and stdout's own protocol is unaffected by anything the
	// operator passes, so stderr here stays that way too. `{ replace:
	// true }`: see `exec.ts`'s identical comment.
	const logging = contextLogging(ctx)
	installCliLogging(jsonLinesSink(process.stderr), logging.level)
	beginStartupRecord('exec', CLI_VERSION)
	const { probeAgentSession, createAgentSession } = await startupTime(
		'exec_setup.agent_import',
		() => import('../tui/agent.js'),
	)
	let probe: Awaited<ReturnType<typeof probeAgentSession>>
	try {
		probe = await probeAgentSession()
	} catch (error) {
		if (!(error instanceof PreferencesError)) throw error
		if (cli) closeSessions(cli)
		write({ kind: 'error', message: error.message })
		write({ kind: 'done' })
		return EXIT_BAD_CONFIG
	}
	let prefs = probe.preferences ?? defaultPrefs(probe.detected)
	if (!prefs) {
		// Nothing detected and nothing configured. `--provider` cannot conjure a
		// credential, so no argument the host changes gets past this line.
		return refuse(
			'no LLM provider available — set a credential (e.g. ANTHROPIC_API_KEY) or run `namzu` to pick one',
		)
	}
	// --provider/--model override the persona's configured provider+model for
	// this turn, so the Namzu tab's picks win over ~/.namzu/preferences.json.
	const launched = applyLaunchFlags(prefs, flags)
	if ('error' in launched) return fail(launched.error)
	prefs = launched
	// The appended instructions, the tool lists and the fallback chain, as the
	// printing mode reads them.
	const run = resolveRunFlags(flags, prefs, bootstrapCtx.launchCwd)
	if ('error' in run) return fail(run.error)
	prefs = run.prefs

	// The operator's rules and mode reach this mode too. They did not:
	// `[permissions]` was compiled for the printing one-shot and never for the streaming one, so a
	// host UI ran with an empty rule list whatever the config said — the same
	// shape as a flag that parses and does nothing, one level larger, and
	// silent in exactly the same way.
	const modeResult = resolvePermissionMode({
		flag: flags.permissionMode,
		skipPermissions: flags.skipPermissions,
		interactive: false,
	})
	if ('error' in modeResult) return fail(modeResult.error)
	const modeRefusal = launchRefusal(modeResult.mode, {
		settings: ctx.config.permissionSettings,
	})
	if (modeRefusal) return fail(modeRefusal)

	warnLegacyMcpPermissionNames(ctx.config.permissions)
	warnBroadAllowRules(undefined, cliLogger())
	const permissions = compilePermissionLayers(
		[...permissionLayersOf(ctx.config), ...run.permissionLayers],
		ctx.config.permissionChecks,
	)
	for (const d of permissions.diagnostics) {
		const where = d.pattern ? `permissions.${d.tool}."${d.pattern}"` : `permissions.${d.tool}`
		// In band, because a host line-scanning stdout has no other channel —
		// and a permission the operator believes is in force must never be
		// dropped without saying so.
		write({ kind: 'error', message: `${where}: ${d.message}` })
	}

	// The resolved `--cwd` is what the agent's tools resolve against, not just
	// where the session store lives — a turn told to work in another checkout
	// has to glob, read and edit files there.
	const gate = buildGate(flags, cwd)
	// `--browser`: the browser tools for this run, behind the same site rules the terminal uses.
	const browserRun =
		flags.browser && !ctx.bare
			? headlessBrowser(ctx.config, permissions.rules, cli?.root)
			: undefined
	for (const message of browserRun?.diagnostics ?? []) write({ kind: 'error', message })
	const buildStartedAt = startupNow()
	const session = await createAgentSession(prefs, probe.detected, {
		cwd,
		...(structuredOutput ? { structuredOutput } : {}),
		monitorTimeoutCapMs: EXEC_BACKGROUND_WAIT_CEILING_MS,
		jobExitsInInbox: true,
		...(cli && conversationId
			? {
					scope: {
						sessionId: conversationId,
						topicId: cli.topicId,
						projectId: cli.projectId,
						tenantId: cli.tenantId,
					},
					stateRoot: cli.root,
					conversationSessions: cli,
				}
			: { sessionId: generateSessionId(), ephemeral: true }),
		rules: browserRun ? browserRun.rules : permissions.rules,
		...(browserRun ? { browser: browserRun.browser } : {}),
		// Teammates, as in `exec`: asked of this run's permission mode and rules, not of a person.
		...(ctx.bare
			? {}
			: {
					teams: unattendedTeams({
						config: () => ctx.config.teams,
						withheld: refusedByName(permissions.rules),
						who: 'This run',
						howToAllow: 'Remove the rule that refuses them to use teammates.',
					}),
				}),
		...(run.appendSystem ? { appendSystem: run.appendSystem } : {}),
		...(run.replaceSystem ? { replaceSystem: run.replaceSystem } : {}),
		...(run.onlyTools ? { onlyTools: run.onlyTools } : {}),
		...(ctx.bare ? { bare: true } : {}),
		// The operator's --gate commands, as a standing condition on the
		// answer. Spread rather than passed as undefined so a turn without
		// gates is byte-identical to the one that shipped before them.
		...(gate ?? {}),
		permissionMode: modeResult.mode,
		// Every key the configuration sets for a session, through the one function
		// the printing mode and the ACP host read them with (the folder gate above
		// is past: the folder is trusted, by the store or by `--trust`).
		...sessionOptionsFromConfig(ctx.config, {
			cwd,
			limitsFromFlags,
			handBackFlag: flags.handBack,
			mcpServers: mcpServers.servers,
			additionalDirectories: addDirs.dirs,
		}),
		// What the person's settings turn on that a host decides: computer use when they turned
		// it on (anything that needs a person is refused at once, nobody is here to answer),
		// browser windows, the image-generation switch. `--bare` is the minimal run: none of it.
		...(ctx.bare ? {} : capabilityOptionsFromConfig(ctx.config, HOSTS.execJson)),
		folderTrusted: true,
		...(ctx.config.model === 'auto' && ctx.config.routing ? { routing: ctx.config.routing } : {}),
	})
	startupSpan('session_build', buildStartedAt)
	startupReady()
	if (!session.hasProvider) {
		await session.close()
		// The one branch here that is genuinely BOTH. `createAgentSession`
		// refuses an id that is not a provider — which `--provider` put there,
		// so the host fixes it — and, with the same result object, a missing
		// credential, a driver package that would not load, a chain that
		// contradicts itself, a client that would not construct. None of those
		// four move for any argument.
		//
		// The session says which, in a field. Deciding it here by reading its
		// `errorHint` would be the message-matching that `exit-codes.ts` exists
		// to prevent, and would make that sentence unrewordable.
		const message = session.errorHint ?? 'agent is not ready'
		return session.errorKind === 'invocation' ? fail(message) : refuse(message)
	}
	if (modeResult.mode === 'classify' && session.autoMode?.available === false) {
		await session.close()
		return fail(session.autoMode.reason ?? 'Auto mode is not available.')
	}
	// A configured tool server that is not here means the turn cannot do what
	// the operator set it up to do, and this command answers a host, not a
	// person who might notice. Refused rather than run short — in band, like
	// every other failure here, because that is what the host reads.
	if (session.mcpFailed.length > 0) {
		const said = session.mcpFailed
			.map((f) => `tool server "${f.name}" is not available: ${f.reason}`)
			.join('; ')
		await session.close()
		// The servers come from `namzu.config.json`, not from the invocation, so
		// there is no argument the host can change to bring one up. The default
		// mode already exits 1 here.
		return refuse(said)
	}

	// "Printed on every launch" has to reach a host UI too, or the one caller
	// with no human watching is the one that never hears it. Its own event
	// kind rather than an `error`: the turn is proceeding, and a host that
	// treats this as a failure would be wrong.
	for (const notice of session.configNotices) {
		write({ kind: 'notice', message: notice })
	}
	const reportedMcpDiscoveries = new Set<string>()
	const reportMcpNotice = (message: string) => {
		if (reportedMcpDiscoveries.has(message)) return
		reportedMcpDiscoveries.add(message)
		write({ kind: 'notice', message })
	}
	const reportMcpDiscoveries = () => {
		for (const server of session.mcpStatus?.().connected ?? session.mcpConnected) {
			for (const warning of server.nameWarnings ?? []) reportMcpNotice(warning)
			const notices = [
				...(server.drift?.added.map((name) => `tool added: ${name}`) ?? []),
				...(server.drift?.removed.map((name) => `tool removed: ${name}`) ?? []),
				...(server.drift?.changed.map((name) => `tool changed; earlier definition held: ${name}`) ??
					[]),
				...(server.refused?.map(
					(item) => `${item.kind} name refused by policy: ${item.name} (${item.reason})`,
				) ?? []),
			]
			for (const detail of notices) reportMcpNotice(`tool server "${server.name}": ${detail}`)
		}
	}
	reportMcpDiscoveries()

	// What this run has to work with, once, before the turn: a host decides what
	// to offer from it without waiting for the first tool call.
	write(initEvent(session, modeResult.mode, cwd, conversationId))

	// For the whole run: a skill the model loads can lose its hooks at any turn.
	session.skillHooks?.subscribe((line) => cliLogger().warn(line))
	// Likewise an agent file whose hooks were set aside when its run started.
	session.agentHooks?.subscribe((line) => cliLogger().warn(line))
	useSkillHooksByName(
		session.skillHooks,
		{ cwd, ...(ctx.config.skills ? { skills: ctx.config.skills } : {}) },
		[...flags.skills, ...(expansion.kind === 'expanded' ? [expansion.name] : [])],
		(line) => cliLogger().warn(line),
	)

	// The shell commands a skill or a command holds run now, while its text loads, under the
	// session's permission rules. Nobody can be asked here, so a command no rule allows fails the
	// load in band, and nothing is sent.
	let loadedPrompt = finalPrompt
	if (expansion.kind === 'expanded' && expansion.shell && session.skillShell) {
		try {
			loadedPrompt = await session.skillShell.expand({
				text: finalPrompt,
				name: expansion.shell.name,
				origin: expansion.shell.origin,
				invokedBy: 'other',
				...(expansion.shell.allowedTools ? { allowedTools: expansion.shell.allowedTools } : {}),
				...(expansion.shell.directory ? { directory: expansion.shell.directory } : {}),
				mode: modeResult.mode,
			})
		} catch (error) {
			await session.close()
			return fail(
				`/${expansion.shell.name} did not load: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}
	const userMessage: Message = {
		role: 'user',
		content: loadedPrompt,
		timestamp: Date.now(),
	} as Message
	const messages: Message[] = [...prior, userMessage]

	let terminalEvent: Extract<AgentEvent, { kind: 'done' }> | undefined
	let budget: Extract<AgentEvent, { kind: 'usage' }>['budget']
	let busy: Extract<AgentEvent, { kind: 'error' }>['turnInProgress']
	// Stopped from outside (SIGTERM, SIGHUP, SIGINT): the conversation's
	// lease is already given back when this runs (`termination.ts`). The host
	// is told in band and last — one `error` of code "terminated", then the
	// stream's one `done` — then the turn is stopped (its tools' processes go
	// with it) and the session closed. Nothing after those two lines is
	// written. What the error says depends on where the signal found the
	// turn: mid-flight it is left interrupted; once the turn has settled (the
	// session still closing, a slow `session_end` hook) it is recorded, and
	// the `done` is the turn's own.
	let stopped = false
	/** Once the turn has settled: the stream's last line, and what a signal then says. */
	let settled: { readonly last: object; readonly state: string } | undefined
	/** The last line has been written; a signal after this writes nothing. */
	let ended = false
	const inConversation = conversationId ? ` in conversation ${conversationId}` : ''
	termination.onTerminate(async (signal) => {
		stopped = true
		if (!ended) {
			ended = true
			try {
				write({
					kind: 'error',
					code: 'terminated',
					message: settled
						? `stopped by ${signal} ${settled.state}`
						: `stopped by ${signal}; the turn was left interrupted${inConversation}. The next run in this conversation closes it if it never reached a checkpoint; otherwise continue it with /resume or \`${drainCommandLine(cli?.root, conversationId ?? '<session>')}\`.`,
				})
				write(
					settled?.last ?? {
						kind: 'done',
						...(conversationId ? { sessionId: conversationId } : {}),
					},
				)
			} catch {
				// The reader is gone (SIGHUP, a closed pipe); there is nobody to tell.
			}
		}
		turnAbort.abort(new TurnCancelled('user'))
		await session.close()
		if (cli) closeSessions(cli)
	})
	let paused: Extract<AgentEvent, { kind: 'paused' }> | undefined
	// The settled conversation, for the reporting turns after the first: a
	// workflow the model started is waited for and reported on before exit.
	let history: readonly Message[] | undefined
	const watch = watchWorkflows(session.workflows)
	const monitorWatch = watchMonitors(session.monitors, {
		ceilingMs: backgroundWaitCeilingMs(),
		onCeiling: (message) => write({ kind: 'notice', message }),
	})
	const turnOptions = {
		signal: turnAbort.signal,
		...(extraSystem ? { extraSystem } : {}),
		...(flags.effort !== null ? { effort: flags.effort } : {}),
		// This host can wait for a background run, so it says so. Nobody is here
		// to review a script: only a session set to run without asking may start one.
		workflowReview: { currentPermissionMode: () => modeResult.mode },
		// The `hypermode` and `refusalFallback` config keys reach a headless turn too.
		...turnOptionsFromConfig(ctx.config),
		onConversationMessages: (settled: readonly Message[]) => {
			history = settled
		},
	}
	// The budgets of the turns before the last one (a workflow's reporting turn
	// comes after the first); the command's total is all of them.
	const earlierBudgets: NonNullable<typeof budget>[] = []
	// The spend limit belongs to the whole command: what the turns before the
	// one running cost is taken off what the next may spend.
	const spendLimitUsd = flags.maxBudgetUsd ?? ctx.config.limits?.costLimitUsd ?? 0
	let closedTurnsUsd = 0
	let openTurnUsd = 0
	const stream = async (
		turn: readonly Message[],
		typedInput?: string,
		limits?: { readonly costLimitUsd: number },
	): Promise<void> => {
		if (budget) earlierBudgets.push(budget)
		budget = undefined
		// Once at most: a turn interrupted before its first checkpoint is closed and
		// this turn starts in its place (see `closeUncheckpointedTurn`).
		for (let closedDead = false; ; ) {
			let retry = false
			let failed: string | undefined
			let done: Extract<AgentEvent, { kind: 'done' }> | undefined
			onTurnStart()
			for await (const event of session.send(turn, {
				...turnOptions,
				...(typedInput !== undefined ? { typedInput } : {}),
				...(limits ? { limits } : {}),
			})) {
				if (stopped || turnAbort.signal.aborted) continue
				const treeCost = 'budget' in event ? event.budget?.treeCost : undefined
				if (treeCost) openTurnUsd = treeCost.totalCost
				else if (event.kind === 'usage') openTurnUsd = event.cost.totalCost
				if ('budget' in event && event.budget) budget = event.budget
				if (event.kind === 'paused') paused = event
				if (event.kind === 'error' && event.turnInProgress) {
					const dead = event.turnInProgress
					if (
						!closedDead &&
						dead.state === 'interrupted' &&
						(await session.closeUncheckpointedTurn?.(dead.activeTurnId as TurnId))
					) {
						closedDead = true
						retry = true
						write({
							kind: 'notice',
							message: `closed turn ${dead.activeTurnId} of conversation ${dead.sessionId}: it was interrupted before its first checkpoint and could not be continued`,
						})
						break
					}
					busy = dead
					writeRun({ ...event, code: 'turn_in_progress' })
				} else if (event.kind === 'done') done = event
				else {
					if (event.kind === 'error') failed = event.message
					writeRun(event)
				}
			}
			if (!retry) {
				if (done) terminalEvent = done
				else if (failed !== undefined && !paused && !busy) {
					terminalEvent = {
						kind: 'done',
						stopReason: 'error',
						...(!structuredOutput ? { text: failed } : {}),
						...(conversationId ? { sessionId: conversationId } : {}),
					}
				}
				return
			}
		}
	}
	try {
		let inputMessages: readonly Message[] = messages
		let typedInput = prompt
		while (true) {
			// Operator input and Namzu's workflow reports remain distinct.
			await stream(
				inputMessages,
				typedInput,
				closedTurnsUsd > 0 && spendLimitUsd > 0
					? { costLimitUsd: spendLimitUsd - closedTurnsUsd }
					: undefined,
			)
			for (
				let rounds = 0;
				(watch || monitorWatch) &&
				!turnAbort.signal.aborted &&
				!paused &&
				!busy &&
				rounds < MAX_REPORT_TURNS;
				rounds += 1
			) {
				const workflowReport = watch
					? await watch.report({
							signal: turnAbort.signal,
							...(ctx.config.limits?.timeoutMs ? { timeoutMs: ctx.config.limits.timeoutMs } : {}),
						})
					: undefined
				const monitorReport = turnAbort.signal.aborted
					? undefined
					: await monitorWatch?.report({ signal: turnAbort.signal })
				if (
					turnAbort.signal.aborted ||
					(workflowReport === undefined && monitorReport === undefined)
				)
					break
				closedTurnsUsd += openTurnUsd
				openTurnUsd = 0
				if (spendLimitUsd > 0 && closedTurnsUsd >= spendLimitUsd) break
				await stream(
					[
						...(history ?? inputMessages),
						...(workflowReport !== undefined ? [reportMessage(workflowReport)] : []),
						...(monitorReport !== undefined
							? [monitorReportMessage(monitorReport, monitorWatch?.lastOrigins)]
							: []),
					],
					undefined,
					spendLimitUsd > 0 ? { costLimitUsd: spendLimitUsd - closedTurnsUsd } : undefined,
				)
			}
			if (!inputs || turnAbort.signal.aborted || paused || busy) break
			reportMcpDiscoveries()
			writeRun({
				...(terminalEvent ?? { kind: 'done' }),
				...(monitorWatch?.outcome ? { backgroundWait: monitorWatch.outcome } : {}),
				...(commandSpend(earlierBudgets, budget, session.workflows)
					? { budget: commandSpend(earlierBudgets, budget, session.workflows) }
					: {}),
			})
			const next = await inputs.next()
			if (next.done) {
				await session.close()
				if (cli) closeSessions(cli)
				watch?.dispose()
				ended = true
				return EXIT_OK
			}
			if (!history)
				throw new Error(
					'streamed input requires settled conversation history before the next prompt',
				)
			closedTurnsUsd += openTurnUsd
			openTurnUsd = 0
			if (spendLimitUsd > 0 && closedTurnsUsd >= spendLimitUsd)
				throw new Error(describeSpendStop(spendLimitUsd))
			terminalEvent = undefined
			typedInput = next.value
			const nextExpansion = expandHeadlessCommand(next.value, {
				cwd,
				builtins: hostCommandNames(),
				...(ctx.config.skills ? { skills: ctx.config.skills } : {}),
			})
			if (nextExpansion.kind === 'refused') throw new Error(nextExpansion.reason)
			// A streamed command holds shell markers like the first one: they run now, under the
			// same rules, and a command that fails ends the stream in band.
			let nextContent = nextExpansion.kind === 'expanded' ? nextExpansion.prompt : next.value
			if (nextExpansion.kind === 'expanded' && nextExpansion.shell && session.skillShell) {
				// The skill's own hooks guard its own commands, so they attach first, as for the first line.
				useSkillHooksByName(
					session.skillHooks,
					{ cwd, ...(ctx.config.skills ? { skills: ctx.config.skills } : {}) },
					[nextExpansion.name],
					(line) => cliLogger().warn(line),
				)
				try {
					nextContent = await session.skillShell.expand({
						text: nextExpansion.prompt,
						name: nextExpansion.shell.name,
						origin: nextExpansion.shell.origin,
						invokedBy: 'other',
						...(nextExpansion.shell.allowedTools
							? { allowedTools: nextExpansion.shell.allowedTools }
							: {}),
						...(nextExpansion.shell.directory ? { directory: nextExpansion.shell.directory } : {}),
						mode: modeResult.mode,
					})
				} catch (error) {
					throw new Error(
						`/${nextExpansion.shell.name} did not load: ${error instanceof Error ? error.message : String(error)}`,
					)
				}
			}
			inputMessages = [
				...history,
				{
					role: 'user',
					content: nextContent,
					timestamp: Date.now(),
				},
			]
		}
		watch?.dispose()
	} catch (err) {
		watch?.dispose()
		// The signal handler closes the session and ends the process.
		if (stopped) return EXIT_OK
		reportMcpDiscoveries()
		const message = err instanceof Error ? err.message : String(err)
		settled = {
			last: { kind: 'done' },
			state: `after the turn failed (${message})${inConversation}.`,
		}
		await session.close()
		if (cli) closeSessions(cli)
		if (turnAbort.signal.aborted) return EXIT_OK
		ended = true
		return fail(message)
	}
	if (stopped) return EXIT_OK
	reportMcpDiscoveries()
	settled = busy
		? {
				// Nothing was begun, so nothing was recorded: the conversation's
				// active turn is still the one it was. Not now, rather than not ever.
				last: { kind: 'done', sessionId: busy.sessionId },
				state: `; no turn was started in conversation ${busy.sessionId}.`,
			}
		: {
				// The kernel appended this turn to the conversation's log as it ran,
				// so a later `history --session <key>` and the next turn's context
				// see it.
				last: {
					...(terminalEvent ?? {
						kind: 'done' as const,
						...(conversationId ? { sessionId: conversationId } : {}),
					}),
					...(monitorWatch?.outcome ? { backgroundWait: monitorWatch.outcome } : {}),
					...(commandSpend(earlierBudgets, budget, session.workflows)
						? { budget: commandSpend(earlierBudgets, budget, session.workflows) }
						: {}),
				},
				state: paused
					? `while the turn was paused: it keeps checkpoint ${paused.checkpointId}${inConversation}. Continue it with /resume or \`${drainCommandLine(cli?.root, conversationId ?? '<session>')}\`, or close it with /abandon in the TUI or \`--abandon\` added to that command.`
					: `after the turn ended; it is recorded${inConversation}, and nothing is left to close.`,
			}
	// A stdio tool server is a child process; a command that returns without
	// closing leaves it running.
	await session.close()
	if (cli) closeSessions(cli)
	// A signal during the close has written the last line already.
	if (stopped) return EXIT_OK
	ended = true
	writeRun(settled.last)
	return busy ? EXIT_TURN_IN_PROGRESS : 0
}
