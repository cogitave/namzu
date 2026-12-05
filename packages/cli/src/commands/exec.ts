/**
 * `namzu exec "<prompt>"` — the headless one-shot. Runs a single prompt
 * through the same agent the TUI uses, for scripts, CI and host UIs.
 *
 * By default it prints the reply to stdout. The prompt comes from the
 * arguments, or from stdin when piped. Status lines go to stderr (info,
 * suppressed by `--quiet`); only the answer hits stdout. With `--json` it
 * streams one JSON event per line instead (`./exec-json.ts`). With
 * `--output-schema <file>` the final answer is bound to that JSON Schema.
 *
 * Non-interactive, so there's no approval prompt — tools auto-run, except that
 * a fetch from a web address is asked about per domain and, with no one to ask,
 * answered by the classifier; the safety gate still hard-denies catastrophic
 * commands. A one-shot is a
 * conversation like any other: its session log is kept under the project in
 * `NAMZU_HOME`, so `--continue` picks it up and `namzu drain` can finish a
 * turn it parked.
 *
 * Options are parsed, not spoken: both modes share one parser
 * (`./exec-flags.js`), because they are the same one-shot differing only in
 * how they print.
 */

import { relative, resolve } from 'node:path'
import { withModelLaunchEnvironment } from '../config/model-environment.js'
import {
	HOSTS,
	capabilityOptionsFromConfig,
	hypermodeRefusal,
	sessionOptionsFromConfig,
	turnOptionsFromConfig,
} from '../config/session-options.js'
import { unattendedTeams } from '../integrations/teams/unattended.js'
import { renderHelpRows } from './action-help.js'

import {
	BOOT_EVENT_NAMES,
	EVENT_NAME_ATTRIBUTE,
	TurnCancelled,
	asSessionId,
	createAssistantMessage,
	generateSessionId,
} from '@namzu/sdk'
import type { Message, StopReason, StructuredOutputConfig, TurnId } from '@namzu/sdk'
import type { AgentEvent } from '../tui/agent.js'
import { execResultSubtype } from './exec-result-subtype.js'

import { pendingProjectMcpServers, takeConfigWarnings } from '../config/load.js'
import { resolveTrustedProjectContext } from '../config/trusted-project-context.js'
import { EXIT_BAD_CONFIG, EXIT_HANDED_BACK, EXIT_UNTRUSTED, EXIT_USAGE } from '../exit-codes.js'
import { pendingServersMessage } from '../integrations/mcp/project-approval.js'
import type { DetectedProvider, Preferences } from '../integrations/providers/index.js'
import { PreferencesError } from '../integrations/providers/preferences.js'
import {
	closeSessions,
	forkConversation,
	openSessions,
	setTitle,
	startConversation,
} from '../integrations/sessions/store.js'
import { busyTurnMessage, drainCommandLine } from '../integrations/sessions/uncheckpointed-turn.js'
import {
	type AttachedSessionExport,
	attachSessionExport,
} from '../integrations/telemetry/session-export.js'
import { holdSessionCheckout } from '../integrations/worktrees/managed.js'
import { cliLogger, contextLogging, createStderrSink, installCliLogging } from '../logging.js'
import { loadOutputSchema } from '../output-schema.js'
import { createFormatter } from '../output/index.js'
import { warnBroadAllowRules } from '../permissions/broad-allow.js'
import { decideHeadlessTrust } from '../permissions/headless-trust.js'
import { launchRefusal } from '../permissions/launch.js'
import { resolvePermissionMode } from '../permissions/mode.js'
import {
	compilePermissionLayers,
	permissionLayersOf,
	warnLegacyMcpPermissionNames,
} from '../permissions/rules.js'
import { resolveProgressNudge } from '../reminders/progress-nudge.js'
import { refusedByLayers } from '../schedule/policy.js'
import { useSkillHooksByName } from '../skills/use-hooks.js'
import {
	beginStartupRecord,
	startupNow,
	startupReady,
	startupSpan,
	startupTime,
} from '../startup-record.js'
import {
	type TerminationHandling,
	type TerminationSignal,
	withTerminationHandling,
} from '../termination.js'
import { REFUSED_HEADLESS_NOTICE, describeModelRefusal } from '../tui/model-refusal.js'
import { handedBackLines } from '../tui/outcome-line.js'
import { hostCommandNames } from '../tui/slashCommands.js'
import { describeTurnInterruption, retryAfterMs } from '../tui/turn-interruption.js'
import { expandHeadlessCommand } from '../user-commands/store.js'
import { CLI_VERSION } from '../version.js'
import { headlessBrowser } from './exec-browser.js'
import {
	ExecFlagUsageError,
	type ExecFlags,
	applyLaunchFlags,
	buildGate,
	launchMcpServers,
	loadSkillsContext,
	missingSkillMessage,
	parseExecFlags,
	resolveAddDirs,
	resolveWorkingDirectory,
	unknownOptionMessage,
} from './exec-flags.js'
import { execJson, writeJsonLine } from './exec-json.js'
import {
	EXEC_BACKGROUND_WAIT_CEILING_MS,
	backgroundWaitCeilingMs,
	monitorReportMessage,
	watchMonitors,
} from './exec-monitors.js'
import { markExecTurnStarted } from './exec-turn.js'
import { MAX_REPORT_TURNS, commandSpend, reportMessage, watchWorkflows } from './exec-workflows.js'
import { duration, pauseWait } from './provider-wait.js'
import { resolveResume } from './resume.js'
import { describeSpendStop, resolveRunFlags } from './run-flags.js'
import { readStdin } from './stdin.js'
import type { CommandDef, CommandHandlerArgs } from './types.js'

/**
 * The prompt, from the arguments and the pipe together.
 *
 * Piped input used to be read only when there was no argument prompt, so
 *
 *     cat notes.txt | namzu exec "summarise this"
 *
 * sent the model three words and silently dropped the file. Nothing reported
 * it: the turn succeeded, and the answer was about nothing. A pipe and a
 * question are the ordinary way to ask about a document, and taking only one
 * of the two is the worst reading of that command.
 *
 * The piped text is fenced in a tag so the model can tell the instruction from
 * the material it is about — without a boundary, a long paste runs into the
 * question and the last line of a file reads as part of the request.
 *
 * Pure so it can be tested without a pipe; the reading happens in the handler.
 */
export function composePrompt(fromArgs: string, piped: string): string {
	const question = fromArgs.trim()
	const material = piped.trim()
	if (!question) return material
	if (!material) return question
	return `${question}\n\n<stdin>\n${material}\n</stdin>`
}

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
 * What `exec` prints on stderr when a termination signal stops it, worded from
 * where the signal found the turn (`termination.ts` has already given the
 * conversation's lease back).
 */
function stoppedBy(
	signal: TerminationSignal,
	sessionId: string,
	phase: 'running' | 'paused' | 'ended' | 'not-started',
	paused: Extract<AgentEvent, { kind: 'paused' }> | null,
	home: string | undefined,
): string {
	switch (phase) {
		case 'running':
			return `stopped by ${signal}: the turn in conversation ${sessionId} was left interrupted — the next run in this conversation closes it if it never reached a checkpoint, or continue it with /resume or \`${drainCommandLine(home, sessionId)}\``
		case 'paused':
			return `stopped by ${signal} while the turn was paused: it keeps checkpoint ${paused?.checkpointId ?? '(unknown)'} in conversation ${sessionId} — continue it with /resume or \`${drainCommandLine(home, sessionId)}\`, or close it with /abandon in the TUI or \`${drainCommandLine(home, sessionId)} --abandon\``
		case 'ended':
			return `stopped by ${signal} after the turn ended; it is recorded in conversation ${sessionId}, and nothing is left to close`
		case 'not-started':
			return `stopped by ${signal}; no turn was started in conversation ${sessionId}`
	}
}

/**
 * `--output-schema <file>`, loaded, or the reason it could not be. Resolved
 * against the directory the command was started in.
 */
function loadExecOutputSchema(
	path: string | null,
	launchCwd = process.cwd(),
): StructuredOutputConfig | { readonly error: string } | undefined {
	if (path === null) return undefined
	const absolute = resolve(launchCwd, path)
	try {
		return loadOutputSchema(absolute)
	} catch (error) {
		return {
			error: `--output-schema ${absolute}: ${error instanceof Error ? error.message : String(error)}`,
		}
	}
}

/** The default mode: print the reply. */
async function execPrint(
	{ ctx: bootstrapCtx }: CommandHandlerArgs,
	termination: TerminationHandling,
	flags: ExecFlags,
	structuredOutput: StructuredOutputConfig | { readonly error: string } | undefined,
	onTurnStart: () => void,
): Promise<number> {
	let ctx = bootstrapCtx
	// The turn's leash: the config file's limits, with a flag overriding each.
	const limitsFromFlags = {
		...(flags.maxIterations !== null ? { maxIterations: flags.maxIterations } : {}),
		...(flags.tokenBudget !== null ? { tokenBudget: flags.tokenBudget } : {}),
		...(flags.maxOutputTokens !== null ? { maxResponseTokens: flags.maxOutputTokens } : {}),
		...(flags.maxBudgetUsd !== null ? { costLimitUsd: flags.maxBudgetUsd } : {}),
	}
	if (flags.unknown.length > 0) {
		// A shell caller learns about a bad argument from `$?`, so this is 64
		// rather than the in-band error event the streaming sibling emits.
		ctx.formatter.error({ message: unknownOptionMessage(flags.unknown) })
		return EXIT_USAGE
	}
	if (structuredOutput && 'error' in structuredOutput) {
		ctx.formatter.error({ message: structuredOutput.error })
		return EXIT_USAGE
	}

	// `--session` keys a host's conversation for `--json`. This mode resumes
	// with --continue or --resume; accepting the key and ignoring it would
	// answer against no history while looking like it answered against one.
	if (flags.forkSession && !flags.continueLast && flags.resume === null) {
		ctx.formatter.error({
			message:
				'--fork-session copies a conversation to carry on in; pass --continue or --resume <id> with it',
		})
		return EXIT_USAGE
	}
	if (flags.session !== null) {
		ctx.formatter.error({
			message:
				'--session binds a host conversation for `exec --json`; this mode resumes with --continue or --resume <id>',
		})
		return EXIT_USAGE
	}
	// `-` on its own means "the prompt is on stdin", the usual spelling for
	// it. Before, it was sent to the model as a one-character question.
	const fromArgs = flags.rest.join(' ').trim() === '-' ? '' : flags.rest.join(' ').trim()
	// With no prompt argument, piped input IS the prompt and is waited for
	// as long as it takes — that is the existing contract for `echo … |
	// namzu exec` and for the `-` sentinel. Alongside a prompt it is extra
	// material, so it gets the first-byte deadline instead: a caller who
	// asked a complete question should never be left waiting on a pipe
	// they did not mean to open.
	//
	// The read starts here, and its quarter second runs from here, as it always
	// has. Whether the command waits for it here depends on what the piped text
	// can change before the turn is sent. It can change which command a
	// leading `/` names, and it is the prompt when there is no argument, so
	// both wait. Otherwise nothing between here and the send looks at it, and
	// the quarter second runs alongside the rest of the startup instead of
	// being added to it.
	const pipedRead = readStdin({ deadline: Boolean(fromArgs) })
	// A read that fails while nothing is waiting on it is reported when it is.
	pipedRead.catch(() => {})
	const pipedAfterStartup = fromArgs !== '' && !fromArgs.startsWith('/')
	const piped = pipedAfterStartup ? '' : await pipedRead
	const prompt = composePrompt(fromArgs, piped)
	if (!prompt) {
		ctx.formatter.error({
			message: 'no prompt — pass it as an argument or pipe it via stdin',
		})
		return 2
	}
	const resolved = resolveWorkingDirectory(flags.cwd)
	if ('error' in resolved) {
		ctx.formatter.error({ message: resolved.error })
		return EXIT_USAGE
	}

	// Before anything is read, run or constructed in that directory. The
	// order is the gate: a check that happens after the session is built has
	// already opened stores and walked the tree it was meant to protect.
	const trust = decideHeadlessTrust({
		cwd: resolved.cwd,
		trustFlag: flags.trust,
	})
	if (!trust.allowed) {
		ctx.formatter.error({ message: trust.message ?? 'folder not trusted' })
		return EXIT_UNTRUSTED
	}
	const cwd = trust.cwd
	const addDirs = resolveAddDirs(flags.addDirs, cwd, bootstrapCtx.launchCwd)
	if ('error' in addDirs) {
		ctx.formatter.error({ message: addDirs.error })
		return EXIT_USAGE
	}
	ctx = resolveTrustedProjectContext(bootstrapCtx, cwd)
	const mcpServers = launchMcpServers(
		ctx.config.mcpServers,
		flags.mcpConfigs,
		flags.strictMcpConfig,
		ctx.config.plugins?.disableLaunchSources === true,
		flags.strictConfig,
		bootstrapCtx.launchCwd,
	)
	if ('error' in mcpServers) {
		ctx.formatter.error({ message: mcpServers.error })
		return EXIT_USAGE
	}
	// A project's shared tool servers start only once the person approved them,
	// and nobody can be asked here: say so once, so a missing server is not a mystery.
	try {
		const { pending } = pendingProjectMcpServers({ cwd })
		if (pending.length > 0) ctx.formatter.info(pendingServersMessage(pending))
	} catch {
		// A broken .mcp.json is reported by the load itself.
	}

	// Project commands are code-like launch authority: discover and expand
	// them only after the target folder has crossed the same trust boundary
	// as its config and instructions.
	const expansion = expandHeadlessCommand(prompt, {
		cwd,
		builtins: hostCommandNames(),
		...(ctx.config.skills ? { skills: ctx.config.skills } : {}),
	})
	if (expansion.kind === 'refused') {
		ctx.formatter.error({ message: expansion.reason })
		return EXIT_USAGE
	}
	const { prompt: extraSystem, missing } = await loadSkillsContext(
		cwd,
		flags.skills,
		ctx.config.skills,
	)
	if (missing.length > 0) {
		for (const skill of missing) ctx.formatter.error({ message: missingSkillMessage(skill) })
		return EXIT_USAGE
	}
	const promptUntilPiped = expansion.kind === 'expanded' ? expansion.prompt : prompt

	// The CLI owns stderr, not the kernel it drives (LOG-05) — a live sink
	// at the level --verbose/--quiet/NAMZU_LOG_LEVEL named, instead of
	// forcing the level to `silent` via `configureLogger`, which threw
	// every diagnostic away regardless of what anyone asked for.
	// `{ replace: true }`: a real invocation calls this once, but this
	// package's own test suite calls a command's handler more than once
	// per process, which a refusing second install would break for
	// reasons that have nothing to do with what those tests are about.
	const logging = contextLogging(ctx)
	installCliLogging(createStderrSink(logging.format), logging.level)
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
		ctx.formatter.error({ message: error.message })
		return EXIT_BAD_CONFIG
	}
	let prefs = probe.preferences ?? defaultPrefs(probe.detected)
	if (!prefs) {
		ctx.formatter.error({
			message:
				'no LLM provider available — set a credential (e.g. ANTHROPIC_API_KEY) or run `namzu` to pick one',
		})
		return 1
	}
	const launched = applyLaunchFlags(prefs, flags)
	if ('error' in launched) {
		ctx.formatter.error({ message: launched.error })
		return EXIT_USAGE
	}
	prefs = launched
	// The appended instructions, the tool lists and the fallback chain: read
	// before anything is opened, so a typo costs nothing.
	const run = resolveRunFlags(flags, prefs, bootstrapCtx.launchCwd)
	if ('error' in run) {
		ctx.formatter.error({ message: run.error })
		return EXIT_USAGE
	}
	prefs = run.prefs

	// A permission the operator wrote and which was silently dropped is the
	// worst outcome available here: they believe a control is in force and it
	// is not. So a bad line is reported and the rest still load.
	const modeResult = resolvePermissionMode({
		flag: flags.permissionMode,
		skipPermissions: flags.skipPermissions,
		// A headless turn has nobody to ask, so `prompt` here would silently
		// become `auto`. Resolving it as `auto` says so instead.
		interactive: false,
	})
	if ('error' in modeResult) {
		ctx.formatter.error({ message: modeResult.error })
		return EXIT_USAGE
	}
	// Bypass is refused where the settings or the root guard forbid it: a flag
	// that cannot be honoured is an error, not a quiet downgrade.
	const modeRefusal = launchRefusal(modeResult.mode, {
		settings: ctx.config.permissionSettings,
	})
	if (modeRefusal) {
		ctx.formatter.error({ message: modeRefusal })
		return EXIT_USAGE
	}

	warnLegacyMcpPermissionNames(ctx.config.permissions)
	warnBroadAllowRules(undefined, cliLogger())
	const permissionTables = [...permissionLayersOf(ctx.config), ...run.permissionLayers]
	const permissions = compilePermissionLayers(permissionTables, ctx.config.permissionChecks)
	// A tool a layer refuses by name is left out of the run: its rules are
	// fixed, and an offered tool that is always refused only invites calls.
	const refusedTools = refusedByLayers(permissionTables)
	for (const d of permissions.diagnostics) {
		const where = d.pattern ? `permissions.${d.tool}."${d.pattern}"` : `permissions.${d.tool}`
		ctx.formatter.error({ message: `${where}: ${d.message}` })
	}

	const gate = buildGate(flags, cwd)
	// Attached BEFORE the session, and its failure is fatal. An operator who
	// configured `telemetry.sessionExport` asked for this turn to be
	// recorded; continuing without it means the turn happens and the record
	// they were counting on does not exist, which is a failure they only
	// discover when they go looking for a session that was never written.
	let sessionExport: AttachedSessionExport | undefined
	if (ctx.config.telemetry?.sessionExport) {
		try {
			sessionExport = await attachSessionExport({
				config: ctx.config.telemetry.sessionExport,
			})
			// Under the same event name the boot narrative used for the
			// boolean. This is the half that names the destination and the
			// redactors, and it is emitted HERE because it describes what
			// actually resolved rather than what was configured.
			cliLogger().info(sessionExport.disclosure, {
				[EVENT_NAME_ATTRIBUTE]: BOOT_EVENT_NAMES.TELEMETRY_STATUS,
				'namzu.telemetry.session_export': true,
			})
		} catch (err) {
			ctx.formatter.error({
				message: err instanceof Error ? err.message : String(err),
			})
			return 1
		}
	}
	const ephemeral = flags.noSessionPersistence
	let sessions: Awaited<ReturnType<typeof openSessions>> | undefined
	try {
		// A fresh transient run must never open a durable conversation store.
		// Resume opens only the source, for reading its history below.
		if (!ephemeral || flags.continueLast || flags.resume !== null) {
			sessions = ephemeral ? await openSessions(cwd, { readOnly: true }) : await openSessions(cwd)
		}
	} catch (error) {
		await sessionExport?.shutdown()
		if (ephemeral && (error as NodeJS.ErrnoException).code === 'ENOENT') {
			ctx.formatter.error({
				message: `no previous conversation in ${cwd} — run without --continue or --resume to start one, or pass --cwd if you meant a different directory`,
			})
			return EXIT_USAGE
		}
		ctx.formatter.error({
			message: `workspace state is unavailable: ${error instanceof Error ? error.message : String(error)}`,
		})
		return 1
	}
	const resume = await resolveResume(
		sessions ?? null,
		{ continueLast: flags.continueLast, sessionId: flags.resume },
		cwd,
	)
	if (resume.kind === 'error') {
		ctx.formatter.error({ message: resume.message })
		if (sessions) closeSessions(sessions)
		await sessionExport?.shutdown()
		return EXIT_USAGE
	}
	// A copy, when asked for or when nothing may be kept: a run that keeps no
	// record must not append to the conversation it picked up.
	let prior: readonly Message[] = resume.kind === 'resumed' ? resume.messages : []
	// A new one-shot is a new conversation: its log starts here, so the turn
	// the kernel records has somewhere to go and `--continue` can find it.
	let sessionId: ReturnType<typeof asSessionId>
	try {
		if (ephemeral) {
			// New log ownership: durable message ids belong to the source journal,
			// not to this run's in-memory log. Never create a durable fork.
			prior = prior.map(({ id: _id, ...message }) => message)
			sessionId = generateSessionId()
			if (sessions) closeSessions(sessions)
			sessions = undefined
		} else if (sessions && resume.kind === 'resumed' && flags.forkSession) {
			const copy = await forkConversation(sessions, asSessionId(resume.sessionId))
			sessionId = copy.id
			prior = copy.messages
		} else if (sessions) {
			sessionId =
				resume.kind === 'resumed'
					? asSessionId(resume.sessionId)
					: await startConversation(sessions)
		} else {
			throw new Error('conversation store is unavailable')
		}
	} catch (error) {
		if (sessions) closeSessions(sessions)
		await sessionExport?.shutdown()
		ctx.formatter.error({
			message: `could not start a conversation: ${error instanceof Error ? error.message : String(error)}`,
		})
		return 1
	}
	// `--name`: the conversation is listed under this name from the start.
	if (flags.name !== null && sessions && !ephemeral) {
		try {
			await setTitle(sessions, sessionId, flags.name)
		} catch (error) {
			cliLogger().warn('could not name the conversation', {
				'exception.message': error instanceof Error ? error.message : String(error),
			})
		}
	}
	const release = async (): Promise<void> => {
		if (sessions) closeSessions(sessions)
	}
	// `--browser`: the browser tools for this run, behind the same site rules the terminal uses.
	const browserRun =
		flags.browser && !ctx.bare
			? headlessBrowser(ctx.config, permissions.rules, sessions?.root)
			: undefined
	for (const message of browserRun?.diagnostics ?? []) ctx.formatter.error({ message })
	const buildStartedAt = startupNow()
	const session = await createAgentSession(prefs, probe.detected, {
		cwd,
		...(structuredOutput ? { structuredOutput } : {}),
		...(sessions
			? {
					scope: {
						sessionId,
						topicId: sessions.topicId,
						projectId: sessions.projectId,
						tenantId: sessions.tenantId,
					},
					stateRoot: sessions.root,
					conversationSessions: sessions,
				}
			: { sessionId, ephemeral: true }),
		monitorTimeoutCapMs: EXEC_BACKGROUND_WAIT_CEILING_MS,
		jobExitsInInbox: true,
		rules: browserRun ? browserRun.rules : permissions.rules,
		...(browserRun ? { browser: browserRun.browser } : {}),
		...(refusedTools.length > 0 ? { withheldTools: refusedTools } : {}),
		// `--teams`, the setting or NAMZU_TEAMS start teammates here too; a teammate's ask is decided by
		// this run's permission mode and rules, as a sub-agent's is, since nobody is here to answer.
		...(ctx.bare
			? {}
			: {
					teams: unattendedTeams({
						config: () => ctx.config.teams,
						withheld: refusedTools,
						who: 'This run',
						howToAllow: 'Remove the rule that refuses them to use teammates.',
					}),
				}),
		...(run.appendSystem ? { appendSystem: run.appendSystem } : {}),
		...(run.replaceSystem ? { replaceSystem: run.replaceSystem } : {}),
		...(run.onlyTools ? { onlyTools: run.onlyTools } : {}),
		...(ctx.bare ? { bare: true } : {}),
		...(sessionExport ? { onSessionEvent: sessionExport.listener } : {}),
		// The operator's --gate commands, as a standing condition on the
		// answer. Spread rather than passed as undefined so a turn without
		// gates is byte-identical to the one that shipped before them.
		...(gate ?? {}),
		permissionMode: modeResult.mode,
		// Run from the user's own terminal, so a page can be opened on their
		// desktop. Never `exec --json`, `drain` or a scheduled run.
		openUrl: true,
		// Every key the configuration sets for a session, through the one function
		// the ACP host reads them with. The folder gate above is past, so the
		// folder is trusted, by the store or by `--trust`.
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
		...(ctx.bare ? {} : capabilityOptionsFromConfig(ctx.config, HOSTS.exec)),
		folderTrusted: true,
		// Nobody is known to watch an exec run: the nudge only with `progressNudge.mode: on`.
		...(() => {
			const nudge = resolveProgressNudge(ctx.config.progressNudge, { watched: false })
			return nudge ? { progressNudge: nudge } : {}
		})(),
	})
	startupSpan('session_build', buildStartedAt)
	startupReady()
	if (!session.hasProvider) {
		await session.close()
		await release()
		await sessionExport?.shutdown()
		ctx.formatter.error({
			message: session.errorHint ?? 'agent is not ready',
		})
		return 1
	}
	// A line a hook gave for the person (a `file_changed` or `cwd_changed` hook's
	// `systemMessage`, a watch that failed, a variable not set): nobody is
	// looking at a transcript here, so it goes to stderr.
	session.hookNotices?.subscribe((line) => ctx.formatter.info(line))
	if (modeResult.mode === 'classify' && session.autoMode?.available === false) {
		await session.close()
		await release()
		await sessionExport?.shutdown()
		ctx.formatter.error({ message: session.autoMode.reason ?? 'Auto mode is not available.' })
		return EXIT_USAGE
	}
	// A configured tool server that is not here means the turn cannot do what
	// the operator set it up to do, and there is nobody watching to notice.
	// The TUI reports and carries on, because a person can read the line and
	// decide; a script has no such reader, so it refuses. Same principle as
	// the permission mode resolving differently when `interactive` is false.
	if (session.mcpFailed.length > 0) {
		for (const f of session.mcpFailed) {
			ctx.formatter.error({
				message: `tool server "${f.name}" is not available: ${f.reason}`,
			})
		}
		await session.close()
		await release()
		await sessionExport?.shutdown()
		return 1
	}
	// "Printed on every launch" has to mean every launch, not every launch of
	// the TUI. A scripted turn under an accepted capability limitation is
	// exactly the case where nobody is watching, so the line has to be in the
	// output the script keeps.
	for (const notice of session.configNotices) {
		ctx.formatter.info(notice)
	}
	for (const s of session.mcpConnected) {
		ctx.formatter.info(`tool server ${s.name} · ${s.toolCount} tools`)
		for (const warning of s.nameWarnings ?? []) ctx.formatter.info(warning)
	}
	ctx.formatter.info(
		`namzu · ${session.providerSummary}${session.modelSummary ? ` · ${session.modelSummary}` : ''}`,
	)
	// The saved `hypermode: true` is dropped while dynamic workflows are off; say why once.
	const hypermodeNote = ctx.config.hypermode === true ? hypermodeRefusal(ctx.config) : undefined
	if (hypermodeNote) ctx.formatter.info(hypermodeNote)
	// stderr like every other status line, so a caller piping the answer is
	// unaffected and a person watching can still tell which instructions the
	// turn is bound by. A script that reads AGENTS.md aloud is not a script
	// whose output changed.
	if (session.instructionFiles.length > 0) {
		ctx.formatter.info(
			`project instructions: ${session.instructionFiles
				.map((p) => relative(cwd, p) || p)
				.join(', ')}`,
		)
	}
	// A setting that was read but not honoured (a repository file asking to loosen
	// the sandbox) is told here too: a headless run has nobody to see it otherwise.
	for (const warning of takeConfigWarnings()) ctx.formatter.info(warning)
	// A refusal that says nothing is indistinguishable from a project that
	// declared nothing, and the two want opposite responses from the reader.
	for (const skip of session.skippedInstructionFiles) {
		ctx.formatter.error({
			message: `skipped ${relative(cwd, skip.path) || skip.path}: ${skip.reason}`,
		})
	}

	// For the whole run: a skill the model loads can lose its hooks at any turn.
	session.skillHooks?.subscribe((line) => ctx.formatter.info(line))
	// Likewise an agent file whose hooks were set aside when its run started.
	session.agentHooks?.subscribe((line) => ctx.formatter.info(line))
	useSkillHooksByName(
		session.skillHooks,
		{ cwd, ...(ctx.config.skills ? { skills: ctx.config.skills } : {}) },
		[...flags.skills, ...(expansion.kind === 'expanded' ? [expansion.name] : [])],
		(line) => ctx.formatter.info(line),
	)

	if (resume.kind === 'resumed') {
		const copied =
			sessionId === resume.sessionId
				? ''
				: ephemeral
					? ' · as a copy that is not kept'
					: ` · carrying on in a copy, ${sessionId}`
		ctx.formatter.info(`resuming ${resume.sessionId} · ${prior.length} messages${copied}`)
	} else if (ephemeral) {
		ctx.formatter.info('this run is not kept')
	}

	let text = ''
	const measured: {
		usage?: Extract<AgentEvent, { kind: 'usage' }>
		budget?: Extract<AgentEvent, { kind: 'done' }>['budget']
		/**
		 * What the command's turns changed and what checked it. A report turn that
		 * follows the work (a workflow's) changes nothing, and must not wipe the
		 * record of the turn that did: the latest turn that changed something or
		 * failed a check stands, else the latest.
		 */
		outcome?: Extract<AgentEvent, { kind: 'done' }>['outcome']
		/** The claim in that same turn's answer that its record contradicts. */
		claimMismatch?: Extract<AgentEvent, { kind: 'done' }>['claimMismatch']
		/** How a goal confirmed by the record ended in the command's turns, when one did. */
		goalEnding?: Extract<AgentEvent, { kind: 'done' }>['goalEnding']
		/** The model handed the task back to a person in the command's turns. */
		handedBack?: Extract<AgentEvent, { kind: 'done' }>['handedBack']
		/** Model calls made by the command's turns, summed. */
		iterations?: number
		/** The failure that ended the command came from the provider. */
		providerFailure?: boolean
	} = {}
	const startedAt = Date.now()
	// The budgets of the turns before the last one: a workflow the model started
	// is reported on in a turn of its own, and the command spent both.
	const earlierBudgets: NonNullable<typeof measured.budget>[] = []
	// Dollars spent by the turns before the one running, and by the one running:
	// the spend limit belongs to the whole command, not to each turn in it.
	let closedTurnsUsd = 0
	let openTurnUsd = 0
	const spendLimitUsd = flags.maxBudgetUsd ?? ctx.config.limits?.costLimitUsd ?? 0
	const spend = () => commandSpend(earlierBudgets, measured.budget, session.workflows)
	const jsonResult = (value: string) => ({
		text: value,
		sessionId: String(sessionId),
		subtype: execResultSubtype({
			stopReason,
			failed: stop.failed !== null,
			paused: stop.paused !== null,
			providerFailure: measured.providerFailure === true,
		}),
		...(measured.iterations !== undefined ? { numTurns: measured.iterations } : {}),
		durationMs: Date.now() - startedAt,
		...(measured.usage
			? {
					usage: {
						totalTokens: measured.usage.totalTokens,
						cost: measured.usage.cost,
					},
				}
			: {}),
		...(spend() ? { budget: spend() } : {}),
		...(measured.outcome ? { outcome: measured.outcome } : {}),
		...(measured.claimMismatch ? { claimMismatch: measured.claimMismatch } : {}),
		...(measured.goalEnding ? { goalEnding: measured.goalEnding } : {}),
		...(measured.handedBack ? { handedBack: measured.handedBack } : {}),
		...(monitorWatch?.outcome ? { backgroundWait: monitorWatch.outcome } : {}),
	})
	let stopReason: StopReason | undefined
	// Written from inside `consume`, so held on an object: a `let` assigned
	// only in a closure is `null` as far as the type checker can see, and
	// every read after the loop would narrow it to `never`.
	const stop: {
		failed: string | null
		paused: Extract<AgentEvent, { kind: 'paused' }> | null
		/** The conversation already had an active turn, so none was begun. */
		busy: boolean
		/** That turn, when `busy`. */
		busyTurn: { sessionId: string; state: string; activeTurnId: string } | null
	} = {
		failed: null,
		paused: null,
		busy: false,
		busyTurn: null,
	}
	// Stopped from outside (SIGTERM, SIGHUP, Ctrl+C): the conversation's
	// lease is already given back when this runs (`termination.ts`). Stop the
	// turn, so its tools' processes go with it, and release what the session
	// holds. What the operator is told depends on where the signal found the
	// turn: mid-flight it is left interrupted; waiting out a provider pause it
	// keeps its checkpoint; after it settled (the session still closing, a
	// slow `session_end` hook) it is recorded, and there is nothing to close.
	const turnAbort = new AbortController()
	let stopped = false
	let phase: 'running' | 'paused' | 'ended' | 'not-started' = 'running'
	const afterPhase = (): void => {
		phase = stop.busy ? 'not-started' : stop.paused ? 'paused' : 'ended'
	}
	termination.onTerminate(async (signal) => {
		stopped = true
		ctx.formatter.error({
			message: ephemeral
				? `stopped by ${signal}; this run is not kept`
				: stoppedBy(signal, sessionId, phase, stop.paused, sessions?.root),
		})
		turnAbort.abort(new TurnCancelled('user'))
		await session.close()
		await release()
		await sessionExport?.shutdown()
	})
	let pendingFallbackLine: string | undefined
	const consume = async (stream: AsyncIterable<AgentEvent>): Promise<void> => {
		stop.failed = null
		stop.paused = null
		let refusalExplanation: string | undefined
		for await (const event of stream) {
			const treeCost = 'budget' in event ? event.budget?.treeCost : undefined
			if (treeCost) openTurnUsd = treeCost.totalCost
			if (event.kind === 'delta') text += event.text
			else if (event.kind === 'tool-start')
				ctx.formatter.info(`Tool: ${event.toolName} ${event.summary}`)
			// stderr, like every other status line, so it reaches a person
			// watching without contaminating the answer a caller piped.
			else if (event.kind === 'context') ctx.formatter.info(event.text)
			// Which model took over, on stderr with the other status lines.
			else if (event.kind === 'provider-fallback') ctx.formatter.info(event.text)
			// A model that declined, and the model that answered in its place. The
			// hand-over is said once the other model has answered, not before: if
			// it declined too, the final `refused` stop below says so instead.
			else if (event.kind === 'model-refusal' && event.outcome === 'fallback')
				pendingFallbackLine = describeModelRefusal(event)
			else if (event.kind === 'model-refusal' && event.outcome === 'retry')
				ctx.formatter.info(describeModelRefusal(event))
			else if (event.kind === 'model-refusal' && event.outcome === 'declined')
				refusalExplanation = event.explanation
			else if (event.kind === 'error' || event.kind === 'paused') {
				if (event.budget) measured.budget = event.budget
				measured.providerFailure = event.providerError !== undefined
				stop.failed = describeTurnInterruption(event)
				if (event.kind === 'error' && event.turnInProgress) {
					stop.busy = true
					stop.busyTurn = event.turnInProgress
					stop.failed = busyTurnMessage(event.turnInProgress, sessions?.root)
				}
				if (event.kind === 'paused') stop.paused = event
			} else if (event.kind === 'usage') {
				measured.usage = event
				openTurnUsd = (treeCost ?? event.cost).totalCost
				if (event.budget) measured.budget = event.budget
			} else if (event.kind === 'done') {
				// Deltas include preliminary and rejected answers. Settlement
				// supplies the final result after review and output guardrails;
				// an explicit empty result must also replace earlier text.
				if (event.text !== undefined) text = event.text
				if (event.stopReason === 'refused' && refusalExplanation?.trim()) text = refusalExplanation
				stopReason = event.stopReason
				if (event.iterations !== undefined)
					measured.iterations = (measured.iterations ?? 0) + event.iterations
				if (event.budget) measured.budget = event.budget
				if (event.goalEnding) measured.goalEnding = event.goalEnding
				if (event.handedBack) measured.handedBack = event.handedBack
				if (event.outcome && (event.outcome.verdict !== 'unchanged' || !measured.outcome)) {
					measured.outcome = event.outcome
					if (event.claimMismatch) measured.claimMismatch = event.claimMismatch
					else delete measured.claimMismatch
				}
				if (pendingFallbackLine !== undefined) {
					if (event.stopReason !== 'refused' && event.stopReason !== 'cancelled')
						ctx.formatter.info(pendingFallbackLine)
					pendingFallbackLine = undefined
				}
			}
		}
	}
	// The piped text, if it was left to the end of the startup (see where it is
	// read): appended to the question exactly as it would have been before.
	// The shell commands a skill or a command holds run now, while its text loads, under the
	// session's permission rules: nobody can be asked here, so a command no rule allows fails
	// the load, and nothing is sent.
	let loadedPrompt = promptUntilPiped
	if (expansion.kind === 'expanded' && expansion.shell && session.skillShell) {
		try {
			loadedPrompt = await session.skillShell.expand({
				text: promptUntilPiped,
				name: expansion.shell.name,
				origin: expansion.shell.origin,
				invokedBy: 'other',
				...(expansion.shell.allowedTools ? { allowedTools: expansion.shell.allowedTools } : {}),
				...(expansion.shell.directory ? { directory: expansion.shell.directory } : {}),
				mode: modeResult.mode,
				signal: turnAbort.signal,
			})
		} catch (error) {
			ctx.formatter.error({
				message: `/${expansion.shell.name} did not load: ${error instanceof Error ? error.message : String(error)}`,
			})
			await session.close()
			return 1
		}
	}
	const finalPrompt = pipedAfterStartup ? composePrompt(fromArgs, await pipedRead) : loadedPrompt
	const firstMessage: Message = { role: 'user', content: finalPrompt, timestamp: Date.now() }
	// The settled conversation, for the turns that follow the first: a workflow
	// the model started is reported on in a turn of its own.
	let history: readonly Message[] | undefined
	const watch = watchWorkflows(session.workflows)
	const monitorWatch = watchMonitors(session.monitors, {
		ceilingMs: backgroundWaitCeilingMs(),
		onCeiling: (line) => ctx.formatter.info(line),
	})
	/** Auto mode got no verdict three times in a row and the kernel ended the turn. */
	let autoModeStopped = false
	const turnOptions = {
		signal: turnAbort.signal,
		...(extraSystem ? { extraSystem } : {}),
		...(flags.effort !== null ? { effort: flags.effort } : {}),
		// This host can wait for a background run, so it says so: without it the
		// model is not offered the tool. Nobody is here to review a script, so
		// only a session set to run without asking may start one.
		workflowReview: { currentPermissionMode: () => modeResult.mode },
		// The `hypermode` and `refusalFallback` config keys reach a headless turn too.
		...turnOptionsFromConfig(ctx.config),
		onConversationMessages: (messages: readonly Message[]) => {
			history = messages
		},
		// With nobody to ask, a run of blocks already ends the turn with its
		// reason; a run of answers with no verdict is said here.
		onAutoModeLimit: (event: { readonly limit: string }) => {
			if (event.limit === 'unavailable') autoModeStopped = true
		},
	}
	// Only the first turn carries words the person typed; the report turns after a
	// workflow or monitor are written by Namzu and can never set a token target.
	const startFirstTurn = () =>
		consume(
			session.send([...prior, firstMessage], {
				...turnOptions,
				typedInput: expansion.kind === 'expanded' ? prompt : finalPrompt,
			}),
		)
	onTurnStart()
	await startFirstTurn()
	// The conversation's last turn was interrupted before its first checkpoint
	// (a Ctrl+C in the first seconds, a crash): nothing can continue it and nobody
	// else will close it, so it is closed here, as the terminal's next prompt does,
	// and this turn starts in its place. A turn that has a checkpoint is not touched.
	const dead = stop.busyTurn
	if (
		!stopped &&
		dead?.state === 'interrupted' &&
		(await session.closeUncheckpointedTurn?.(dead.activeTurnId as TurnId))
	) {
		ctx.formatter.info(
			`closed turn ${dead.activeTurnId} of conversation ${dead.sessionId}: it was interrupted before its first checkpoint and could not be continued`,
		)
		stop.failed = null
		stop.busy = false
		stop.busyTurn = null
		await startFirstTurn()
	}
	afterPhase()

	// A provider pause is answered by waiting, when the caller gave time to
	// wait with. The kernel kept a checkpoint; the turn resumes from it in
	// this process, with its own context, rather than being re-prompted from
	// notes by a wrapper that saw exit 75. A pause with no provider behind
	// it is not waited on: that is a turn parked on something else.
	const waitBudgetMs = flags.waitForProviderMs ?? ctx.config.limits?.waitForProviderMs ?? 0
	let waits = 0
	let waitedMs = 0
	while (
		!stopped &&
		stop.paused &&
		waitBudgetMs > 0 &&
		(stop.paused.providerError || stop.paused.failure)
	) {
		const paused = stop.paused
		const asked = retryAfterMs(paused)
		const decision = pauseWait({
			waited: waits,
			...(asked !== undefined ? { retryAfterMs: asked } : {}),
			waitedMs,
			budgetMs: waitBudgetMs,
		})
		if (decision.kind === 'stop') {
			stop.failed = `${stop.failed}\nNot resumed: ${decision.reason}.`
			break
		}
		waits += 1
		ctx.formatter.info(
			`provider paused the turn: waiting ${duration(decision.delayMs)}, then resuming from ${paused.checkpointId} (wait ${waits}, ${duration(waitedMs)} of ${duration(waitBudgetMs)} spent)`,
		)
		await new Promise<void>((resolve) => setTimeout(resolve, decision.delayMs))
		// A signal during the wait: the process is on its way out, and the
		// turn keeps its checkpoint for whoever resumes it next.
		if (stopped) break
		waitedMs += decision.delayMs
		phase = 'running'
		await consume(
			session.resumePaused({
				turnId: paused.turnId,
				checkpointId: paused.checkpointId,
				signal: turnAbort.signal,
			}),
		)
		afterPhase()
	}
	// Workflows the model started: wait for them (their own limits bound the
	// wait, and the turn limit when one is set), hand the model the one message
	// about how they ended, and let it report before the process exits. The
	// printed answer is then the report's.
	for (
		let rounds = 0;
		(watch || monitorWatch) &&
		!stopped &&
		!stop.failed &&
		!stop.paused &&
		!stop.busy &&
		rounds < MAX_REPORT_TURNS;
		rounds += 1
	) {
		const workflowReport = watch
			? await watch.report({
					signal: turnAbort.signal,
					...(ctx.config.limits?.timeoutMs ? { timeoutMs: ctx.config.limits.timeoutMs } : {}),
				})
			: undefined
		// A monitor that spoke while the workflows were awaited is told with them.
		const monitorReport = stopped
			? undefined
			: await monitorWatch?.report({ signal: turnAbort.signal })
		if (stopped || (workflowReport === undefined && monitorReport === undefined)) break
		closedTurnsUsd += openTurnUsd
		openTurnUsd = 0
		if (spendLimitUsd > 0 && closedTurnsUsd >= spendLimitUsd) {
			stopReason = 'cost_limit'
			break
		}
		ctx.formatter.info(
			workflowReport !== undefined
				? 'workflow finished: the model is reporting on it'
				: 'a monitor reported: the model is responding to it',
		)
		phase = 'running'
		const before = text
		text = ''
		if (measured.budget) earlierBudgets.push(measured.budget)
		measured.budget = undefined
		await consume(
			session.send(
				[
					...(history ?? [...prior, firstMessage, createAssistantMessage(before)]),
					...(workflowReport !== undefined ? [reportMessage(workflowReport)] : []),
					...(monitorReport !== undefined
						? [monitorReportMessage(monitorReport, monitorWatch?.lastOrigins)]
						: []),
				],
				spendLimitUsd > 0
					? { ...turnOptions, limits: { costLimitUsd: spendLimitUsd - closedTurnsUsd } }
					: turnOptions,
			),
		)
		if (text.trim().length === 0) text = before
		afterPhase()
	}
	watch?.dispose()
	// The signal handler closes the session and ends the process.
	if (stopped) return 1
	const failed = stop.failed
	// 75 (EX_TEMPFAIL) for both: a provider pause kept a checkpoint, and a
	// conversation busy with another turn refused to start one. Either way
	// running again later is the remedy, not a different invocation.
	const paused = stop.paused !== null || stop.busy

	// Every exit below this point releases the session first. A stdio tool
	// server is a child process, and an `exec` that returns without closing
	// leaves it behind.
	await session.close()
	await release()
	// Drained with the session, not at process exit: a buffering sink that
	// only flushed on `beforeExit` loses its tail whenever the CLI is
	// interrupted, which is exactly the turn somebody wanted the record of.
	await sessionExport?.shutdown()

	const spent = spend()
	if (spent) {
		ctx.formatter.info(`Tokens: ${spent.ownTokens} own · ${spent.treeTokens} including descendants`)
	}

	if (failed) {
		// Keep any partial answer. Structured callers also need the session ID
		// and subtype when the turn produced no text.
		const partial = text.trim()
		if (ctx.formatter.name !== 'text') {
			ctx.formatter.print(jsonResult(partial))
		} else if (partial) {
			ctx.formatter.print(partial)
		}
		ctx.formatter.error({
			message: `${failed}${partial ? ' — the output above is partial' : ''}`,
		})
		// A pause is not a failure: the provider said "not now" (a rate
		// limit, an outage) and the kernel kept a checkpoint. A wrapper that
		// re-runs on 1 would hammer a limited provider and give up on a
		// finished-looking failure alike; 75 (EX_TEMPFAIL, the sysexits
		// convention for "try again later") lets it back off instead.
		return paused ? 75 : 1
	}

	// The text prints either way. Partial output is real output, and a
	// caller who piped it wants what there is — but `$?` has to be able to
	// tell them it is partial, which it could not: `turn_failed` is emitted
	// only from the throw path, so a turn stopped by its token budget, its
	// timeout, its iteration cap, a cancellation, or a blocking output
	// guardrail all arrived as `turn_completed` and exited 0. Measured: a
	// `max_iterations` stop reports `status: 'completed'`. The sharp case is
	// the guardrail — a REFUSED answer exited 0 with empty text, so
	// `namzu exec … > out.txt && deploy` proceeded on the empty file.
	ctx.formatter.print(ctx.formatter.name === 'text' ? text.trim() : jsonResult(text.trim()))
	// The model handed the task back: what it says and what it needs go to stderr
	// in the kernel's words and the model's, and the exit status says so (3).
	if (measured.handedBack) {
		const handed = handedBackLines(measured.handedBack)
		if (handed) {
			ctx.formatter.info(handed.line)
			for (const line of handed.model) ctx.formatter.info(line)
		}
		return EXIT_HANDED_BACK
	}
	if (stopReason && stopReason !== 'end_turn') {
		const partial = text.trim() ? ' — the output above is partial' : ''
		ctx.formatter.error({
			message:
				stopReason === 'cost_limit'
					? `${describeSpendStop(spendLimitUsd)}${partial}`
					: stopReason === 'refused'
						? `${REFUSED_HEADLESS_NOTICE}${partial}`
						: autoModeStopped && stopReason === 'cancelled'
							? `${AUTO_MODE_STOPPED_HEADLESS_NOTICE}${partial}`
							: `turn did not finish normally: ${stopReason}${partial}`,
		})
		return 1
	}
	return 0
}

/** Said when auto mode could not get a verdict three times in a row and the turn stopped. */
export const AUTO_MODE_STOPPED_HEADLESS_NOTICE =
	'auto mode could not get a safety decision three times in a row, so nothing more was run and the turn stopped'

function withExecStdout(
	run: (
		args: CommandHandlerArgs,
		termination: TerminationHandling,
		turnAbort: AbortController,
	) => Promise<number>,
): CommandDef['handler'] {
	return withTerminationHandling<CommandHandlerArgs>(async (args, termination) => {
		const stdout = process.stdout
		const turnAbort = new AbortController()
		let readerClosed = false
		const onError = (error: NodeJS.ErrnoException): void => {
			if (error.code !== 'EPIPE') throw error
			readerClosed = true
			turnAbort.abort(new TurnCancelled('user'))
		}
		stdout.on('error', onError)
		try {
			const code = await run(args, termination, turnAbort)
			// A final write may still be queued, especially the buffered text reply.
			// Keep the listener until pending writes and their error events settle.
			if (stdout.writable && stdout.writableLength > 0) {
				await new Promise<void>((resolve) => stdout.write('', () => resolve()))
			}
			await new Promise<void>((resolve) => process.nextTick(resolve))
			return readerClosed ? 0 : code
		} finally {
			stdout.off('error', onError)
		}
	})
}

function renderExecHelp(): string {
	return [
		'Usage: namzu exec [options] <prompt...>',
		'       echo "<prompt>" | namzu exec',
		'       cat file.txt | namzu exec "summarise this"',
		'       namzu exec --json [--session <id>] <prompt...>',
		'',
		'Run a single prompt headlessly. Everything that is not an option is the',
		'prompt.',
		'',
		'By default the reply is printed on stdout and status lines go to stderr.',
		'Piped input is used too, not discarded: with no prompt argument it IS',
		'the prompt, and alongside one it is appended as material the question',
		'is about. In text and final-result modes, `namzu exec -` reads the prompt',
		'from stdin explicitly. For --json, use --input-format text without a prompt.',
		'',
		'Options:',
		...renderHelpRows([
			['-w, --worktree [name]', 'Run in a managed Git worktree (name generated if omitted)'],
			['--json', 'Stream one JSON event per line instead of the reply'],
			[
				'--print, -p',
				'Explicit headless print mode (exec is already headless);\n`namzu -p "<prompt>"` runs this command',
			],
			['--output-format <f>', 'text | json (final result) | stream-json (same as --json)'],
			[
				'--input-format <f>',
				'text | stream-json; explicit text stdin is prompt material.\nstream-json requires streaming output; one native user\nmessage per line: {"role":"user","content":"..."}.\nEach line starts a turn as it arrives, before stdin EOF.\nNo prompt arguments; each turn ends with done.',
			],
			[
				'--output-schema <f>',
				'Bind the final answer to the JSON Schema in file f,\nusing the provider’s native structured output',
			],
			[
				'--mcp-config <f>',
				'Add the tool servers in file f (or inline JSON) for this run;\nrepeatable',
			],
			['--strict-config', 'Fail on unknown or invalid settings in the files read'],
			['--ignore-user-config', 'Skip the user config.yaml and keep project settings'],
			['--strict-mcp-config', 'Use only the servers from --mcp-config, none configured'],
			['--name, -n <name>', 'Name the conversation this run is kept in'],
			['--system-prompt <text|@file>', 'Replace Namzu’s own system prompt text for this run'],
			[
				'--tools <list>',
				'Offer only these tools to the model: "" none, "default" all,\nelse names such as "read edit bash"',
			],
			[
				'--bare',
				'Minimal run: no hooks, plugins, project instruction files,\nsaved memory notes, learning, code index or update check',
			],
			['--settings <f|json>', 'Add a settings layer above your files (repeatable)'],
			['--debug-file <path>', 'Write every log record, debug level included, to this file'],
			['--cwd <path>', 'Directory the agent works in (default: this one)'],
			[
				'--add-dir <path>',
				'Another folder the file tools may reach this run; repeatable.\nIt must exist and be a folder; permissions still apply in it',
			],
			['--provider <id>', 'Provider to answer with'],
			['--model <id>', 'Model to answer with'],
			['--account <label>', 'Account to run under: a label from /auth, or provider:label'],
			['--skills <a,b,c>', 'Load these skills as context for the turn'],
			['--continue, -c', 'Resume the most recent conversation here'],
			['--resume, -r <id>', 'Resume that conversation, and no other'],
			[
				'--fork-session',
				'With --continue or --resume: carry on in a copy, leaving\nthe original as it was',
			],
			[
				'--hand-back',
				'Let the model hand the task back to a person when it cannot be\ndone as specified (config: handBack.enabled). The command then\nexits 3, and the result carries a handedBack key with --output-format json',
			],
			[
				'--browser',
				'Offer the browser tools in this run (off otherwise: the saved browser\nsetting is for the terminal app and Desktop). Nobody is at the window:\nit runs headless where it can, a sign-in page is not put to anyone, and a\nsite the rules would ask about is refused',
			],
			[
				'--no-session-persistence',
				'Keep no record of this run; a resumed conversation is\nworked on in memory and the original is not written to.\nWith --json: explicit stateless mode; refuses --session',
			],
			['--session <id>', 'With --json: bind the turn to the host conversation\nkeyed by this id'],
			['--gate <command>', 'Verify proposed answers with this command; repeatable'],
			['--gate-retries <n>', 'Retries after a failed gate (default 3, 0 disables retries)'],
			['--max-iterations <n>', 'Main-loop iteration limit (default 50; 0 unlimited)'],
			['--token-budget <n>', 'Tree token limit (default unlimited; 0 removes a configured cap)'],
			[
				'--max-output-tokens <n> Per-call output allowance, including reasoning; overrides',
				'NAMZU_MAX_OUTPUT_TOKENS and limits.maxResponseTokens',
			],
			[
				'--append-system-prompt <text|@file>',
				'Add standing instructions for this run; @file reads them\nfrom a file. They go after the cached part of the prompt.',
			],
			[
				'--max-budget-usd <n>',
				'Stop when the priced spend reaches n dollars (checked between\nmodel calls; each delegated agent is held to n on its own,\nso total spend can be higher; config: limits.costLimitUsd)',
			],
			[
				'--allowed-tools <list>',
				'Allow these tools without asking, e.g. "edit bash(git status*)";\nrepeatable. A deny rule still wins.',
			],
			['--disallowed-tools <list>', 'Refuse these tools, e.g. "bash(rm *)"; repeatable'],
			[
				'--fallback-model <provider/model[,…]>',
				'Models to fall over to, in order, when the first cannot\nanswer; replaces the saved fallbacks for this run',
			],
			['--effort <level>', 'Explicit reasoning effort (supported levels depend on the model)'],
			[
				'--wait-for-provider <d>',
				'Wait out provider pauses (a rate limit, an outage)\nfor up to this long in total — 90s, 30m, 2h — resuming\nfrom the checkpoint each time (default: none; exit 75)',
			],
			[
				'--permission-mode <m> prompt | accept-edits | auto | strict | plan —',
				'what happens to a call no [permissions] rule\ndecided (default: auto)',
			],
			['--trust', 'Accept this folder for THIS turn'],
			['--', 'End of options; the rest is the prompt verbatim'],
		]),
		'',
		'A folder has to be trusted before namzu will work in it, because namzu',
		'reads its files, runs commands in it and executes its code. Run `namzu`',
		'here once and accept the prompt to trust it permanently, or pass --trust',
		'to accept it for one turn. --trust does not remember; that is the point.',
		'',
		'--dangerously-skip-permissions does NOT imply --trust: one is about which tools may run inside a',
		'folder, the other about the folder.',
		'',
		'By default tools run without asking, because there is nobody to ask, and',
		'the safety gate still refuses catastrophic commands. Use --permission-mode',
		'strict for an unattended turn that must refuse anything no rule allowed.',
		'',
		'A mode only decides calls no rule decided: it can never reopen a deny.',
		'',
		'--gate checks proposed answers with operator-supplied commands. Every',
		'command must complete successfully; a failure returns diagnostics to the',
		'model for correction. Repeat the flag to check several commands in order.',
		'Budget exhaustion or cancellation may stop a turn before verification.',
		'',
		'A failed gate may skip a retry when its Git change detector is unchanged.',
		'The attempt still counts. Exhausted review attempts stop the turn with',
		'answer_rejected and a non-zero exit.',
		'',
		'The working directory’s AGENTS.md files — that directory and every one up',
		'to the repository root — are loaded as standing instructions for the turn,',
		'and the ones that were loaded are named on stderr.',
		'',
		'--continue and --resume refuse when the conversation cannot be reopened,',
		'and say why. Neither ever falls back to starting a new one: leave both',
		'out if that is what you want.',
		'',
		'Needs a provider. Set a credential in the environment, or run namzu',
		'once to pick one interactively.',
		'',
		'A turn interrupted before its first checkpoint (Ctrl+C in the first seconds,',
		'a crash) cannot be continued: the next --continue, --resume or exec -r in',
		'that conversation closes it with a one-line notice and starts the new turn.',
		'',
		'A turn the provider pauses keeps a checkpoint. Without --wait-for-provider',
		'it exits 75 at once and a wrapper decides when to try again; with it, the',
		'turn waits the provider’s own delay when it named one (otherwise a minute,',
		'doubling, at most fifteen) and resumes from the checkpoint in this process,',
		'until the budget is spent. The `limits.waitForProviderMs` config key sets',
		'the same budget for every turn in the folder.',
		'',
		'Exit codes: 0 on a reply, 1 on a failed or unfinished turn, 2 when no',
		'prompt was supplied, 64 when an argument is wrong, 75 when the provider',
		'paused the turn (a rate limit or an outage) and a checkpoint was kept —',
		'wait, then try again — or when the conversation already has an active',
		'turn (a paused one, or an interrupted one that reached a checkpoint:',
		'finish it with `namzu drain --store <home> --session <id>`, or close it',
		'with `--abandon` added or /abandon in the TUI), and 77 when the folder has not been trusted and',
		'nothing was done.',
		'',
		'With --json:',
		'',
		'Each line is one event as the turn unfolds — text deltas, tool starts and',
		'ends, usage, then a terminal done event. done.text is the settled answer;',
		'earlier deltas may include progress or answers later rejected by',
		'verification. History is bound with --session <id>; --continue, --resume',
		'and --wait-for-provider are refused. Without --session, optional stdin',
		'must be one complete JSON Message[]; invalid or provider-incomplete tool',
		'history is refused before a turn.',
		'',
		'Every failure is an event on stdout. The exit code says whether YOU can',
		'do anything about it: 0 when changing what you send would reach the turn',
		'(a wrong option, no prompt, a bad --cwd) and when a turn started and',
		'failed; 1 when it would not (no provider, a tool server that is not',
		'there, a conversation that cannot be opened); 75 when the --session',
		'conversation already has an active turn (a paused one, or an interrupted',
		'one that reached a checkpoint: finish it with `namzu drain --store <home>',
		'--session <id>`; one interrupted before its first checkpoint is closed for',
		'you and the new turn starts), and the error event carries code "turn_in_progress"; 77',
		'when the folder has not been trusted, which only a person can change.',
		'Missing flag values, invalid --gate-retries and a lone - exit 64.',
	].join('\n')
}

export const execCommand: CommandDef = {
	name: 'exec',
	description: 'Run a single prompt headlessly: print the reply, or stream events with --json',
	passThrough: true,
	get help() {
		return renderExecHelp()
	},
	handler: withExecStdout(async (args, termination, turnAbort) => {
		let flags: ExecFlags
		try {
			flags = withModelLaunchEnvironment(parseExecFlags(args.rawArgs))
		} catch (error) {
			// A value the parser refuses (`--max-budget-usd lots`) is a wrong
			// argument, not a fault in Namzu: said in a sentence, with the code a
			// wrong argument has in each mode, instead of a crash report.
			const message = error instanceof Error ? error.message : String(error)
			if (
				args.rawArgs.includes('--json') ||
				args.rawArgs.includes('--output-format=stream-json') ||
				args.rawArgs.some(
					(arg, index) => arg === '--output-format' && args.rawArgs[index + 1] === 'stream-json',
				)
			) {
				writeJsonLine({ kind: 'error', message })
				writeJsonLine({ kind: 'done' })
				return error instanceof ExecFlagUsageError ? EXIT_USAGE : 0
			}
			args.ctx.formatter.error({ message })
			return EXIT_USAGE
		}
		if (flags.json && flags.rest.length === 1 && flags.rest[0] === '-') {
			writeJsonLine({
				kind: 'error',
				message:
					'exec --json does not take a lone -; use --input-format text without a prompt to read stdin.',
			})
			writeJsonLine({ kind: 'done' })
			return EXIT_USAGE
		}
		const structuredOutput = loadExecOutputSchema(flags.outputSchema, args.ctx.launchCwd)
		const formatted =
			flags.outputFormat === 'text' || flags.outputFormat === 'json'
				? {
						...args,
						ctx: {
							...args.ctx,
							formatter: createFormatter(flags.outputFormat, {
								// The same switch the plain formatter was built with
								// (`-q`, NAMZU_QUIET, the config key), not the log level:
								// `-q` lowers the level to `warn`, never to `silent`.
								quiet:
									args.ctx.config.quiet === true || contextLogging(args.ctx).level === 'silent',
							}),
						},
					}
				: args
		// A one-shot run started inside a managed checkout says so too, for as long
		// as the run lasts: `exec` works in that folder without a screen, and a
		// removal asked for from another process would otherwise delete it around
		// this wait. Asked of the folder the turn works in, not the one this
		// process happens to sit in — `--cwd` is what moves it.
		const workingDirectory = resolveWorkingDirectory(flags.cwd)
		// A transient run keeps no session, and opening the holding state opens
		// the project's durable store: it never takes a holding. That is the one
		// run a removal asked for elsewhere may still delete the folder around.
		const transient = flags.noSessionPersistence || (flags.json && flags.session === null)
		const heldCheckout =
			transient || 'error' in workingDirectory
				? undefined
				: await holdSessionCheckout(workingDirectory.cwd, `session:${process.pid}`).catch(
						() => undefined,
					)
		// The dispatch is awaited inside the block, not returned from it: leaving
		// the block is what runs the `finally` below, and `return execPrint(...)`
		// leaves it as soon as the call hands back a promise — the holding would be
		// dropped again at the run's first await, which is the opposite of holding
		// it for as long as the run lasts.
		try {
			const onTurnStart = () => markExecTurnStarted(args.ctx)
			return flags.json
				? await execJson(formatted, termination, flags, structuredOutput, turnAbort, onTurnStart)
				: await execPrint(formatted, termination, flags, structuredOutput, onTurnStart)
		} finally {
			if (heldCheckout) await heldCheckout().catch(() => undefined)
		}
	}),
}
