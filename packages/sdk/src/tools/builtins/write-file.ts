import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { ToolContext, ToolResult } from '../../types/tool/index.js'
import type { ToolFacts } from '../../types/tool/presentation.js'
import { defineTool } from '../defineTool.js'
import { resolveAllowedFile, resolveWithinAnyReal, toolRoots } from '../paths.js'
import { refuseSandboxHomePath } from '../posix-path.js'
import { atomicWriteFile } from './atomic-write-file.js'
import { clip } from './classifier-input.js'
import { fingerprintContent, staleFileError } from './content-fingerprint.js'
import { withFileMutationLock } from './file-mutation-lock.js'
import { fileWriteResult } from './file-write-result.js'
import { jsonStringEscapes } from './json-string-hint.js'
import { notebookRefusal } from './notebook-guard.js'
import { readRegularFile } from './read-regular-file.js'
import { staleBeforeReview } from './stale-before-review.js'

const inputSchema = z
	.object({
		path: z
			.string()
			.min(1)
			// `.min(1)` alone admits `"   "`, which resolves to the working
			// directory itself and turns a write into a directory-write error
			// nobody can read. `edit` has refused this since it was written;
			// the two tools disagreeing on the same input is the kind of gap a
			// model finds and a reviewer does not.
			.refine((value) => value.trim().length > 0, 'Path must not be empty.')
			.describe(
				'Relative path to the file to write (e.g. "outputs/report.md"). Required. Must be a non-empty string.',
			),
		content: z
			.string()
			.optional()
			.describe(
				'Full file body to write. Required (use "" only for an intentionally empty file). The file is fully overwritten — pass the complete intended content for this bounded chunk, not a diff. Keep it under 12000 characters; the tool description says how to build a longer file.',
			),
		newStr: z
			.string()
			.optional()
			.describe(
				'Alias for content. Useful for hosts that expose create/write operations as newStr. Keep this payload under 12000 characters, because a longer one can be cut off mid-call and fail.',
			),
	})
	.strict()
	.refine((value) => typeof value.content === 'string' || typeof value.newStr === 'string', {
		message: 'Either content or newStr is required.',
	})

type WriteInput = z.infer<typeof inputSchema>

/**
 * The single shape a model is constrained to emit.
 *
 * `newStr` is a host affordance and deliberately absent here: a model given
 * two names for the body has to pick, and picking is what produces the
 * half-filled calls this schema exists to prevent.
 */
const modelInputSchema: Record<string, unknown> = {
	type: 'object',
	properties: {
		path: {
			type: 'string',
			description: 'Relative path to the file to write. Must not be empty.',
		},
		content: {
			type: 'string',
			description:
				'Complete file body. Use "" only for an intentionally empty file. Keep it under 12000 characters, because a longer one can be cut off mid-call and fail.',
		},
	},
	required: ['path', 'content'],
	additionalProperties: false,
}

export const WriteFileTool = defineTool({
	name: 'write',
	description:
		'Writes a file to the local filesystem. Overwrites the existing file at the path if there is one.\n\n- If the file already exists, you must use the `read` tool on it first in this conversation, or this call will fail.\n- To modify an existing file, use `edit`: it only sends the diff and preserves the rest of the file byte-for-byte.\n- Use `write` to create a new file or to perform a deliberate full rewrite of a file you have already read.\n- Self-budget content/newStr under 12000 characters before emitting the tool call. For long content, write a smaller opening section, then use `edit` with insertLine: "end" to extend the file section by section. Chaining several `write` calls to one path loses content, because each overwrites the previous.\n- A `.ipynb` body must stay a valid notebook (JSON with cells, nbformat and metadata), or the write is refused.',
	inputSchema,
	modelInputSchema,
	enforceModelInput: true,
	validationErrorHint:
		'Required shape: {"path":"file.md","content":"complete file body"}. Pass the whole body, not a diff.',
	// A file body is where arguments stop being JSON: a raw newline, quote or
	// backslash copied into the string. The shape alone, which is what the
	// validation hint would have given, does not say that.
	malformedInputHint: `Required shape: {"path":"file.md","content":"complete file body"}. ${jsonStringEscapes('"content"')}`,
	// What a cut-off `write` needs to hear, and only a cut-off one: the
	// kernel's message for unreadable arguments used to carry this recipe for
	// every tool and every failure, malformed JSON and a question tool's
	// included.
	largeStringArguments: { content: 12_000 },
	truncatedInputHint:
		'For a long file, write a short opening that ends with a unique marker line, then extend it with edit calls that each replace the marker with the next section followed by the marker.',
	category: 'filesystem',
	// Declared so a path outside the turn's roots can be reviewed before the
	// call runs, rather than refused after. See `ToolDefinition.pathArgument`.
	pathArgument: 'path',
	// An overwrite of a file that moved since the read is refused when it runs,
	// so the person is not asked to approve one that cannot.
	refuseBeforeReview: refuseWriteBeforeReview,
	// The classifier judges where a file is written and how much, not the body.
	classifierInput: (input: WriteInput) => {
		const body = input.content ?? input.newStr ?? ''
		return `${input.path}: writes ${body.length} characters, starting ${JSON.stringify(clip(body, 300))}`
	},
	permissions: ['file_write'],
	readOnly: false,
	destructive: true,
	concurrencySafe: false,

	// Input alone cannot establish whether this replaces an existing file.
	presentCall(input: WriteInput) {
		return { kind: 'generic' as const, label: input.path }
	},

	/** The receipt names the observed operation; failures retain their error output. */
	presentResult(_input: WriteInput, result: ToolResult) {
		const data = result.data as
			| { fileChange?: { preview?: { before?: unknown; after?: unknown } } }
			| undefined
		const preview = data?.fileChange?.preview
		if (
			result.success &&
			typeof preview?.before === 'string' &&
			typeof preview.after === 'string'
		) {
			return {
				kind: 'diff' as const,
				path: _input.path,
				label: result.output?.split('\n')[0],
				before: preview.before,
				after: preview.after,
			}
		}
		return {
			kind: 'generic' as const,
			label: result.output?.split('\n')[0] ?? '',
			...(result.success ? { presentation: 'activity' as const } : {}),
		}
	},

	async execute(input: WriteInput, context) {
		// `execute` is reachable without going through the registry, so the
		// closed contract has to be enforced on this path too or it is not
		// closed at all.
		const parsed = inputSchema.safeParse(input)
		if (!parsed.success) {
			return {
				success: false,
				output: '',
				error: `Invalid write input: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
			}
		}
		const valid = parsed.data
		const content = valid.content ?? valid.newStr ?? ''
		const allowed = await resolveAllowedFile(context, valid.path)
		const sandbox = allowed === undefined ? context.sandbox : undefined
		// The sandbox has its own root, so its path is checked as typed. The
		// host path is checked below, once containment has resolved symlinks.
		if (sandbox) {
			refuseSandboxHomePath(valid.path)
			const notebook = notebookRefusal(valid.path, content)
			if (notebook) return { success: false as const, output: '', error: notebook }
		}
		// Host-side containment, on the host branch only. The sandbox has its
		// own root and its own resolver; canonicalizing a sandbox-relative
		// path against the HOST filesystem asks a question about the wrong
		// machine and answers it with whatever happens to exist there.
		const filePath =
			allowed ?? (sandbox ? undefined : await resolveWithinAnyReal(toolRoots(context), valid.path))
		if (filePath !== undefined) {
			const notebook = notebookRefusal(filePath, content)
			if (notebook) return { success: false as const, output: '', error: notebook }
		}
		// The exists-check and the write are a check-then-act pair. Unlocked,
		// two writers both see "absent", both skip the read-before-overwrite
		// guard, and the second silently discards the first.
		const lockKey = sandbox ? `sandbox:${valid.path}` : `local:${filePath as string}`

		return withFileMutationLock(lockKey, async () => {
			if (sandbox) {
				const current = await readSandboxFileIfPresent(context, valid.path)
				if (current !== undefined && current !== null) {
					const guard = enforceFreshOverwrite(context, valid.path, current.toString('utf-8'))
					if (guard) return guard
				}
				await sandbox.writeFile(valid.path, content)
				// This write is now the runtime's newest observation. Recording only
				// the boolean would leave an older content fingerprint in place and
				// make the next same-run write refuse its own predecessor as drift.
				context.fileReadTracker?.recordRead(valid.path, content, context.toolUseId)
				return fileWriteResult(
					valid.path,
					current === null ? null : current?.toString('utf-8'),
					content,
					true,
				)
			}

			const hostPath = filePath as string
			const current = await readHostFileIfPresent(hostPath)
			if (current !== undefined) {
				const guard = enforceFreshOverwrite(context, hostPath, current)
				if (guard) return guard
			}

			await mkdir(dirname(hostPath), { recursive: true })
			// Temp file, fsync, rename. A plain write that fails partway
			// leaves the destination truncated — and this tool overwrites a
			// whole file, so the truncation is the user's previous work.
			await atomicWriteFile(hostPath, content)
			context.fileReadTracker?.recordRead(hostPath, content, context.toolUseId)

			return fileWriteResult(hostPath, current, content)
		})
	},
})

/**
 * The refusals `execute` would give an existing file, asked before a person
 * is: one the session never read, and one that moved since it was read. The
 * text is the one `execute` gives. A new file, an unreadable one or a path
 * outside the roots draw no objection here; `execute` answers those.
 */
async function refuseWriteBeforeReview(
	input: WriteInput,
	context: ToolContext,
): Promise<{ readonly error: string; readonly facts: ToolFacts } | undefined> {
	// In a sandbox only the moved-since-read check runs here, as before; the
	// unread-file refusals are given when the call runs there, so a guest that is
	// not admitted yet, or that holds a file the host has never seen, is not
	// judged from a read made before anyone approved the call.
	const tracker = context.fileReadTracker
	if (!tracker) return undefined
	let key: string
	try {
		const allowed = await resolveAllowedFile(context, input.path)
		if (context.sandbox && allowed === undefined)
			return staleBeforeReview(context, input.path, 'write')
		key = allowed ?? (await resolveWithinAnyReal(toolRoots(context), input.path))
		if ((await readHostFileIfPresent(key)) === undefined) return undefined
	} catch {
		return undefined
	}
	const unread = enforceReadBeforeOverwrite(context, key)
	if (unread?.facts) return { error: unread.error, facts: unread.facts }
	return staleBeforeReview(context, input.path, 'write')
}

function enforceReadBeforeOverwrite(
	context: ToolContext,
	key: string,
): { success: false; output: ''; error: string; facts?: ToolFacts } | null {
	if (!context.fileReadTracker) return null
	if (context.fileReadTracker.hasRead(key)) return null
	return {
		success: false,
		output: '',
		error: `${key} already exists. Use the \`read\` tool on it first in this conversation, then call \`write\` again — or prefer \`edit\` for a targeted change. Calling \`write\` again without reading it fails the same way.`,
		facts: { kind: 'failure', reason: 'not_read', subject: key },
	}
}

function enforceFreshOverwrite(
	context: ToolContext,
	key: string,
	currentContent: string,
): { success: false; output: ''; error: string; facts?: ToolFacts } | null {
	const unread = enforceReadBeforeOverwrite(context, key)
	if (unread) return unread

	// Optional forever: older hosts only tracked the boolean read-before-write
	// fact. They retain their old behavior rather than being refused on a
	// fingerprint the host never promised to capture.
	const observed = context.fileReadTracker?.fingerprint?.(key)
	if (observed !== undefined && observed !== fingerprintContent(currentContent)) {
		// The disk has just been read and found moved. Say so — without saying
		// what was found, which would re-baseline the comparison right above —
		// so a reader that cannot touch the filesystem stops referencing this
		// path. Optional on the interface; an older tracker keeps its behavior.
		context.fileReadTracker?.recordDriftObserved?.(key)
		return {
			success: false,
			output: '',
			error: staleFileError(key, 'write'),
			facts: { kind: 'failure', reason: 'changed_on_disk', subject: key },
		}
	}
	return null
}

async function readHostFileIfPresent(hostPath: string): Promise<string | undefined> {
	try {
		return await readRegularFile(hostPath, 'Write')
	} catch (error) {
		if (isMissingFileError(error)) return undefined
		throw error
	}
}

function isMissingFileError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'ENOENT'
	)
}

async function readSandboxFileIfPresent(
	context: ToolContext,
	path: string,
): Promise<Buffer | undefined | null> {
	if (!context.sandbox) return undefined
	try {
		return await context.sandbox.readFile(path)
	} catch (error) {
		if (isMissingFileError(error)) return undefined
		// `Sandbox` currently has no typed missing-file result. Preserve the
		// existing create behavior for all backends; when a read succeeds, the
		// exact body above is still a real admission-time freshness check.
		// An untyped read failure does not prove that the target was absent.
		return null
	}
}
