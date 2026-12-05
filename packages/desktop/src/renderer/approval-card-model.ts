import { PERMISSION_FEEDBACK_MAX } from '../shared/permission-protocol.js'
import type { PermissionPreview, PermissionView } from '../shared/protocol.js'
import { fullPath } from './activity-actions.js'
import { changeTotals } from './changes-totals.js'
import { displayPath, projectRelative } from './path-display.js'

type Call = PermissionView['calls'][number]

export type ApprovalKind = 'edit' | 'create' | 'delete' | 'command' | 'other'

export interface ApprovalCardModel {
	kind: ApprovalKind
	title: string
	fileName?: string
	/** The full path, for the tooltip. */
	path?: string
	/** The diff to draw: the real preview, or the fragment the call itself carries. */
	diff?: { path: string; before: string; after: string; fragment: boolean }
	added?: number
	removed?: number
	/** The engine cut the preview to a bounded size; the counts cover only what is shown. */
	cut?: true
	/** A file change from an engine that sent no preview: the card says so. */
	previewMissing: boolean
	/** The call writes a whole file rather than editing part of one. */
	write?: boolean
	/** The file already holds exactly what the call would write. */
	unchanged?: boolean
	/** A write to a path that already holds a file. Unknown without a preview. */
	overwrites?: boolean
	command?: string
	/** The text a message to a Pal would carry, drawn whole rather than summarised. */
	message?: string
	/** Who the message is for, when the Pal list names it. */
	palName?: string
	/** A readable summary of any other tool's arguments. */
	entries: { label: string; value: string }[]
	destructive: boolean
	/** The one-time question that an application needs the keyboard and mouse for a moment. */
	/** The engine's question that needs the person's own answer: the real keyboard and mouse for a moment, or a browser window to click and type in. */
	screenMoment?: { app: string; browser?: true }
	/** The question whether Namzu may use these applications in this conversation. */
	appAccess?: { apps: string[]; browser?: true }
	/** A change to one of the person's settings: its name and the old and new value in Settings' words. */
	settingChange?: { setting: string; from: string; to: string }
	/** Titles of the other calls of the same batch, which one answer covers. */
	others: string[]
}

const FILE_TOOLS = new Set(['edit', 'write', 'multiedit'])
const DELETE_TOOLS = new Set(['delete', 'delete_file', 'remove', 'remove_file'])
const COMMAND_TOOLS = new Set(['bash', 'shell', 'run_command', 'exec'])
const VALUE_MAX = 240
/** The name of the tool an ordinary conversation uses to message a Pal. */
export const PAL_MESSAGE_TOOL = 'send_pal_message'
/** The request the engine sends when an application needs the real keyboard and mouse for a moment. */
export const SCREEN_MOMENT_TOOL = 'screen_moment'
/** The request the engine sends when Namzu asks to click and type in the person's own browser window. */
export const BROWSER_WINDOW_TOOL = 'browser_window'

/** The application a screen-moment call names, in words a person reads. */
function screenApp(call: Call): string {
	const app = record(call.input) && typeof call.input.app === 'string' ? call.input.app.trim() : ''
	return app || 'an application'
}

/** What saying yes lets happen, and for how long. */
export function screenMomentNote(app: string): string {
	return `Namzu needs your keyboard and mouse for a moment to use ${app}. It cannot do this in the background. Your window and pointer are put back afterwards, and Escape stops it. A yes covers ${app} for the rest of this conversation; another application is asked again.`
}

/** What saying yes to a browser window lets happen, and for how long. */
export function browserWindowNote(app: string): string {
	return `Namzu clicks and types in ${app} like in any other app, so it can act where you are signed in. Namzu is told to ask before it sends, deletes, pays, accepts terms or changes admin settings, and it does not type into a password field. A yes to a named window covers that window for the rest of this conversation.`
}

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

export function baseName(path: string): string {
	const trimmed = path.replace(/[\\/]+$/, '')
	return trimmed.split(/[\\/]/).pop() || trimmed || path
}

/** What each tool does, as a verb phrase that completes "Waiting to ...". */
const TOOL_VERBS: Readonly<Record<string, string>> = {
	web_fetch: 'read a web page',
	web_search: 'search the web',
	read: 'read a file',
	glob: 'find files',
	grep: 'search the files',
	ls: 'list a folder',
	view_image: 'look at an image',
	save_memory: 'save a note',
	update_memory: 'change a note',
	delete_memory: 'delete a note',
	read_memory: 'look through notes',
	search_memory: 'look through notes',
	search_docs: 'search the documentation',
	search_tools: 'look for a tool',
	create_task: 'add a task',
	task_create: 'add a task',
	update_task: 'change a task',
	task_update: 'change a task',
	approve_plan: 'approve the plan',
	consult_advisor: 'ask an advisor',
	update_goal: 'change the goal',
	browser: 'use the browser',
	computer_use: 'use your computer',
}

/**
 * The action a tool stands for, in words a person uses: "read a web page", not "web fetch". A tool
 * from a connected tool server ("mcp__name__tool") is "use a connected tool"; any other name
 * reads as its own words.
 */
function plainName(name: string): string {
	const key = name.trim().toLowerCase()
	const known = TOOL_VERBS[key]
	if (known) return known
	if (/^mcp[_-]/.test(key)) return 'use a connected tool'
	return name.replace(/[_-]+/g, ' ').trim() || 'do this'
}

/** An argument's name as words: "max_results" reads as "max results". */
function plainKey(name: string): string {
	return name.replace(/[_-]+/g, ' ').trim() || 'value'
}

function sentenceCase(value: string): string {
	return value ? value[0]?.toUpperCase() + value.slice(1) : value
}

function clip(text: string): string {
	return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX)}…` : text
}

export function summarizeInput(input: unknown): { label: string; value: string }[] {
	if (!record(input)) {
		if (input === undefined || input === null) return []
		return [{ label: 'Input', value: clip(String(input)) }]
	}
	return Object.entries(input)
		.slice(0, 8)
		.map(([key, value]) => ({
			label: sentenceCase(plainKey(key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())),
			value:
				typeof value === 'string'
					? clip(value)
					: typeof value === 'number' || typeof value === 'boolean'
						? String(value)
						: clip(JSON.stringify(value) ?? ''),
		}))
}

/** The pieces of a file change a call carries in its own arguments, joined into one before and after. */
function fragmentOf(call: Call): { before: string; after: string } | undefined {
	const input = call.input
	if (!record(input)) return undefined
	const name = call.name.toLowerCase()
	const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
	if (name === 'write') {
		const body = text(input.content) ?? text(input.newStr)
		return body === undefined
			? undefined
			: { before: '', after: body.endsWith('\n') || body === '' ? body : `${body}\n` }
	}
	const pairs: { before: string; after: string }[] = []
	const edits = Array.isArray(input.edits) ? input.edits : [input]
	for (const edit of edits) {
		if (!record(edit)) continue
		const before = text(edit.old_string) ?? text(edit.oldStr)
		const after = text(edit.new_string) ?? text(edit.newStr)
		if (after === undefined) continue
		pairs.push({ before: before ?? '', after })
	}
	if (pairs.length === 0) return undefined
	// A fragment is not a whole file, so it ends in the newline a diff expects rather than
	// drawing "No newline at end of file" under every side.
	const joined = (parts: string[]) => {
		const text = parts.join('\n')
		return text === '' || text.endsWith('\n') ? text : `${text}\n`
	}
	return {
		before: joined(pairs.map((pair) => pair.before)),
		after: joined(pairs.map((pair) => pair.after)),
	}
}

function pathOf(call: Call): string | undefined {
	if (call.preview) return call.preview.path
	if (!record(call.input)) return undefined
	const path = call.input.path ?? call.input.file_path ?? call.input.filePath
	return typeof path === 'string' && path.trim() ? path : undefined
}

function counts(
	before: string,
	after: string,
	path: string,
	cut = false,
	reported?: { added?: number; removed?: number },
) {
	// The engine's own count of the whole change wins over counting what a cut preview holds.
	if (reported && (reported.added !== undefined || reported.removed !== undefined))
		return {
			added: reported.added ?? 0,
			removed: reported.removed ?? 0,
			...(cut ? { cut: true as const } : {}),
		}
	const totals = changeTotals([{ path, before, after, ...(cut ? { cut } : {}) }])
	return {
		added: totals.added,
		removed: totals.removed,
		...(totals.cut ? { cut: true as const } : {}),
	}
}

function fromPreview(preview: PermissionPreview) {
	return {
		path: preview.path,
		before: preview.before ?? '',
		after: preview.after,
		fragment: false,
	}
}

function palNameOf(call: Call, palNames?: ReadonlyMap<string, string>): string | undefined {
	const id = record(call.input) && typeof call.input.palId === 'string' ? call.input.palId : ''
	return palNames?.get(id)?.trim() || undefined
}

/** "Message to Review", or "Message to a Pal" while the Pal's name is unknown. */
function palMessageTitle(call: Call, palNames?: ReadonlyMap<string, string>): string {
	const name = palNameOf(call, palNames)
	return name ? `Message to ${name}` : 'Message to a Pal'
}

/** What saying yes to an application lets happen, and for how long. */
export function appAccessNote(apps: readonly string[]): string {
	const them = apps.join(' and ')
	return `Allow lets Namzu click, type and press keys in ${them} for the rest of this conversation without asking again. It still asks before it closes, deletes, sends or submits something. Access is to the whole application, every window in it. You can take it back from the conversation details. Allow once covers this step only.`
}

export function buildApprovalCard(
	permission: PermissionView,
	palNames?: ReadonlyMap<string, string>,
): ApprovalCardModel {
	if (permission.appRequest && permission.appRequest.apps.length > 0) {
		const apps = permission.appRequest.apps
		const browser = permission.appRequest.browser === true
		return {
			kind: 'other',
			title: browser
				? `Let Namzu click and type in ${apps.join(' and ')} in this conversation?`
				: `Allow Namzu to use ${apps.join(' and ')} in this conversation?`,
			appAccess: browser ? { apps, browser: true } : { apps },
			previewMissing: false,
			entries: [],
			destructive: false,
			others: [],
		}
	}
	const [first, ...rest] = permission.calls
	const others = rest.map((call) => cardTitle(call, palNames))
	if (!first) {
		return {
			kind: 'other',
			title: 'Allow this action?',
			previewMissing: false,
			entries: [],
			destructive: false,
			others,
		}
	}
	const name = first.name.toLowerCase()
	const destructive = permission.calls.some((call) => call.isDestructive)
	const path = pathOf(first)
	const input = record(first.input) ? first.input : undefined

	if (FILE_TOOLS.has(name) && path) {
		const fileName = baseName(path)
		const created = name === 'write' && first.preview?.before === null
		const kind: ApprovalKind = created ? 'create' : 'edit'
		const title = `${created ? 'Create' : name === 'write' ? 'Write' : 'Edit'} ${fileName}?`
		const write = name === 'write'
		if (first.preview) {
			const diff = fromPreview(first.preview)
			return {
				kind,
				title,
				fileName,
				path,
				diff,
				...counts(diff.before, diff.after, path, first.preview.truncated === true, first.preview),
				previewMissing: false,
				...(!created && diff.before === diff.after ? { unchanged: true } : {}),
				...(write ? { write, overwrites: !created } : {}),
				entries: [],
				destructive,
				others,
			}
		}
		const fragment = fragmentOf(first)
		return {
			kind,
			title,
			fileName,
			path,
			...(fragment
				? {
						diff: { path, ...fragment, fragment: true },
						...counts(fragment.before, fragment.after, path),
					}
				: {}),
			previewMissing: true,
			...(write ? { write } : {}),
			entries: [],
			destructive,
			others,
		}
	}

	if (DELETE_TOOLS.has(name) && path) {
		return {
			kind: 'delete',
			title: `Delete ${baseName(path)}?`,
			fileName: baseName(path),
			path,
			previewMissing: false,
			entries: [],
			destructive: true,
			others,
		}
	}

	if (first.settingChange) {
		const change = first.settingChange
		return {
			kind: 'other',
			title: `Change ${change.setting}?`,
			settingChange: change,
			previewMissing: false,
			entries: [
				{ label: 'Now', value: change.from },
				{ label: 'Change to', value: change.to },
			],
			destructive: false,
			others,
		}
	}

	if (name === BROWSER_WINDOW_TOOL) {
		const app = screenApp(first)
		const windowId = record(first.input) ? first.input.windowId : undefined
		const target = typeof windowId === 'string' ? `${app} window ${windowId}` : app
		return {
			kind: 'other',
			title: `Let Namzu click and type in ${target} in this conversation?`,
			screenMoment: { app, browser: true },
			previewMissing: false,
			entries: [],
			destructive: false,
			others,
		}
	}

	if (name === SCREEN_MOMENT_TOOL) {
		const app = screenApp(first)
		return {
			kind: 'other',
			title: `Let ${app} use your keyboard and mouse for a moment?`,
			screenMoment: { app },
			previewMissing: false,
			entries: [],
			destructive: false,
			others,
		}
	}

	if (name === PAL_MESSAGE_TOOL && typeof input?.body === 'string') {
		const body = input.body
		return {
			kind: 'other',
			title: palMessageTitle(first, palNames),
			message: body,
			...(palNameOf(first, palNames) ? { palName: palNameOf(first, palNames) } : {}),
			previewMissing: false,
			entries: [],
			destructive: false,
			others,
		}
	}

	const command = typeof input?.command === 'string' ? input.command : undefined
	if (command !== undefined && (COMMAND_TOOLS.has(name) || !input?.path)) {
		return {
			kind: 'command',
			title: 'Run this command?',
			command,
			previewMissing: false,
			entries: [],
			destructive,
			others,
		}
	}

	return {
		kind: 'other',
		title: `Allow Namzu to ${plainName(first.name)}?`,
		previewMissing: false,
		entries: summarizeInput(first.input),
		destructive,
		others,
	}
}

/** One-line title for a call that is only mentioned, not drawn. */
function cardTitle(call: Call, palNames?: ReadonlyMap<string, string>): string {
	const name = call.name.toLowerCase()
	if (name === PAL_MESSAGE_TOOL) return palMessageTitle(call, palNames)
	if (call.settingChange) return `Change ${call.settingChange.setting}`
	const path = pathOf(call)
	if (FILE_TOOLS.has(name) && path)
		return `${name === 'write' ? 'Write' : 'Edit'} ${baseName(path)}`
	if (DELETE_TOOLS.has(name) && path) return `Delete ${baseName(path)}`
	if (record(call.input) && typeof call.input.command === 'string')
		return `Run ${clip(call.input.command)}`
	return sentenceCase(plainName(call.name))
}

const FEEDBACK_PREFIX = 'The user declined this change and said: '
/** What the person can type, so the note plus its prefix still fits the wire limit. */
export const FEEDBACK_NOTE_MAX = PERMISSION_FEEDBACK_MAX - FEEDBACK_PREFIX.length

/** The text that reaches the model when the person redirects instead of just rejecting. */
export function declineFeedback(note: string): string {
	return `${FEEDBACK_PREFIX}${note.trim()}`
}

/** Why the card has no "before" to show, and what is shown instead, in plain words. */
export function previewNote(model: ApprovalCardModel): string {
	if (model.kind === 'create') return 'This creates a new file.'
	if (model.unchanged) return `No change to ${model.fileName ?? 'the file'}. It already holds this.`
	if (!model.diff) return 'Namzu couldn’t show a preview of this change.'
	return model.write
		? `Namzu couldn’t show what’s in ${model.fileName ?? 'the file'} now. This is what it wants to write.`
		: 'Namzu couldn’t show the whole file. This is the part it wants to change.'
}

/** The caution under a change that removes or replaces something, naming what it touches. */
export function approvalWarning(model: ApprovalCardModel): string {
	const file = model.fileName
	switch (model.kind) {
		case 'delete':
			return file ? `This deletes ${file}.` : 'This deletes a file.'
		case 'edit':
			if (file && model.overwrites) return `This replaces ${file}, which already exists.`
			if (file && model.write) return `This writes over ${file} if it already exists.`
			return file ? `This changes ${file}.` : 'This changes a file.'
		case 'command':
			return 'This command can change or remove files on your computer.'
		default:
			return 'This action can change or remove data.'
	}
}

/** Commands whose effect on a person's files is hard to take back. */
const RISKY_COMMAND =
	/(^|[\s;&|])(rm\s+-[a-z]*[rf]|rmdir|del\s|rd\s|sudo\s|mkfs|dd\s+if=|shred|truncate\s|chmod\s+-R|chown\s+-R)|git\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+.*--force)|>\s*\/dev\/sd/i

/** True when a command line looks like it deletes or overwrites data. */
export function riskyCommand(command: string): boolean {
	return RISKY_COMMAND.test(command)
}

/**
 * Tools that act on the person's screen or accounts rather than on the project's files. The first
 * look at the screen is asked about every time (the agent marks it), but the actions after it are
 * ordinary asks, so a standing yes would cover them: a card for one never offers it.
 */
const OUTSIDE_PROJECT_TOOLS = new Set(['computer_use', 'browser', 'browser_act'])

/** A call that changes nothing already on disk: a write to a path that held no file. */
function createsFile(call: Call): boolean {
	return call.name.toLowerCase() === 'write' && call.preview?.before === null
}

/**
 * Whether one call is too consequential for a standing "yes". Two different reasons:
 *
 * - The agent marked it `alwaysAsk`. It asks about such a call every time, so an
 *   "Allow for this conversation" given to it would approve only this request and leave nothing
 *   standing: offering the answer would promise what it does not do. This is read from the agent's
 *   word, never guessed from the tool's name.
 * - The standing yes would cover later calls of its kind with no card: it deletes, it looks like a
 *   command that deletes or overwrites, it reaches the screen or the web, or the agent flagged it
 *   destructive and it is not a brand-new file (a write whose before cannot be shown might replace
 *   one). The mark says nothing about a call that is not marked, so these name-based checks stay as
 *   they were: they are not a guess about what the agent asks, they are about what a standing yes
 *   would let through.
 */
function withholdsStandingYes(call: Call): boolean {
	if (call.alwaysAsk === true) return true
	const name = call.name.toLowerCase()
	if (DELETE_TOOLS.has(name) || OUTSIDE_PROJECT_TOOLS.has(name)) return true
	const command = record(call.input) ? call.input.command : undefined
	if (typeof command === 'string' && riskyCommand(command)) return true
	return call.isDestructive && !createsFile(call)
}

/**
 * What "Allow for this conversation" does, in the words the card and its screen-reader text use. The
 * agent keeps the answer as a latch for the rest of the conversation and then answers the ordinary
 * asks itself, deletes and commands included. It still asks about the few things that always need a
 * person (a run outside the sandbox, a path outside the project or a protected one, a catastrophic
 * removal, the first look at the screen and similar), and the text says so without listing them.
 */
export const CONVERSATION_ALLOWANCE_SCOPE =
	'Applies to this conversation only. Namzu stops asking about most actions in it, deletes and commands included, but still asks before the few things that always need you.'

/**
 * Whether the card may offer "Allow for this conversation". The agent keeps that answer for the rest
 * of the conversation and stops asking about ordinary calls, so the card offers it only on a request
 * that holds no call that deletes, overwrites, runs a risky command or reaches beyond the project,
 * and none the agent marks as one it always asks about (see {@link withholdsStandingYes}): the person
 * is never handed the standing yes on the one call where it would matter most, or one that would
 * not take.
 */
export function offersConversationAllowance(permission: PermissionView): boolean {
	return permission.calls.length > 0 && !permission.calls.some(withholdsStandingYes)
}

export interface ApprovalRuleDraft {
	tool: string
	pattern: string
	target: string
}

/** Suggest a rule only when the settings matcher can name the reviewed input literally. */
export function approvalRuleDraft(
	permission: PermissionView,
	folder?: string,
): ApprovalRuleDraft | undefined {
	const [call] = permission.calls
	if (!call || permission.calls.length !== 1 || withholdsStandingYes(call)) return undefined
	if (!record(call.input)) return undefined

	const { command, path, url } = call.input
	if (
		call.name === 'bash' &&
		typeof command === 'string' &&
		command.trim() === command &&
		/^[\p{L}\p{N}_./-]+(?: +[\p{L}\p{N}_./-]+)*$/u.test(command) &&
		call.input.dangerously_disable_sandbox !== true
	) {
		return { tool: call.name, pattern: command, target: command }
	}
	if (
		call.name === 'write' &&
		call.preview?.before === null &&
		!call.preview.truncated &&
		typeof path === 'string' &&
		path.trim() === path &&
		path !== '' &&
		!path.startsWith('~') &&
		!path
			.replace(/^\.[\\/]/u, '')
			.split(/[\\/]/u)
			.some((part) => part === '.' || part === '..') &&
		!/[*?{}\[\]()<>\r\n]/u.test(path)
	) {
		if ((folder?.startsWith('/') || path.startsWith('/')) && path.includes('\\')) return undefined
		const absolutePath = fullPath(path, folder).replaceAll('\\', '/')
		const previewPath = call.preview.path.replaceAll('\\', '/')
		if (
			absolutePath !== previewPath ||
			/[*?{}\[\]()<>\r\n]/u.test(absolutePath) ||
			absolutePath.trimEnd() !== absolutePath ||
			absolutePath.endsWith('/')
		)
			return undefined
		const pattern = /^[A-Za-z]:\//u.test(absolutePath)
			? absolutePath
			: /^\/[^/]/u.test(absolutePath)
				? `/${absolutePath}`
				: undefined
		if (pattern) return { tool: call.name, pattern, target: absolutePath }
	}
	if (
		call.name === 'web_fetch' &&
		typeof url === 'string' &&
		/^https?:\/\/[^\s*?\\#]+$/u.test(url)
	) {
		const parsed = URL.canParse(url) ? new URL(url) : undefined
		if (parsed && !parsed.username && !parsed.password)
			return { tool: call.name, pattern: url, target: url }
	}
	return undefined
}

/**
 * Whether a bare Enter must not be one keystroke from running the request: a delete, a command that
 * looks like it deletes, or another tool the agent flagged destructive. The card then puts the
 * keyboard on Reject. A file write keeps Enter on Accept even when it replaces a file, because the
 * card already says so in its warning and the diff shows what changes.
 */
export function rejectsFirst(model: ApprovalCardModel, permission: PermissionView): boolean {
	if (model.kind === 'delete') return true
	// The person is using the keyboard when this card appears, so a stray Enter must not allow it.
	if (model.screenMoment || model.appAccess) return true
	return permission.calls.some((call) => {
		if (DELETE_TOOLS.has(call.name.toLowerCase())) return true
		const command = record(call.input) ? call.input.command : undefined
		if (typeof command === 'string' && riskyCommand(command)) return true
		return model.kind === 'other' && call.isDestructive
	})
}

/**
 * Where a command runs, the one fact the foot of its card states. Nothing for any other card: a
 * file change already names its target in the question, and a flag says what is risky about it.
 */
export function approvalConsequence(
	model: ApprovalCardModel,
	folder?: string,
	projectName?: string,
): string | undefined {
	if (model.kind !== 'command') return undefined
	// The project's name when there is one; its folder, shortened, when there is not.
	const where = projectName?.trim() || (folder?.trim() ? displayPath(folder) : undefined)
	return where ? `Runs in ${where}.` : 'Runs on your computer.'
}

/** The full path the sentence above shortens, for the tooltip. */
export function approvalConsequenceTitle(
	model: ApprovalCardModel,
	folder?: string,
): string | undefined {
	if (model.kind === 'command') return folder?.trim() || undefined
	return model.path ? fullPath(model.path, folder) : undefined
}

/**
 * What a request waiting for an answer is about, as the one line of the turn in flight says it:
 * "Waiting to edit session.ts", "Waiting to run command". Built from the request's own call, so it
 * names the action before any row for it exists.
 */
export function waitingLabel(permission: PermissionView | undefined): string {
	const first = permission?.calls[0]
	if (!permission || !first) return 'Waiting for your decision'
	const model = buildApprovalCard(permission)
	if (model.screenMoment || model.appAccess || model.settingChange)
		return 'Waiting for your decision'
	switch (model.kind) {
		case 'command':
			return 'Waiting to run command'
		case 'create':
			return `Waiting to create ${model.fileName ?? 'a file'}`
		case 'delete':
			return `Waiting to delete ${model.fileName ?? 'a file'}`
		case 'edit':
			return `Waiting to ${first.name.toLowerCase() === 'write' ? 'write' : 'edit'} ${model.fileName ?? 'a file'}`
		default:
			return `Waiting to ${plainName(first.name)}`
	}
}

const ELEVATED_COMMAND = /(^|[\s;&|(])sudo\s/i

/** True when a command line asks for elevated rights. */
export function elevatedCommand(command: string): boolean {
	return ELEVATED_COMMAND.test(command)
}

/** An absolute path with its `.` and `..` segments resolved; `undefined` when it climbs above the root. */
function collapseDots(path: string): string | undefined {
	const text = path.replace(/\\/g, '/')
	const drive = /^[A-Za-z]:(?=\/|$)/.exec(text)?.[0] ?? ''
	const parts: string[] = []
	for (const part of text.slice(drive.length).split('/')) {
		if (part === '' || part === '.') continue
		if (part === '..') {
			if (parts.length === 0) return undefined
			parts.pop()
		} else parts.push(part)
	}
	return `${drive}/${parts.join('/')}`
}

/**
 * True when a path lies outside the project folder: absolute and not under it, or relative and
 * stepping out through `..`. Unknown (false) without a folder, so nothing is claimed.
 */
export function outsideProject(path: string, folder?: string): boolean {
	if (!folder?.trim()) return false
	const text = path.replace(/\\/g, '/')
	// A home-relative path is not claimed either way: the screen does not know whose home it is.
	if (text.startsWith('~')) return false
	const absolute = text.startsWith('/') || /^[A-Za-z]:\//.test(text)
	if (absolute) {
		const resolved = collapseDots(text)
		// A path that climbs above the root cannot be judged inside anything.
		return (
			resolved === undefined ||
			projectRelative(resolved, collapseDots(folder) ?? folder) === undefined
		)
	}
	let depth = 0
	for (const part of text.split('/')) {
		if (part === '' || part === '.') continue
		if (part === '..') depth -= 1
		else depth += 1
		if (depth < 0) return true
	}
	return false
}

/**
 * The facts the request carries about what saying yes would do that a person should not miss, in
 * the order they matter. Each is read from the request itself (the call's own name, path, command
 * and the agent's marks), never from the model's description of its action. The card draws them
 * straight after the question with a warning mark; a card with none draws none.
 */
export function approvalFlags(
	model: ApprovalCardModel,
	permission: PermissionView,
	folder?: string,
): string[] {
	if (model.screenMoment || model.appAccess) return []
	const flags: string[] = []
	if (permission.calls.some((call) => call.alwaysAsk === true))
		flags.push('Namzu asks about this every time, whatever you allowed before.')
	const paths = permission.calls.flatMap((call) => {
		const path = pathOf(call)
		return path ? [path] : []
	})
	if (paths.some((path) => outsideProject(path, folder))) flags.push('Outside the project folder.')
	if (model.kind === 'delete') flags.push(approvalWarning(model))
	else if (model.kind === 'edit' && !model.unchanged && (model.overwrites || model.write))
		flags.push(approvalWarning(model))
	else if (model.kind === 'command' && model.command !== undefined) {
		if (elevatedCommand(model.command)) flags.push('Runs as administrator.')
		if (riskyCommand(model.command)) flags.push('Looks like it deletes or overwrites files.')
		else if (model.destructive) flags.push(approvalWarning(model))
	} else if (model.kind === 'other' && model.destructive) flags.push(approvalWarning(model))
	// A command in any other call of the request is judged the same way, so a harmless first call
	// does not hide the one behind it.
	for (const call of permission.calls) {
		const command = record(call.input) ? call.input.command : undefined
		if (typeof command !== 'string' || command === model.command) continue
		if (elevatedCommand(command) && !flags.includes('Runs as administrator.'))
			flags.push('Runs as administrator.')
		if (
			riskyCommand(command) &&
			!flags.includes('Looks like it deletes or overwrites files.') &&
			!flags.includes(approvalWarning(model))
		)
			flags.push('Looks like it deletes or overwrites files.')
	}
	return flags
}

/**
 * What happens to a message once the person approves it: it is delivered to the Pal's inbox, and
 * the person starts the Pal afterwards. A Pal that is already running picks it up at its next step.
 */
export function palMessageNote(name: string | undefined, running = false): string {
	const owner = name ? `${name}’s` : 'the Pal’s'
	const pal = name ?? 'the Pal'
	if (running) return `Goes to ${owner} inbox. ${pal} will read it at its next step.`
	return `Goes to ${owner} inbox. You can start ${pal} after sending, and it will read the message on its own computer.`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ApprovalDetailGroup {
	/** Names the call when a request carries several; absent for a single call. */
	title?: string
	entries: { label: string; value: string }[]
}

function detailValue(value: unknown): string {
	if (typeof value === 'boolean') return value ? 'Yes' : 'No'
	if (typeof value === 'string') return clip(value)
	if (typeof value === 'number') return String(value)
	if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? 'item' : 'items'}`
	if (record(value)) {
		const count = Object.keys(value).length
		return `${count} ${count === 1 ? 'setting' : 'settings'}`
	}
	return ''
}

/**
 * What Details shows for a request: one labelled field per argument, never the raw keys and JSON.
 * An identifier carries no meaning for a person, so it is dropped, and a Pal's id reads as its name.
 */
export function approvalDetails(
	calls: readonly Call[],
	palNames?: ReadonlyMap<string, string>,
): ApprovalDetailGroup[] {
	return calls.map((call) => {
		const entries: ApprovalDetailGroup['entries'] = []
		const input = call.input
		// A settings change is already said in full on the card; its input holds a key, not words.
		if (call.settingChange) {
			return calls.length > 1 ? { title: cardTitle(call, palNames), entries } : { entries }
		}
		if (record(input)) {
			for (const [key, value] of Object.entries(input).slice(0, 12)) {
				const label = sentenceCase(plainKey(key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()))
				if (key === 'palId' && typeof value === 'string') {
					const name = palNames?.get(value)
					if (name) entries.push({ label: 'To', value: name })
					continue
				}
				if (typeof value === 'string' && UUID.test(value)) continue
				if (/^id$|\bid$/i.test(label) && typeof value === 'string') continue
				const shown = detailValue(value)
				if (shown !== '') entries.push({ label: key === 'body' ? 'Message' : label, value: shown })
			}
		} else if (input !== undefined && input !== null) {
			entries.push({ label: 'Input', value: clip(String(input)) })
		}
		return calls.length > 1 ? { title: cardTitle(call, palNames), entries } : { entries }
	})
}
