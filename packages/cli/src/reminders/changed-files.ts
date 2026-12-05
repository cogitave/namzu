import { open, stat } from 'node:fs/promises'
import { basename, isAbsolute, relative } from 'node:path'

import { type FileReadTracker, type Message, resolveWithinAnyReal } from '@namzu/sdk'
import { structuredPatch } from 'diff'

import { frameReminder } from './frame.js'

/**
 * Files the model read whole that someone else has since changed.
 *
 * An edit against a file that moved under the model is refused, which costs a
 * turn and tells the model only that its copy is stale. This says so first, with
 * what changed, so the model plans against the file as it is now and does not
 * put the old text back. A notice is not a full read: it may omit content or
 * show only a diff. Keep the mutation ledger unchanged until a real read
 * supplies the current file, even when the notice is delivered only once.
 */

// The tracker retains at most 512 Ki characters. UTF-8 needs at most four
// bytes per character; larger files cannot equal a retained body. Read one
// sentinel byte beyond the ceiling so growth after stat cannot allocate freely.
const MAX_COMPARISON_BYTES = 2 * 1024 * 1024

async function comparisonBody(path: string, size: number): Promise<string | undefined> {
	if (size > MAX_COMPARISON_BYTES) return undefined
	const file = await open(path, 'r')
	try {
		const buffer = Buffer.alloc(MAX_COMPARISON_BYTES + 1)
		let used = 0
		while (used < buffer.length) {
			const { bytesRead } = await file.read(buffer, used, buffer.length - used, used)
			if (bytesRead === 0) break
			used += bytesRead
		}
		return used > MAX_COMPARISON_BYTES ? undefined : buffer.toString('utf8', 0, used)
	} finally {
		await file.close()
	}
}

/** Unchanged lines shown around each changed part. */
export const CHANGED_FILE_CONTEXT_LINES = 8
/** Most characters of changed text for one file. */
export const CHANGED_FILE_MAX_CHARS = 8192
/** Most characters of complete reminders per request, including names, frames and separators. */
export const CHANGED_FILES_TOTAL_MAX_CHARS = 16384
/** A diff that takes longer than this is not shown; the notice then says to read the file. */
const DIFF_TIMEOUT_MS = 2000

const SECRET_NAME =
	/^(\.env(\..*)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|credentials(\..*)?)$/i
const SECRET_EXTENSION = /\.(pem|key|p12|pfx|keystore|jks)$/i

/** Whether the text of a file with this name stays out of a reminder, which the transcript keeps. */
export function keepsContentOut(path: string): boolean {
	const name = basename(path)
	return SECRET_NAME.test(name) || SECRET_EXTENSION.test(name)
}

/**
 * The changed parts of a file as the model should see them now: the new-side
 * lines of each changed part with eight lines of context and their line
 * numbers, parts separated by `...`, within both the file and remaining total
 * budget, including the truncation marker.
 */
export function changedSnippet(
	before: string,
	after: string,
	maxChars = CHANGED_FILE_MAX_CHARS,
): string {
	const limit = Math.max(0, Math.min(CHANGED_FILE_MAX_CHARS, maxChars))
	if (limit === 0) return ''
	const patch = structuredPatch('a', 'a', before, after, undefined, undefined, {
		context: CHANGED_FILE_CONTEXT_LINES,
		timeout: DIFF_TIMEOUT_MS,
	})
	if (patch === undefined) return ''
	const parts = patch.hunks.map((hunk) => {
		let line = hunk.newStart
		const rows: string[] = []
		for (const row of hunk.lines) {
			if (row.startsWith('\\') || row.startsWith('-')) continue
			// Same shape as the read tool's numbered lines: right-aligned number, then an
			// arrow, so a tab in the file's own indentation is never mistaken for it.
			rows.push(`${String(line).padStart(6)}→${row.slice(1)}`)
			line++
		}
		return rows.join('\n')
	})
	const text = parts.join('\n...\n')
	if (text.length <= limit) return text
	const marker = '\n... [more lines not shown; read the file for the rest] ...'
	if (marker.length >= limit) return ''
	const room = limit - marker.length
	const cut = text.lastIndexOf('\n', room)
	const kept = text.slice(0, cut > 0 ? cut : room)
	return `${kept}${marker}`
}

function notice(shown: string, snippet: string): string {
	const head = `${shown} changed on disk since you last read it. That is usually deliberate: treat the file as it is now and do not put the old text back. If the change looks wrong, say so instead of undoing it; otherwise there is no need to mention it.`
	return snippet === ''
		? `${head} The changes are not shown here; read the file if you need its current content.`
		: `${head} The changed parts, with line numbers:\n${snippet}`
}

/** When each file was last compared, so a quiet file costs a stat and not a read. */
const compared = new WeakMap<object, Map<string, { stamp: string; before: string }>>()
/**
 * The body of each file as last accounted for: said once in a notice, or written
 * by this session's own shell. A change from the same baseline is said once, regardless of modification time.
 */
const acknowledged = new WeakMap<
	object,
	Map<string, { before: string; after: string | undefined }>
>()
/** The shell calls already weighed, so each is attributed to one pass only. */
const weighed = new WeakMap<object, Set<string>>()

/** The commands of shell calls in this conversation that no earlier pass has weighed. */
function newShellCommands(tracker: object, messages: readonly Message[] | undefined): string[] {
	if (!messages) return []
	let done = weighed.get(tracker)
	if (!done) {
		done = new Set()
		weighed.set(tracker, done)
	}
	const commands: string[] = []
	for (const message of messages) {
		if (message.role !== 'assistant') continue
		for (const call of message.toolCalls ?? []) {
			if (call.function?.name !== 'bash' || done.has(call.id)) continue
			done.add(call.id)
			try {
				const input = JSON.parse(call.function.arguments) as {
					command?: unknown
				}
				if (typeof input.command === 'string') commands.push(input.command)
			} catch {
				// An unreadable call names no file; it cannot claim one.
			}
		}
	}
	return commands
}

/** Whether `name` stands in the command as a whole path token, not as a piece of another word or name. */
function mentions(command: string, name: string): boolean {
	if (name === '') return false
	let from = 0
	for (;;) {
		const at = command.indexOf(name, from)
		if (at < 0) return false
		const before = command[at - 1]
		const after = command[at + name.length]
		// `a.ts` is not in `data.ts`, `a.tsx` or `a.ts.bak`; `src/a.ts` and `./a.ts` do hold it.
		const startsToken = before === undefined || !/[\w.-]/.test(before) || name.startsWith('/')
		const endsToken = after === undefined || !/[\w-]/.test(after)
		const endsAtDot = after === '.' && /\w/.test(command[at + name.length + 1] ?? '')
		if (startsToken && endsToken && !endsAtDot) return true
		from = at + 1
	}
}

/** Commands that only look: a file they name is read, not written. */
const READ_ONLY_COMMANDS = new Set(
	'cat head tail less more nl wc stat file ls ll du diff cmp grep egrep fgrep rg ag sort uniq cut tr echo printf test [ [[ true which type sha256sum sha1sum md5sum shasum xxd hexdump od strings'.split(
		' ',
	),
)
const READ_ONLY_GIT = new Set(
	'diff log show status blame grep ls-files ls-tree cat-file rev-parse describe shortlog'.split(
		' ',
	),
)

/**
 * Whether a command could have written a file it names. One that is made only of
 * looking commands, with no redirect into a file, could not: a file it names was
 * read, and a change to it came from somewhere else.
 */
function mayWrite(command: string): boolean {
	// Redirects that discard or merge output are not writes to a file.
	const bare = command.replace(/\d*>&\d+|&>\s*\/dev\/null|\d*>\s*\/dev\/null/g, '')
	if (/>/.test(bare)) return true
	for (const segment of bare.split(/\|\||&&|[|;&\n]/)) {
		const words = segment
			.trim()
			.split(/\s+/)
			.filter((word) => word !== '' && !/^\w+=/.test(word))
		const verb = words[0]
		if (verb === undefined) continue
		if (verb === 'git') {
			if (!READ_ONLY_GIT.has(words.find((w, i) => i > 0 && !w.startsWith('-')) ?? '')) return true
			continue
		}
		if (verb === 'find' && /\s-(exec|execdir|delete|fprint\w*|ok)\b/.test(segment)) return true
		if (verb === 'sed' && /\s-\w*i/.test(segment)) return true
		if (!READ_ONLY_COMMANDS.has(verb.replace(/^.*\//, '')) && verb !== 'find' && verb !== 'sed')
			return true
	}
	return false
}

/**
 * Whether a shell command that may have written things names the file: by its
 * path, its path from the working folder, or its name as a whole token.
 */
function namesFile(command: string, path: string, cwd: string): boolean {
	if (!mayWrite(command)) return false
	const rel = relative(cwd, path)
	const arguments_ = withoutProgramNames(command)
	return (
		mentions(arguments_, path) ||
		(rel !== '' && !rel.startsWith('..') && mentions(arguments_, rel)) ||
		mentions(arguments_, basename(path))
	)
}

/** The command with the program each part runs blanked out: a file named `go` is not `go test`. */
function withoutProgramNames(command: string): string {
	return command.replace(/(^|\|\||&&|[|;&\n])(\s*(?:\w+=\S*\s+)*)(\S+)/g, '$1$2 ')
}

export interface ChangedFilesInput {
	readonly tracker: Pick<FileReadTracker, 'fullBody' | 'fullBodyPaths' | 'recordDriftObserved'> &
		Partial<Pick<FileReadTracker, 'hasRead'>>
	readonly restoredBodies?: ReadonlyMap<string, string>
	/** Roots shared with the tools, including a sandbox's mounted working directory. */
	readonly roots?: readonly string[]
	/** At turn entry, give one path-only notice and ask the model to re-read. */
	readonly summary?: boolean
	/** Paths in the notice are shown relative to this directory when they lie under it. */
	readonly cwd: string
	/**
	 * The conversation as this request will send it. A file a shell call of this
	 * session named and that changed since the last pass was written by that call,
	 * so it is the model's own change and no notice is owed.
	 */
	readonly messages?: readonly Message[]
}

/** Report observed files that changed, batched at turn entry and with diffs when available between requests. */
export async function changedFileReminders(input: ChangedFilesInput): Promise<string[]> {
	const { tracker } = input
	if (!tracker.fullBodyPaths || !tracker.fullBody) return []
	let seen = compared.get(tracker)
	if (!seen) {
		seen = new Map()
		compared.set(tracker, seen)
	}
	const firstPass = !acknowledged.has(tracker)
	let said = acknowledged.get(tracker)
	if (!said) {
		said = new Map()
		acknowledged.set(tracker, said)
	}
	const commands = newShellCommands(tracker, input.messages)
	const out: string[] = []
	const changed: string[] = []
	const named = new Set<string>()
	let shownChars = 0
	const summary = (paths: readonly string[]) =>
		frameReminder(
			'changed-file',
			`Files you read earlier changed outside this session: ${paths.join(', ')}. Re-read before relying on their content.`,
		)
	const keys = new Set([...tracker.fullBodyPaths(), ...(input.restoredBodies?.keys() ?? [])])
	for (const key of keys) {
		const live = tracker.fullBody(key)
		const before = live ?? (tracker.hasRead?.(key) ? undefined : input.restoredBodies?.get(key))
		if (before === undefined) continue
		const path = input.roots
			? await resolveWithinAnyReal(input.roots, key).catch(() => undefined)
			: isAbsolute(key)
				? key
				: undefined
		if (!path) continue
		let after: string | undefined
		try {
			const info = await stat(path)
			if (!info.isFile()) continue
			const stamp = `${info.dev}:${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`
			const previous = seen.get(key)
			if (previous?.stamp === stamp && previous.before === before) continue
			after = await comparisonBody(path, info.size)
			seen.set(key, { stamp, before })
		} catch (error) {
			seen.delete(key)
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue
		}
		if (
			after === before ||
			(live === undefined &&
				before !== '' &&
				after &&
				after.replace(/\n$/, '') === before.replace(/\n$/, ''))
		) {
			said.delete(key)
			continue
		}
		const previousNotice = said.get(key)
		if (previousNotice?.before === before && previousNotice.after === after) continue
		if (
			after !== undefined &&
			!(input.summary && firstPass) &&
			commands.some((command) => namesFile(command, path, input.cwd))
		) {
			// The ledger still holds the old body. A later mutation needs a real read.
			said.set(key, { before, after })
			tracker.recordDriftObserved?.(key)
			continue
		}
		tracker.recordDriftObserved?.(key)
		const rel = relative(input.cwd, path)
		const shown = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path
		if (input.summary) {
			// Keep line breaks and reminder markup in a filename from becoming instructions.
			const label = shown.replace(
				/[<>\p{Cc}]/gu,
				(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
			)
			if (!named.has(label)) {
				if (summary([...changed, label]).length > CHANGED_FILES_TOTAL_MAX_CHARS) {
					seen.delete(key)
					continue
				}
				named.add(label)
				changed.push(label)
			}
			said.set(key, { before, after })
			continue
		}
		const separator = out.length === 0 ? 0 : 1
		const remaining = CHANGED_FILES_TOTAL_MAX_CHARS - shownChars - separator
		const plain = frameReminder('changed-file', notice(shown, ''))
		if (plain.length > remaining) {
			// A withheld notice is still owed, even if the file never changes again.
			seen.delete(key)
			continue
		}
		const overhead = frameReminder('changed-file', notice(shown, ' ')).length - 1
		const snippet =
			after === undefined || keepsContentOut(path) || before === ''
				? ''
				: changedSnippet(before, after, remaining - overhead)
		const text = snippet === '' ? plain : frameReminder('changed-file', notice(shown, snippet))
		shownChars += separator + text.length
		out.push(text)
		said.set(key, { before, after })
	}
	return changed.length > 0 ? [summary(changed)] : out
}
