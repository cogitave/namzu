import { stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { walkFilesLocally } from '../../sandbox/file-walk.js'
import type { SandboxWalkFilesOptions, SandboxWalkSummary } from '../../types/sandbox/index.js'
import { defineTool } from '../defineTool.js'
import { resolveWithin, resolveWithinAny, resolveWithinAnyReal, toolRoots } from '../paths.js'
import { refuseSandboxHomePath, relativePosix, resolveWithinPosix } from '../posix-path.js'
import { searchSample } from '../search-sample.js'
import {
	SEARCH_BUDGET_MS,
	SEARCH_TOOL_TIMEOUT_MS,
	hostDisplayPath,
	ignoredHint,
	isEntryLimit,
	isReadDenied,
	missingSearchRoot,
	openSearchBudget,
	plural,
	quoteControlPath,
	stoppedNotice,
} from './search-support.js'

const MAX_GLOB_RESULTS = 500

/**
 * Matches a host search collects before it sorts them newest first. Every one is
 * stat'ed, so this bounds that pass; past it the notice says "at least".
 */
const MAX_GLOB_COLLECTED = 10_000

const inputSchema = z.object({
	pattern: z
		.string()
		.min(1)
		.max(4096)
		.describe(
			'File glob relative to path. "*" lists immediate files; "**/*.ts" explicitly searches subdirectories. Supports braces and character classes. Known file paths can be read directly without discovery.',
		),
	path: z
		.string()
		.optional()
		.describe(
			'Directory to search in. Defaults to the working directory. Choose the narrowest relevant directory.',
		),
	include_hidden: z
		.boolean()
		.optional()
		.describe(
			'Include hidden files and directories in wildcard matches. Default: true. Version-control directories are always skipped.',
		),
	include_ignored: z
		.boolean()
		.optional()
		.describe(
			'Also return files that .gitignore and .ignore rules exclude, such as build output and dependencies. Default: false.',
		),
})

/** Keep the pattern in the selected directory's coordinate system. */
function relativePattern(pattern: string, root: string, sandboxed: boolean): string {
	let result = sandboxed ? pattern : pattern.split(sep).join('/')
	if (result.split('/').includes('..')) {
		throw new Error(
			'Glob pattern escapes the search directory through "..". Choose a contained path and a relative pattern.',
		)
	}
	if (sandboxed ? result.startsWith('/') : isAbsolute(pattern)) {
		const contained = sandboxed ? resolveWithinPosix(root, result) : resolveWithin(root, pattern)
		result = sandboxed
			? relativePosix(root, contained)
			: relative(root, contained).split(sep).join('/')
	}
	while (result.startsWith('./')) result = result.slice(2)
	return result || '.'
}

export const GlobTool = defineTool({
	name: 'glob',
	description:
		'Finds regular files by glob pattern in a bounded search. "*" searches one directory; use "**" explicitly for recursive discovery. Skips files that .gitignore and .ignore rules exclude unless include_ignored is set, and files the read rules of the session deny. Returns at most 500 paths, newest first, and says how many matched when a result is limited or a search stopped early. Does not follow symlinks. To search inside files, use grep.',
	inputSchema,
	category: 'filesystem',
	// Declared so a path outside the turn's roots can be reviewed before the
	// call runs, rather than refused after. See `ToolDefinition.pathArgument`.
	pathArgument: 'path',
	permissions: ['file_read'],
	readOnly: true,
	destructive: false,
	concurrencySafe: true,
	timeoutMs: SEARCH_TOOL_TIMEOUT_MS,

	presentCall(input) {
		if (typeof input.pattern !== 'string') return undefined
		return {
			kind: 'generic',
			label: `Find ${input.pattern} in ${input.path ?? '.'}`,
			presentation: 'activity',
			activity: 'exploration',
			facts: {
				kind: 'list',
				pattern: input.pattern,
				...(input.path !== undefined ? { path: input.path } : {}),
			},
		}
	},

	async execute(input, context) {
		context.abortSignal?.throwIfAborted()
		const sandbox = context.sandbox
		if (sandbox) refuseSandboxHomePath(input.path)
		const lexicalRoot = sandbox
			? resolveWithinPosix(sandbox.rootDir, input.path)
			: resolveWithinAny(toolRoots(context), input.path)
		const root = sandbox ? lexicalRoot : await resolveWithinAnyReal(toolRoots(context), input.path)
		if (!sandbox && (await missingSearchRoot(root))) {
			return { success: false, output: '', error: `search path does not exist: ${lexicalRoot}` }
		}
		const pattern = relativePattern(input.pattern, lexicalRoot, sandbox !== undefined)
		const walkSandbox = sandbox?.walkFiles?.bind(sandbox)
		if (sandbox && !walkSandbox) {
			return {
				success: false,
				output: '',
				error:
					'This sandbox does not support bounded file discovery (Sandbox.walkFiles). Update its adapter or use an available directory-listing command inside the sandbox.',
			}
		}
		const budget = openSearchBudget(context.abortSignal)
		let summary: SandboxWalkSummary | undefined
		const options: SandboxWalkFilesOptions = {
			pattern,
			signal: budget.signal,
			// On the host every match is collected (up to the file bound), so the cap keeps
			// the newest files; a sandbox reports no times, so it stops at the cap.
			maxEntries: sandbox ? MAX_GLOB_RESULTS + 1 : MAX_GLOB_COLLECTED + 1,
			includeHidden: input.include_hidden ?? true,
			respectIgnore: input.include_ignored !== true,
			onSummary: (value) => {
				summary = value
			},
		}
		const entries = walkSandbox ? walkSandbox(root, options) : walkFilesLocally(root, options)
		const found: { shown: string; host?: string }[] = []
		let capped = false
		let timedOut = false
		let legacyEntryLimit = false
		let failure: string | undefined
		try {
			for await (const entry of entries) {
				budget.signal.throwIfAborted()
				const absolute = sandbox
					? resolveWithinPosix(root, entry.path)
					: resolveWithin(root, entry.path)
				if (isReadDenied(context, absolute, sandbox?.rootDir)) continue
				if (found.length === (sandbox ? MAX_GLOB_RESULTS : MAX_GLOB_COLLECTED)) {
					capped = true
					break
				}
				// Readers resolve relative input against the original working path,
				// which may be a symlink. Project back through the selected alias
				// before relativizing so added directories remain reachable.
				found.push(
					sandbox
						? { shown: relativePosix(sandbox.rootDir, absolute) }
						: {
								shown: hostDisplayPath(
									context.workingDirectory,
									join(lexicalRoot, relative(root, absolute)),
								),
								host: absolute,
							},
				)
			}
		} catch (error) {
			if (context.abortSignal?.aborted) throw error
			if (budget.expired()) timedOut = true
			else if (isEntryLimit(error)) legacyEntryLimit = true
			else failure = error instanceof Error ? error.message : String(error)
		} finally {
			budget.close()
		}
		const totalFound = found.length
		let files: string[]
		if (sandbox) {
			files = found.map((entry) => entry.shown)
		} else {
			// A timed-out search is already over; sorting what it found must not
			// be cancelled by the same spent budget, only by the caller.
			files = (await sortNewestFirst(found, context.abortSignal)).map((entry) => entry.shown)
		}
		const overCap = files.length > MAX_GLOB_RESULTS
		if (overCap) files = files.slice(0, MAX_GLOB_RESULTS)
		const endState = summary as SandboxWalkSummary | undefined
		const entryLimit = endState?.stopped === 'entry-limit' || legacyEntryLimit
		const incomplete = timedOut || entryLimit
		if (timedOut && files.length === 0) {
			return {
				success: false,
				output: '',
				error: `Search timed out after ${SEARCH_BUDGET_MS / 1000} seconds with no matches. Try a more specific path or pattern.`,
			}
		}
		const notices = [
			...(sandbox && capped
				? [
						`(Showing the first ${plural(MAX_GLOB_RESULTS, 'matching file')}; more match. Narrow the pattern or path to see the rest.)`,
					]
				: []),
			...(!sandbox && overCap
				? [
						`(Showing the ${plural(MAX_GLOB_RESULTS, 'newest matching file')} of ${capped || incomplete ? 'at least ' : ''}${totalFound.toLocaleString('en-US')} that matched. Narrow the pattern or path to see the rest.)`,
					]
				: []),
			...(incomplete ? [stoppedNotice(timedOut ? 'time' : 'entries', endState?.visited)] : []),
			...(failure ? [`[Search incomplete: ${failure}]`] : []),
		]
		const ignored = endState?.ignoredDirectories ?? 0
		const hint = ignored > 0 ? `\n${ignoredHint(ignored)}` : ''
		const sample = searchSample()
		if (!sandbox) for (const file of files.slice(0, 20)) sample.add(file)
		const empty = `No files found matching pattern "${input.pattern}" in ${root}${hint}`
		return {
			success: failure === undefined,
			output: [...files.map(quoteControlPath), ...notices].join('\n') || empty,
			data: {
				count: files.length,
				total: totalFound,
				files,
				truncated: capped || overCap || incomplete,
				...(sandbox ? { sandboxed: true } : {}),
			},
			facts: {
				kind: 'list',
				pattern: input.pattern,
				...(input.path !== undefined ? { path: input.path } : {}),
				...(sample.entries.length ? { sample: sample.entries } : {}),
				count: files.length,
				truncated: capped || overCap || incomplete,
				...(capped || overCap ? { limited: true } : {}),
				...(incomplete ? { incomplete: true } : {}),
			},
			...(failure ? { error: failure } : {}),
		}
	},
})

/**
 * Newest modification first; ties by path. A file that cannot be stat'ed sorts
 * as oldest. Stats run in small batches so a cancelled call stops promptly.
 */
async function sortNewestFirst<T extends { shown: string; host?: string }>(
	files: readonly T[],
	signal?: AbortSignal,
): Promise<T[]> {
	const stamped: { file: T; mtime: number }[] = []
	for (let i = 0; i < files.length; i += 256) {
		signal?.throwIfAborted()
		const batch = files.slice(i, i + 256)
		stamped.push(
			...(await Promise.all(
				batch.map(async (file) => {
					if (file.host === undefined) return { file, mtime: 0 }
					try {
						return { file, mtime: (await stat(file.host)).mtimeMs }
					} catch {
						return { file, mtime: 0 }
					}
				}),
			)),
		)
	}
	return stamped
		.sort(
			(a, b) =>
				b.mtime - a.mtime ||
				(a.file.shown < b.file.shown ? -1 : a.file.shown > b.file.shown ? 1 : 0),
		)
		.map((entry) => entry.file)
}
