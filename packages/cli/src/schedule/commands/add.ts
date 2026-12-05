/**
 * `schedule add`, `schedule edit` and `schedule confirm`.
 *
 * A job is confirmed only by a person: on a terminal here, or in the TUI's
 * `/schedule` panel. Without a terminal (`--yes`, a script, a model's own
 * bash call) the job is written INERT — `pending-confirmation` — and the
 * daemon will not run it until someone confirms it. `--yes` means "do not
 * ask", never "consider it confirmed".
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { hostDefaultScriptShellName, installedScriptShell } from '@namzu/sdk'
import type { CommandContext } from '../../commands/types.js'
import { readPermissionLayers } from '../../config/load.js'
import type { NamzuCliConfig } from '../../config/schema.js'
import { EXIT_OK, EXIT_USAGE } from '../../exit-codes.js'
import { sanitizeLine } from '../../integrations/notifications/desktop/sanitize.js'
import type { PermissionsConfig } from '../../permissions/rules.js'
import { CLI_VERSION } from '../../version.js'
import {
	type JobRequest,
	JobRequestError,
	buildJob,
	confirmJob,
	editedJob,
	previewLines,
} from '../build.js'
import {
	changesBlock,
	changesSinceConfirmed,
	confirmationView,
	describeChanges,
} from '../changes.js'
import { isPrivacyProtectedFolder } from '../folder.js'
import { gateRefusal } from '../gate.js'
import type { SchedulePaths } from '../paths.js'
import {
	type PermissionInput,
	compileJobPolicy,
	compileScriptCheckPolicy,
	isPresetName,
} from '../policy.js'
import { verifyScheduledScript } from '../script-check.js'
import {
	POWERSHELL_REVIEW_NOTE,
	SCRIPT_SHELLS,
	type ScriptShellName,
	isScriptShellName,
	scriptShellUnavailableReason,
} from '../script-shell.js'
import { resolveSessionTarget } from '../session-target.js'
import { appendHistory, readHistory } from '../store/history.js'
import { createJob, findJob, updateJob } from '../store/jobs.js'
import { readState, restartFailureStreak } from '../store/state.js'
import { storedScheduleTimeZone } from '../time-zone.js'
import type { ScheduleJob, ScheduleRunKind, SessionDelivery } from '../types.js'
import { visibleScheduleMessage } from '../visible-source.js'
import { folderMcpServers } from '../watch/connector.js'
import { describeServer, serverSpecDigest } from '../watch/server.js'
import {
	type ParsedArgs,
	ScheduleUsageError,
	flag,
	has,
	interactive,
	parseArgs,
	parseCount,
	parseMs,
	pathsFor,
	rejectExtraArguments,
	unexpectedArgument,
} from './args.js'
import { askYesNo } from './confirm-prompt.js'
import { stageEdit } from './pending.js'

export const ADD_FLAGS = [
	'home',
	'prompt',
	'prompt-file',
	'when',
	'folder',
	'workspace',
	'permissions',
	'unmatched',
	'execution',
	'tz',
	'expires',
	'model',
	'effort',
	'max-iterations',
	'token-budget',
	'timeout',
	'wait-for-provider',
	'save-grace',
	'approval-ttl',
	'keep-sessions',
	'pause-after-failures',
	'add-dir',
	'paused!',
	'yes!',
	'allow-unattended-host!',
	'notify-finished',
	'notify-summary!',
	'browser',
	'browser-site',
	'browser-headed!',
	'no-browser!',
	'kind',
	'script',
	'script-file',
	'shell',
	'script-timeout',
	'script-report',
	'gate',
	'gate-file',
	'gate-shell',
	'gate-timeout',
	'no-gate!',
	'child-provider',
	'messages',
	'delivery',
	'deliver-to',
	'watch',
	'watch-resource',
	'watch-min-interval',
	'watch-max-events',
] as const

/** The edit flags that take no value, for staging an edit for later. */
const EDIT_BOOLEANS: ReadonlySet<string> = new Set(
	ADD_FLAGS.filter((f) => f.endsWith('!')).map((f) => f.slice(0, -1)),
)

/** `--messages off|person|peers`: whether a run reads messages while it works. Absent: the job's own, or `person` for a new one. */
function steeringInput(
	args: ParsedArgs,
	runKind: ScheduleRunKind,
): NonNullable<JobRequest['steering']> | undefined {
	const given = flag(args, 'messages')
	if (given === undefined) return undefined
	if (given !== 'off' && given !== 'person' && given !== 'peers')
		throw new JobRequestError('--messages is off, person or peers')
	if (runKind === 'script') throw new JobRequestError('a pure script job reads no messages')
	return given
}

const RUN_KINDS: readonly ScheduleRunKind[] = ['agent', 'script', 'script+agent']

function isRunKind(value: string): value is ScheduleRunKind {
	return (RUN_KINDS as readonly string[]).includes(value)
}

/** `--script`/`--script-file`, mutually exclusive, mirroring `--prompt`/`--prompt-file`. */
function scriptBodyOf(args: ParsedArgs): string | undefined {
	const inline = flag(args, 'script')
	const file = flag(args, 'script-file')
	if (inline !== undefined && file !== undefined) {
		throw new JobRequestError('pass --script or --script-file, not both')
	}
	if (file !== undefined) return readFileSync(resolve(file), 'utf8')
	return inline
}

/** `--gate`/`--gate-file`, mutually exclusive, mirroring `--script`/`--script-file`. */
function gateCommandOf(args: ParsedArgs): string | undefined {
	const inline = flag(args, 'gate')
	const file = flag(args, 'gate-file')
	if (inline !== undefined && file !== undefined) {
		throw new JobRequestError('pass --gate or --gate-file, not both')
	}
	if (file !== undefined) return readFileSync(resolve(file), 'utf8')
	return inline
}

/**
 * The gate an agent job carries: `--gate <command>` (or `--gate-file`), its
 * `--gate-shell bash|sh` (default sh) and `--gate-timeout`, over the gate an
 * edited job already has. `--no-gate` drops it. `undefined`: no gate.
 */
function gateInput(
	args: ParsedArgs,
	runKind: ScheduleRunKind,
	base?: ScheduleJob,
): JobRequest['gate'] | undefined {
	const given = ['gate', 'gate-file', 'gate-shell', 'gate-timeout'].filter((name) =>
		has(args, name),
	)
	if (has(args, 'no-gate')) {
		if (given.length > 0)
			throw new JobRequestError('--no-gate cannot be combined with --gate flags')
		return undefined
	}
	if (runKind !== 'agent') {
		if (given.length > 0) {
			throw new JobRequestError(
				'a gate only applies to an agent job; a script+agent job already has its wake-gate script (--script)',
			)
		}
		if (base?.gate) {
			throw new JobRequestError(
				'this job has a gate, which only an agent job can carry; pass --no-gate',
			)
		}
		return undefined
	}
	const shellFlag = flag(args, 'gate-shell')
	if (shellFlag !== undefined && shellFlag !== 'bash' && shellFlag !== 'sh') {
		throw new JobRequestError('--gate-shell is bash or sh')
	}
	const command =
		has(args, 'gate') || has(args, 'gate-file') ? gateCommandOf(args) : base?.gate?.command
	if (command === undefined) {
		if (given.length > 0) {
			throw new JobRequestError(
				'--gate-shell and --gate-timeout need a gate: pass --gate <command>',
			)
		}
		return undefined
	}
	const timeoutMs = parseMs('--gate-timeout', flag(args, 'gate-timeout')) ?? base?.gate?.timeoutMs
	const shell = shellFlag ?? base?.gate?.shell
	return {
		command,
		...(shell ? { shell } : {}),
		...(timeoutMs !== undefined ? { timeoutMs } : {}),
	}
}

/**
 * `--child-provider <id>` (repeatable): the providers beside the job's own that
 * its helpers may use. On an edit an id is added to the job's list; `none`
 * clears the list. A pure script job has none.
 */
export function childProviderInput(
	args: ParsedArgs,
	runKind: ScheduleRunKind,
	base?: ScheduleJob,
): string[] | undefined {
	const given = args.flags.get('child-provider') ?? []
	if (runKind === 'script') {
		if (given.length > 0)
			throw new JobRequestError(
				'a pure script job has no helpers; remove --child-provider, or make it an agent job',
			)
		return undefined
	}
	const kept = [...(base?.childProviders ?? [])]
	if (given.includes('none')) {
		if (given.length > 1)
			throw new JobRequestError('--child-provider none cannot be combined with provider ids')
		return undefined
	}
	const all = [...kept]
	for (const id of given) if (!all.includes(id.trim())) all.push(id.trim())
	return all.length > 0 ? all : undefined
}

/**
 * `--browser <profile>`, `--browser-site <site>=read|ask|act` (repeatable)
 * and `--browser-headed`, over the grant a job already has (an edit). On an
 * edit a site is added or its level changed, `<site>=none` takes it off,
 * and `--no-browser` drops the grant. `undefined`: no grant.
 */
export function browserInput(
	args: ParsedArgs,
	base?: PermissionInput['browser'],
): PermissionInput['browser'] | undefined {
	const profile = flag(args, 'browser')
	const written = args.flags.get('browser-site') ?? []
	if (has(args, 'no-browser')) {
		if (profile !== undefined || written.length > 0 || has(args, 'browser-headed')) {
			throw new JobRequestError('--no-browser cannot be combined with other --browser flags')
		}
		return undefined
	}
	if (!base && profile === undefined) {
		if (written.length > 0 || has(args, 'browser-headed')) {
			throw new JobRequestError(
				'--browser-site and --browser-headed need --browser <profile>: the profile you signed in with `namzu browser login`',
			)
		}
		return undefined
	}
	const sites: Record<string, string> = { ...(base?.sites ?? {}) }
	for (const entry of written) {
		const at = entry.lastIndexOf('=')
		const site = at > 0 ? entry.slice(0, at).trim() : ''
		const level = at > 0 ? entry.slice(at + 1).trim() : ''
		if (!site || !level) {
			throw new JobRequestError(
				`--browser-site ${entry}: write <site>=read, <site>=ask or <site>=act, e.g. https://example.com=read`,
			)
		}
		if (level === 'none') {
			if (!base)
				throw new JobRequestError(
					`--browser-site ${entry}: none only takes a site off an existing job`,
				)
			const key = Object.keys(sites).find(
				(k) => k.toLowerCase() === site.toLowerCase().replace(/\/+$/, ''),
			)
			if (key === undefined)
				throw new JobRequestError(`--browser-site ${entry}: the job has no site ${site}`)
			delete sites[key]
			continue
		}
		sites[site] = level
	}
	return {
		profile: profile ?? (base?.profile as string),
		sites,
		...(has(args, 'browser-headed') || base?.headed ? { headed: true } : {}),
	}
}

function permissionInput(
	args: ParsedArgs,
	baseBrowser?: PermissionInput['browser'],
	baseDirectories?: readonly string[],
): PermissionInput {
	const value = flag(args, 'permissions')
	const browser = browserInput(args, baseBrowser)
	if (!value && browser) {
		const unmatched = flag(args, 'unmatched')
		if (unmatched !== 'park' && unmatched !== 'deny' && unmatched !== 'allow') {
			throw new JobRequestError(
				'a job with only a browser grant needs --unmatched park|deny|allow (or add --permissions read-only)',
			)
		}
		return {
			unmatched,
			browser,
			...(flag(args, 'execution') === 'sandbox' ? { execution: 'sandbox' as const } : {}),
		}
	}
	if (!value) {
		throw new JobRequestError(
			'--permissions is required: read-only, edit-in-folder, or a JSON file with {"rules": {...}, "unmatched": "park"|"deny"|"allow"}',
		)
	}
	let input: PermissionInput
	if (isPresetName(value)) input = { preset: value }
	else {
		let parsed: {
			preset?: unknown
			rules?: unknown
			unmatched?: unknown
			execution?: unknown
			additionalDirectories?: unknown
			browser?: unknown
		}
		try {
			parsed = JSON.parse(readFileSync(resolve(value), 'utf8'))
		} catch (error) {
			throw new JobRequestError(
				`--permissions ${value} is neither a preset (read-only, edit-in-folder) nor a readable JSON file: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		input = {
			...(isPresetName(parsed.preset) ? { preset: parsed.preset } : {}),
			...(parsed.rules && typeof parsed.rules === 'object'
				? { rules: parsed.rules as PermissionsConfig }
				: {}),
			...(parsed.unmatched === 'park' || parsed.unmatched === 'deny' || parsed.unmatched === 'allow'
				? { unmatched: parsed.unmatched }
				: {}),
			...(parsed.execution === 'host' || parsed.execution === 'sandbox'
				? { execution: parsed.execution }
				: {}),
			...(Array.isArray(parsed.additionalDirectories)
				? { additionalDirectories: parsed.additionalDirectories.map(String) }
				: {}),
			...(parsed.browser && typeof parsed.browser === 'object'
				? { browser: parsed.browser as NonNullable<PermissionInput['browser']> }
				: {}),
		}
	}
	if (browser) input = { ...input, browser }
	const unmatched = flag(args, 'unmatched')
	if (unmatched !== undefined) {
		if (unmatched !== 'park' && unmatched !== 'deny' && unmatched !== 'allow') {
			throw new JobRequestError('--unmatched is park, deny or allow')
		}
		input = { ...input, unmatched }
	}
	const execution = flag(args, 'execution')
	if (execution !== undefined) {
		if (execution !== 'host' && execution !== 'sandbox')
			throw new JobRequestError('--execution is host or sandbox')
		input = { ...input, execution }
	}
	// An edit keeps the stored folders unless the permissions file names its own list.
	const dirs = args.flags.get('add-dir')
	const kept = input.additionalDirectories ?? baseDirectories
	if (dirs) input = { ...input, additionalDirectories: mergeDirectories(kept, dirs) }
	else if (kept && kept.length > 0 && input.additionalDirectories === undefined)
		input = { ...input, additionalDirectories: [...kept] }
	return input
}

function mergeDirectories(kept: readonly string[] | undefined, added: readonly string[]): string[] {
	const out = [...(kept ?? [])]
	for (const dir of added.map((d) => resolve(d))) if (!out.includes(dir)) out.push(dir)
	return out
}

function promptOf(args: ParsedArgs): string {
	const inline = flag(args, 'prompt')
	const file = flag(args, 'prompt-file')
	if (inline && file) throw new JobRequestError('pass --prompt or --prompt-file, not both')
	if (file) return readFileSync(resolve(file), 'utf8')
	if (inline) return inline
	throw new JobRequestError('--prompt (or --prompt-file) is required')
}

/** `--deliver-to <name>`: the live session in the job's folder that receives each run's result. */
async function sessionFromFlag(
	args: ParsedArgs,
	paths: SchedulePaths,
	base?: ScheduleJob,
): Promise<SessionDelivery | undefined> {
	const name = flag(args, 'deliver-to')
	if (name === undefined) return undefined
	if (flag(args, 'workspace') === 'none' || (!has(args, 'folder') && base?.workspace === 'none'))
		throw new JobRequestError('a job with no project folder has no session to hand results to')
	return resolveSessionTarget(
		{ home: paths.home, version: CLI_VERSION },
		name,
		resolve(flag(args, 'folder') ?? base?.folder.path ?? process.cwd()),
	)
}

/**
 * `--watch <server> --watch-resource <uri>`: wake on a change of one resource
 * of one tool server instead of a time. The server is looked up in the job
 * folder's own configuration now, and what it is is pinned, so the person
 * confirms the server and not only its name. An edit that does not name a
 * time keeps the watch (read again, so the confirmation shows the server as
 * it is today); `--when` turns the job back into a timed one.
 */
function watchFrom(
	args: ParsedArgs,
	base: ScheduleJob | undefined,
	runKind: ScheduleRunKind,
): JobRequest['watch'] {
	const names = ['watch', 'watch-resource', 'watch-min-interval', 'watch-max-events'] as const
	const given = names.filter((name) => has(args, name))
	const kept = base?.schedule.kind === 'watch' && !has(args, 'when') ? base.schedule : undefined
	if (given.length === 0 && !kept) return undefined
	if (has(args, 'when')) throw new JobRequestError('a job wakes on --when or on --watch, not both')
	if (runKind !== 'agent') throw new JobRequestError('--watch only applies to an agent job')
	const server = flag(args, 'watch') ?? kept?.server
	const uri = flag(args, 'watch-resource') ?? kept?.uri
	if (!server) throw new JobRequestError('--watch-resource needs --watch <tool server>')
	if (!uri) throw new JobRequestError('--watch needs --watch-resource <address of the resource>')
	const folder = resolve(flag(args, 'folder') ?? base?.folder.path ?? process.cwd())
	let servers: ReturnType<typeof folderMcpServers>
	try {
		servers = folderMcpServers(folder)
	} catch (error) {
		throw new JobRequestError(
			`the tool servers of ${folder} could not be read: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const definition = servers?.[server]
	if (!definition) {
		const known = Object.keys(servers ?? {})
		throw new JobRequestError(
			`there is no tool server "${server}" in the configuration of ${folder}${known.length > 0 ? ` (it has: ${known.join(', ')})` : ''}`,
		)
	}
	if (definition.requireApproval) {
		throw new JobRequestError(
			`the tool server "${server}" asks for approval before use, and nobody can answer for a watch`,
		)
	}
	const gap = parseMs('--watch-min-interval', flag(args, 'watch-min-interval'))
	const most = parseCount('--watch-max-events', flag(args, 'watch-max-events'))
	return {
		server,
		uri,
		...(gap !== undefined
			? { minIntervalMs: gap }
			: kept
				? { minIntervalMs: kept.minIntervalMs }
				: {}),
		...(most !== undefined
			? { maxEventsPerHour: most }
			: kept
				? { maxEventsPerHour: kept.maxEventsPerHour }
				: {}),
		serverDigest: serverSpecDigest(definition),
		serverSummary: describeServer(definition),
	}
}

function requestFrom(
	args: ParsedArgs,
	name: string,
	base?: ScheduleJob,
	waiverRunIds: readonly string[] = [],
	session?: SessionDelivery,
): JobRequest {
	const notifyFinished = flag(args, 'notify-finished')
	if (notifyFinished !== undefined && notifyFinished !== 'true' && notifyFinished !== 'false') {
		throw new JobRequestError('--notify-finished is true or false')
	}
	const budget = {
		...(parseCount('--max-iterations', flag(args, 'max-iterations')) !== undefined
			? {
					maxIterations: parseCount('--max-iterations', flag(args, 'max-iterations')) as number,
				}
			: base
				? { maxIterations: base.budget.maxIterations }
				: {}),
		...(parseCount('--token-budget', flag(args, 'token-budget')) !== undefined
			? {
					tokenBudget: parseCount('--token-budget', flag(args, 'token-budget')) as number,
				}
			: base
				? { tokenBudget: base.budget.tokenBudget }
				: {}),
		...(parseMs('--timeout', flag(args, 'timeout')) !== undefined
			? { timeoutMs: parseMs('--timeout', flag(args, 'timeout')) as number }
			: base
				? { timeoutMs: base.budget.timeoutMs }
				: {}),
		...(parseMs('--wait-for-provider', flag(args, 'wait-for-provider')) !== undefined
			? {
					waitForProviderMs: parseMs(
						'--wait-for-provider',
						flag(args, 'wait-for-provider'),
					) as number,
				}
			: base
				? { waitForProviderMs: base.budget.waitForProviderMs }
				: {}),
		...(parseMs('--save-grace', flag(args, 'save-grace')) !== undefined
			? { saveGraceMs: parseMs('--save-grace', flag(args, 'save-grace')) as number }
			: base?.budget.saveGraceMs !== undefined
				? { saveGraceMs: base.budget.saveGraceMs }
				: {}),
	}
	const approval = parseMs('--approval-ttl', flag(args, 'approval-ttl'))
	if (approval === 0) throw new JobRequestError('--approval-ttl must be greater than zero')
	const keep = parseCount('--keep-sessions', flag(args, 'keep-sessions'))
	const pauseAfter = parseCount('--pause-after-failures', flag(args, 'pause-after-failures'))
	const model = flag(args, 'model')
	const effort = flag(args, 'effort')
	const tz = flag(args, 'tz') ?? storedScheduleTimeZone(base?.schedule)
	const expiresFlag = flag(args, 'expires')
	if (expiresFlag === 'never' && !base)
		throw new JobRequestError('--expires never needs an existing job')
	const kindFlag = flag(args, 'kind')
	if (kindFlag !== undefined && !isRunKind(kindFlag)) {
		throw new JobRequestError(`--kind is ${RUN_KINDS.join(', ')}`)
	}
	const runKind: ScheduleRunKind = kindFlag ?? base?.runKind ?? 'agent'
	if (runKind === 'agent') {
		const scriptFlag = ['script', 'script-file', 'shell', 'script-timeout'].find((name) =>
			has(args, name),
		)
		if (scriptFlag) throw new JobRequestError(`--${scriptFlag} needs --kind script or script+agent`)
	}
	const workspaceFlag = flag(args, 'workspace')
	if (workspaceFlag !== undefined && workspaceFlag !== 'none' && workspaceFlag !== 'project')
		throw new JobRequestError('--workspace is none or project')
	const workspace = workspaceFlag === 'project' ? undefined : (workspaceFlag ?? base?.workspace)
	const deliveryFlag = flag(args, 'delivery')
	if (deliveryFlag !== undefined && deliveryFlag !== 'none')
		throw new JobRequestError(
			'--delivery is none (only when editing a job with a source conversation or a session)',
		)
	if (deliveryFlag === 'none' && !base)
		throw new JobRequestError('--delivery none needs an existing job')
	if (deliveryFlag === 'none' && session)
		throw new JobRequestError('--delivery none and --deliver-to cannot be combined')
	if (workspace === 'none' && has(args, 'folder'))
		throw new JobRequestError('--workspace none cannot be combined with --folder')
	if (workspaceFlag === 'project' && base?.workspace === 'none' && !has(args, 'folder'))
		throw new JobRequestError('--workspace project needs --folder when changing a no-project job')
	if (runKind === 'script' && (model !== undefined || effort !== undefined)) {
		throw new JobRequestError(
			'a pure script job has no model or effort; remove --model and --effort',
		)
	}
	if (runKind === 'script' && (has(args, 'prompt') || has(args, 'prompt-file')))
		throw new JobRequestError('a pure script job has no prompt; remove --prompt and --prompt-file')
	const agentOnlyFlag = (
		[
			'max-iterations',
			'token-budget',
			'timeout',
			'wait-for-provider',
			'save-grace',
			'approval-ttl',
			'keep-sessions',
		] as const
	).find((name) => has(args, name))
	if (runKind === 'script' && agentOnlyFlag) {
		throw new JobRequestError(
			`--${agentOnlyFlag} does not apply to a pure script job; use --script-timeout to limit the script itself`,
		)
	}
	const shellFlag = flag(args, 'shell')
	if (shellFlag !== undefined && !isScriptShellName(shellFlag)) {
		throw new JobRequestError(`--shell is ${SCRIPT_SHELLS.join(', ')}`)
	}
	const scriptGiven = has(args, 'script') || has(args, 'script-file')
	const scriptBody = scriptGiven ? scriptBodyOf(args) : base?.script?.body
	// Not given: bash, or PowerShell on Windows without Git Bash. The choice is
	// recorded in the job, shown at confirmation and bound by its digest.
	const shell =
		shellFlag ??
		base?.script?.shell ??
		(runKind !== 'agent' ? hostDefaultScriptShellName() : undefined)
	const scriptTimeoutMs =
		parseMs('--script-timeout', flag(args, 'script-timeout')) ?? base?.script?.timeoutMs
	const scriptReportFlag = flag(args, 'script-report')
	if (
		scriptReportFlag !== undefined &&
		scriptReportFlag !== 'json-v1' &&
		scriptReportFlag !== 'none'
	)
		throw new JobRequestError('--script-report is json-v1 or none')
	if (scriptReportFlag !== undefined && runKind !== 'script')
		throw new JobRequestError('--script-report only applies to a pure script job')
	const scriptReport =
		runKind === 'script'
			? scriptReportFlag === 'none'
				? undefined
				: (scriptReportFlag ?? base?.script?.report)
			: undefined
	const prompt = ((): string => {
		if (runKind === 'script') return ''
		if (has(args, 'prompt') || has(args, 'prompt-file')) return promptOf(args)
		if (base) return base.prompt
		return promptOf(args)
	})()
	const chosenPermissions = has(args, 'permissions')
		? permissionInput(args, base?.permissions.browser, base?.permissions.additionalDirectories)
		: base
			? (() => {
					const browser = browserInput(args, base.permissions.browser)
					const unmatched = flag(args, 'unmatched')
					const added = args.flags.get('add-dir')
					const directories = added
						? mergeDirectories(base.permissions.additionalDirectories, added)
						: base.permissions.additionalDirectories
					return {
						rules: base.permissions.rules,
						unmatched:
							unmatched === 'park' || unmatched === 'deny' || unmatched === 'allow'
								? unmatched
								: base.permissions.unmatched,
						execution: base.permissions.execution,
						...(directories && directories.length > 0
							? { additionalDirectories: [...directories] }
							: {}),
						...(browser ? { browser } : {}),
					}
				})()
			: permissionInput(args)
	if (
		runKind === 'script' &&
		chosenPermissions.browser &&
		(base?.runKind !== 'script' ||
			has(args, 'permissions') ||
			has(args, 'browser') ||
			has(args, 'browser-site') ||
			has(args, 'browser-headed'))
	) {
		throw new JobRequestError(
			'a pure script job cannot use a browser grant; remove --browser flags or the browser field in --permissions',
		)
	}
	const gate = gateInput(args, runKind, base)
	const steering = steeringInput(args, runKind)
	const watch = watchFrom(args, base, runKind)
	const childProviders = childProviderInput(args, runKind, base)
	return {
		name,
		prompt,
		...(steering ? { steering } : {}),
		...(gate ? { gate } : {}),
		...(childProviders ? { childProviders } : {}),
		...(runKind !== 'agent'
			? {
					runKind,
					script: {
						body: scriptBody ?? '',
						shell: shell as ScriptShellName,
						...(scriptTimeoutMs !== undefined ? { timeoutMs: scriptTimeoutMs } : {}),
						...(scriptReport ? { report: scriptReport } : {}),
					},
				}
			: {}),
		when: flag(args, 'when') ?? '',
		...(watch ? { watch } : {}),
		...(!flag(args, 'when') && !flag(args, 'tz') && base ? { spec: base.schedule } : {}),
		...(workspace === 'none'
			? { workspace }
			: { folder: resolve(flag(args, 'folder') ?? base?.folder.path ?? process.cwd()) }),
		...(session
			? { delivery: session }
			: base?.delivery && deliveryFlag !== 'none'
				? { delivery: base.delivery }
				: {}),
		...(base?.deliveryWaiverRunIds?.length || waiverRunIds.length
			? {
					deliveryWaiverRunIds: [
						...new Set([...(base?.deliveryWaiverRunIds ?? []), ...waiverRunIds]),
					],
				}
			: {}),
		...(tz !== undefined ? { tz } : {}),
		// A new time box, or the job's own kept; `--expires never` removes it.
		// When the schedule changes the kept one is checked against it again.
		...(expiresFlag !== undefined && expiresFlag !== 'never'
			? { expires: expiresFlag }
			: expiresFlag === undefined && base?.expiresAt
				? { expiresAt: base.expiresAt }
				: {}),
		permissions: chosenPermissions,
		budget,
		...(runKind === 'script'
			? {}
			: model
				? { model }
				: base?.model
					? {
							model: `${base.model.provider}${base.model.model ? `/${base.model.model}` : ''}`,
						}
					: {}),
		...(runKind === 'script'
			? {}
			: effort
				? { effort }
				: base?.model?.effort
					? { effort: base.model.effort }
					: {}),
		...(has(args, 'notify-summary')
			? { includeSummary: true }
			: base
				? { includeSummary: base.notify.includeSummary }
				: {}),
		...(notifyFinished !== undefined
			? { notifyOnFinish: notifyFinished === 'true' }
			: base
				? { notifyOnFinish: base.notify.finished }
				: {}),
		...(keep !== undefined
			? { keepSessions: keep }
			: base
				? { keepSessions: base.retention.keepSessions }
				: {}),
		...(pauseAfter !== undefined
			? { pauseAfterFailures: pauseAfter }
			: base
				? { pauseAfterFailures: base.failurePolicy.pauseAfterFailures }
				: {}),
		...(approval !== undefined
			? { approvalTtlMs: approval }
			: base
				? { approvalTtlMs: base.approvalTtlMs }
				: {}),
		createdBy: base?.createdBy ?? { surface: 'cli' },
		allowUnattendedHost: has(args, 'allow-unattended-host'),
	}
}

/** Print the preview; ask on a terminal. Returns the confirmation surface, or null when declined. */
async function confirmOnTerminal(
	ctx: CommandContext,
	paths: SchedulePaths,
	job: ScheduleJob,
	args: ParsedArgs,
	verb: string,
	changes: readonly string[] = [],
): Promise<'cli-tty' | 'cli-noninteractive' | null> {
	const layers = readPermissionLayers({
		cwd: job.folder.canonical,
		env: { ...process.env, NAMZU_HOME: paths.home },
		...(job.workspace === 'none' ? { includeProject: false } : {}),
	})
	const policy = compileJobPolicy(job.permissions, {
		layers,
		namzuHome: paths.home,
		folder: job.folder,
	})
	if (policy.diagnostics.length > 0) {
		throw new JobRequestError(`permission rules do not compile: ${policy.diagnostics.join('; ')}`)
	}
	// Fail closed before anything is shown: a script that cannot be verified,
	// or that the floor or a `deny` rule refuses, never reaches a preview or
	// a confirmation prompt. Re-verified at every `__fire`, both through the
	// digest (the exact text cannot change unnoticed) and freshly against
	// current config-file denies (see `runFire`).
	if (job.runKind && job.runKind !== 'agent' && job.script) {
		const selectedShell = installedScriptShell(job.script.shell)
		if (!selectedShell) throw new JobRequestError(scriptShellUnavailableReason(job.script.shell))
		const scriptPolicy = compileScriptCheckPolicy(job.permissions, {
			layers,
			namzuHome: paths.home,
			folder: job.folder,
		})
		const checked = verifyScheduledScript(job.script.body, job.script.shell, scriptPolicy)
		if (!checked.ok) {
			throw new JobRequestError(
				`the ${job.runKind === 'script' ? 'script' : 'wake-gate script'} was refused: ${checked.reason}`,
			)
		}
	}
	// The same fail-closed check for an agent job's gate command.
	const gateProblem = gateRefusal(job, layers, paths.home)
	if (gateProblem) throw new JobRequestError(gateProblem)
	const now = new Date()
	ctx.formatter.info(visibleScheduleMessage(previewLines(job, policy, now).join('\n')))
	const indented = (text: string) =>
		text
			.split('\n')
			.map((l) => `  ${l}`)
			.join('\n')
	if (job.runKind && job.runKind !== 'agent' && job.script) {
		const scriptRules =
			job.script.shell === 'powershell'
				? job.runKind === 'script'
					? POWERSHELL_REVIEW_NOTE
					: `${POWERSHELL_REVIEW_NOTE}; the permission set governs the agent phase`
				: job.runKind === 'script'
					? 'shell commands are checked against the scheduled-run floor and deny rules; interpreter code (for example, Python) is not parsed and must be reviewed by you'
					: 'the scheduled-run floor and every deny rule apply to the gate, and the permission set governs the agent phase'
		ctx.formatter.info(
			visibleScheduleMessage(
				`${job.runKind === 'script' ? 'Script' : 'Wake-gate script'} (${job.script.shell}${job.script.shell === 'powershell' ? '' : ', shell checks passed'})\n${indented(job.script.body)}\nThe stored source runs as entered; ${scriptRules}`,
			),
		)
	}
	if (job.prompt.trim()) {
		ctx.formatter.info(
			visibleScheduleMessage(
				`${job.runKind === 'script+agent' ? 'Prompt (used only when the wake-gate says wake: true)' : 'Prompt'}\n${indented(job.prompt)}`,
			),
		)
	}
	if (changes.length > 0)
		ctx.formatter.info(visibleScheduleMessage(changesBlock(changes).join('\n')))
	if (
		job.workspace !== 'none' &&
		process.platform === 'darwin' &&
		isPrivacyProtectedFolder(job.folder.canonical)
	) {
		ctx.formatter.info(
			'Warning: this folder is under Documents, Desktop or Downloads; macOS may block the scheduler from reading it until you grant it Files and Folders access.',
		)
	}
	if (!interactive()) {
		if (!has(args, 'yes')) {
			throw new JobRequestError(
				`no terminal to confirm on; pass --yes to ${verb} the job inert (it waits for confirmation on a terminal or in the TUI)`,
			)
		}
		return 'cli-noninteractive'
	}
	if (has(args, 'yes')) return 'cli-noninteractive'
	const question = verb === 'create' ? 'Create' : verb === 'confirm' ? 'Confirm' : 'Save'
	return (await askYesNo(`${question} this scheduled job?`)) ? 'cli-tty' : null
}

export async function addCommand(ctx: CommandContext, argv: readonly string[]): Promise<number> {
	const args = parseArgs(argv, ADD_FLAGS)
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0) {
		ctx.formatter.error({
			message: `unknown option: ${args.unknown.join(', ')}`,
		})
		return EXIT_USAGE
	}
	const name = args.positionals[0]
	if (!name) {
		ctx.formatter.error({
			message:
				'usage: namzu schedule add <name> --prompt <text> --when <spec> --permissions <preset|file>',
		})
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		if (has(args, 'delivery'))
			throw new JobRequestError('--delivery none only applies to schedule edit')
		const now = new Date()
		const session = await sessionFromFlag(args, paths)
		const built = buildJob(requestFrom(args, name, undefined, [], session), {
			paths,
			config: ctx.config,
			now,
		})
		const surface = await confirmOnTerminal(ctx, paths, built, args, 'create')
		if (surface === null) {
			ctx.formatter.info('Not created.')
			return 1
		}
		const job = createJob(
			paths,
			confirmJob(built, surface, now, { paused: has(args, 'paused'), paths }),
		)
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'job',
			at: now.toISOString(),
			action: 'created',
			by: surface,
		})
		if (job.state === 'pending-confirmation') {
			ctx.formatter.print({
				text: `Created ${job.name}, held until confirmed: run \`namzu schedule confirm ${job.name}\` on a terminal, or confirm it in the TUI with /schedule.`,
				id: job.id,
				name: job.name,
				state: job.state,
			})
		} else {
			ctx.formatter.print({
				text: `Created ${job.name} (${job.state}). ${job.state === 'active' ? 'The scheduler runs it on time; check with `namzu schedule service status`.' : ''}`.trim(),
				id: job.id,
				name: job.name,
				state: job.state,
			})
		}
		return EXIT_OK
	} catch (error) {
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return error instanceof JobRequestError || error instanceof ScheduleUsageError ? EXIT_USAGE : 1
	}
}

/** Make a pending result's explicit source waiver reviewable before confirmation. */
function pendingSourceRunIds(paths: SchedulePaths, jobId: string): string[] {
	return (readState(paths, jobId).deliveryPending ?? [])
		.filter((item) => item.delivery)
		.map((item) => item.result.runId)
}

function deliveryWaiverLines(paths: SchedulePaths, job: ScheduleJob): string[] {
	if (job.delivery) return []
	const approved = new Set(job.deliveryWaiverRunIds ?? [])
	const pending = (readState(paths, job.id).deliveryPending ?? []).filter(
		(item) => item.delivery && approved.has(item.result.runId),
	)
	if (pending.length === 0) return []
	return [
		`Pending result${pending.length === 1 ? '' : 's'} (${pending.length}) will stay in schedule history but will not appear in the old source conversation or session. Its script state will advance when the scheduler settles it.`,
		...pending.slice(0, 3).map((item) => {
			const result = item.result
			const finding =
				result.scriptReport?.summary ?? result.summary ?? result.reason ?? result.status
			return `  ${result.runId}: ${sanitizeLine(finding, 180)}`
		}),
		...(pending.length > 3 ? [`  and ${pending.length - 3} more result(s)`] : []),
	]
}

/**
 * What the ordinary edit would make of `current` from these flags, without asking anyone and
 * without writing: the same build `schedule edit` does, so a run's proposal is checked by the
 * rules an edit is. Throws a `JobRequestError` when it does not build.
 */
export function editedJobFrom(
	paths: SchedulePaths,
	config: Pick<NamzuCliConfig, 'limits'>,
	current: ScheduleJob,
	argv: readonly string[],
	now: Date,
): ScheduleJob {
	const args = parseArgs(argv, ADD_FLAGS)
	const extra = unexpectedArgument(args, 0)
	if (extra !== undefined) throw new JobRequestError(extra)
	if (args.unknown.length > 0)
		throw new JobRequestError(`unknown option: ${args.unknown.join(', ')}`)
	const rebuilt = buildJob(requestFrom(args, current.name, current, []), {
		paths,
		config,
		now,
		jobId: current.id,
	})
	return editedJob(current, rebuilt)
}

export async function editCommand(ctx: CommandContext, argv: readonly string[]): Promise<number> {
	const args = parseArgs(argv, [...ADD_FLAGS, 'pending!', 'expect-revision'])
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0 || !args.positionals[0]) {
		ctx.formatter.error({
			message:
				args.unknown.length > 0
					? `unknown option: ${args.unknown.join(', ')}`
					: 'usage: namzu schedule edit <job> [flags] [--pending]',
		})
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		const current = findJob(paths, args.positionals[0])
		// A proposal is accepted against the revision it was made on: if the job moved between the
		// person's look and this read, nothing is saved.
		const expected = flag(args, 'expect-revision')
		if (expected !== undefined && Number(expected) !== current.revision)
			throw new JobRequestError(
				`${current.name} was edited since (it is at revision ${current.revision}, not ${expected}); look at it again`,
			)
		const detaching = flag(args, 'delivery') === 'none'
		const staging = has(args, 'pending')
		const stateAtReview = readState(paths, current.id)
		if (staging && !stateAtReview.activeRun)
			throw new JobRequestError(
				`${current.name} has no run in progress; edit it now, without --pending`,
			)
		// A staged edit is judged again when it is applied, so what a run in progress means for
		// detaching is decided then, not now.
		if (!staging && detaching && stateAtReview.activeRun?.delivery)
			throw new JobRequestError(
				'wait for the source-bound run to finish before removing delivery; its result has not been reviewed yet',
			)
		const waiverRunIds = detaching ? pendingSourceRunIds(paths, current.id) : []
		if (!staging && detaching && !current.delivery && waiverRunIds.length === 0)
			throw new JobRequestError('this job has no source binding or pending source result to detach')
		const now = new Date()
		const session = await sessionFromFlag(args, paths, current)
		const rebuilt = buildJob(requestFrom(args, current.name, current, waiverRunIds, session), {
			paths,
			config: ctx.config,
			now,
			jobId: current.id,
		})
		const candidate = editedJob(current, rebuilt)
		if (staging) return await stageEdit(ctx, paths, current, args, now, editCommand, EDIT_BOOLEANS)
		const view = (job: ScheduleJob) =>
			confirmationView(
				job,
				compileJobPolicy(job.permissions, {
					layers: readPermissionLayers({
						cwd: job.folder.canonical,
						env: { ...process.env, NAMZU_HOME: paths.home },
						...(job.workspace === 'none' ? { includeProject: false } : {}),
					}),
					namzuHome: paths.home,
				}),
				now,
			)
		const changes = [
			...changesSinceConfirmed(readHistory(paths, current.id)),
			...describeChanges(view(current), view(candidate)),
			...deliveryWaiverLines(paths, candidate),
		]
		const surface = await confirmOnTerminal(ctx, paths, candidate, args, 'save', changes)
		if (surface === null) {
			ctx.formatter.info('Not changed.')
			return 1
		}
		if (detaching) {
			const latest = readState(paths, current.id)
			if (
				latest.activeRun?.delivery ||
				JSON.stringify(pendingSourceRunIds(paths, current.id)) !== JSON.stringify(waiverRunIds)
			)
				throw new JobRequestError(
					'a source-bound run or result changed during review; review the edit again',
				)
		}
		const wasPaused = current.state === 'paused'
		const next = updateJob(paths, current.id, current.revision, () =>
			confirmJob(candidate, surface, now, { paused: wasPaused, paths }),
		)
		restartFailureStreak(paths, next.id)
		appendHistory(paths, next.id, {
			v: 1,
			kind: 'job',
			at: now.toISOString(),
			action: 'edited',
			by: surface,
			...(changes.length > 0 ? { changes } : {}),
		})
		ctx.formatter.print({
			text: `Saved ${next.name} (${next.state}).`,
			id: next.id,
			state: next.state,
		})
		return EXIT_OK
	} catch (error) {
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return error instanceof JobRequestError || error instanceof ScheduleUsageError ? EXIT_USAGE : 1
	}
}

export async function confirmCommand(
	ctx: CommandContext,
	argv: readonly string[],
): Promise<number> {
	const args = parseArgs(argv, ['home', 'paused!'])
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0 || !args.positionals[0]) {
		ctx.formatter.error({
			message: 'usage: namzu schedule confirm <job> [--paused]',
		})
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	if (!interactive()) {
		ctx.formatter.error({
			message:
				'confirming a job needs a terminal (or the TUI’s /schedule): a confirmation is a person’s, not a script’s',
		})
		return EXIT_USAGE
	}
	try {
		const current = findJob(paths, args.positionals[0])
		if (
			!current.delivery &&
			pendingSourceRunIds(paths, current.id).some(
				(runId) => !current.deliveryWaiverRunIds?.includes(runId),
			)
		)
			throw new JobRequestError(
				'a pending source result has not been reviewed for waiver; run schedule edit with --delivery none again',
			)
		const surface = await confirmOnTerminal(ctx, paths, current, args, 'confirm', [
			...changesSinceConfirmed(readHistory(paths, current.id)),
			...deliveryWaiverLines(paths, current),
		])
		if (surface !== 'cli-tty') {
			ctx.formatter.info('Not confirmed.')
			return 1
		}
		const now = new Date()
		const next = updateJob(paths, current.id, current.revision, (job) =>
			confirmJob(job, 'cli-tty', now, { paused: has(args, 'paused'), paths }),
		)
		restartFailureStreak(paths, next.id)
		appendHistory(paths, next.id, {
			v: 1,
			kind: 'job',
			at: now.toISOString(),
			action: 'confirmed',
			by: 'cli-tty',
		})
		ctx.formatter.print({
			text: `Confirmed ${next.name} (${next.state}).`,
			state: next.state,
		})
		return EXIT_OK
	} catch (error) {
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return error instanceof JobRequestError || error instanceof ScheduleUsageError ? EXIT_USAGE : 1
	}
}
