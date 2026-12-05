import { z } from 'zod'
import type { ToolContext, ToolResult } from '../../types/tool/index.js'
import type { ToolFacts } from '../../types/tool/presentation.js'
import { defineTool } from '../defineTool.js'
import { resolveAllowedFile, resolveWithinAnyReal, toolRoots } from '../paths.js'
import { refuseSandboxHomePath } from '../posix-path.js'
import { atomicWriteFile } from './atomic-write-file.js'
import { clip, describeChange } from './classifier-input.js'
import {
	CURRENT_ON_DISK,
	fingerprintContent,
	staleFileError,
	unreadEditShownError,
	unreadEditTooLargeError,
} from './content-fingerprint.js'
import {
	type EditApplyFailure,
	type NormalizedEditInput,
	applyEdit,
	normalizeEditInput,
} from './edit-apply.js'
import { withFileMutationLock } from './file-mutation-lock.js'
import { jsonStringEscapes } from './json-string-hint.js'
import { lineDiff } from './line-diff.js'
import { notebookRefusal } from './notebook-guard.js'
import { readRegularFileBytes } from './read-regular-file.js'
import { staleBeforeReview } from './stale-before-review.js'
import { decodeUtf8ForEdit } from './utf8-file.js'

type RawEditInput = {
	path: string
	old_string?: string
	oldStr?: string
	new_string?: string
	newStr?: string
	insertLine?: number | string
	replace_all?: boolean
	edits?: { old_string: string; new_string: string; replace_all?: boolean }[]
}

const INSERT_EXAMPLE = '{"path":"file.md","insertLine":"end","new_string":"text to add"}'
const INSERT_HINT = `To insert, send ${INSERT_EXAMPLE}. Use "end" or a non-negative line number for insertLine.`

const ONE_SHAPE_EACH = `Single edit: {"path":"file.md","old_string":"exact unique text","new_string":"replacement text"}\nInsert: ${INSERT_EXAMPLE}\nSeveral edits: {"path":"file.md","edits":[{"old_string":"a","new_string":"b"},{"old_string":"c","new_string":"d"}]}`

const hasTopLevelEdit = (value: RawEditInput): boolean =>
	value.old_string !== undefined ||
	value.oldStr !== undefined ||
	value.new_string !== undefined ||
	value.newStr !== undefined ||
	value.insertLine !== undefined

/**
 * A top-level edit that is exactly the one entry of a one-entry batch: the same
 * call said twice, not two intentions. Anything else (a different text, a
 * longer list, an insertion) is a real conflict and stays refused.
 */
function restatesTheBatch(value: RawEditInput): boolean {
	const entries = value.edits
	if (entries === undefined || entries.length !== 1 || value.insertLine !== undefined) return false
	const [entry] = entries
	return (
		entry !== undefined &&
		(value.old_string ?? value.oldStr) === entry.old_string &&
		(value.new_string ?? value.newStr) === entry.new_string &&
		(value.replace_all ?? false) === (entry.replace_all ?? false)
	)
}

/**
 * Check the required fields and reject conflicting edit shapes.
 *
 * An empty `edits` beside a top-level edit, and a one-entry `edits` that restates
 * the top-level edit, are the single edit: the intent is not in doubt and nothing
 * is dropped. A batch beside a DIFFERENT top-level edit stays refused, because
 * any precedence would silently drop an edit somebody believes was made.
 */
function checkEditShape(value: RawEditInput): string | undefined {
	const batch = value.edits !== undefined && value.edits.length > 0
	const top = hasTopLevelEdit(value)
	if (value.edits !== undefined && !batch && !top) {
		return `\`edits\` is an empty list, so there is nothing to change. Send exactly one of these, and leave out the field you are not using:\n${ONE_SHAPE_EACH}`
	}
	if (batch && top && !restatesTheBatch(value)) {
		return `This call has both an \`edits\` list and a different top-level edit, and only one can be applied. Send exactly one of these, and leave out the field you are not using:\n${ONE_SHAPE_EACH}`
	}
	if (batch) return undefined
	if (typeof value.new_string !== 'string' && typeof value.newStr !== 'string') {
		return value.insertLine !== undefined ||
			(value.old_string === undefined && value.oldStr === undefined)
			? `Either new_string or newStr is required. ${INSERT_HINT}`
			: 'Either new_string or newStr is required.'
	}
	if (
		value.insertLine === undefined &&
		typeof value.old_string !== 'string' &&
		typeof value.oldStr !== 'string'
	) {
		return `Either old_string/oldStr or insertLine is required. ${INSERT_HINT}`
	}
	return undefined
}

/**
 * The input every later stage sees: one shape, with the redundant half gone. The
 * review card, the classifier, the dry run and the apply step all read this, so
 * none of them meets `edits: []` or a restated edit.
 */
function canonicalEditInput(value: RawEditInput): RawEditInput {
	if (value.edits === undefined) return value
	const { edits, ...rest } = value
	if (edits.length === 0) return rest
	const { old_string, oldStr, new_string, newStr, insertLine, ...kept } = rest
	return { ...kept, edits }
}

// Recover a misplaced insert payload before validating the canonical fields.
function recoverInsertText(input: unknown): unknown {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) return input
	const { content, text, new_str, ...rest } = input as Record<string, unknown>
	if (
		rest.insertLine === undefined ||
		rest.old_string !== undefined ||
		rest.oldStr !== undefined ||
		rest.new_string !== undefined ||
		rest.newStr !== undefined
	) {
		return input
	}
	const candidates = [content, text, new_str].filter((value) => value !== undefined)
	if (candidates.length !== 1 || typeof candidates[0] !== 'string') return input
	return { ...rest, new_string: candidates[0] }
}

/**
 * Two schemas, on purpose.
 *
 * `inputSchema` is what a HOST may send, and it accepts the `oldStr`/`newStr`
 * aliases and `insertLine` because hosts that expose replacement under those
 * names are real. `modelInputSchema` below is what a MODEL is constrained to
 * — one closed canonical shape — because giving a model four spellings of the
 * same field is how it learns to guess between them.
 *
 * `.strict()` is what makes the accepted set closed. Without it zod's default
 * is to STRIP an unknown key, so a hallucinated or misspelled field is
 * silently dropped and the edit proceeds against an input nobody wrote.
 */
const editSchema = z
	.object({
		path: z
			.string()
			.refine((value) => value.trim().length > 0, 'Path must not be empty.')
			.describe('Path to the file to edit. Must not be empty.'),
		old_string: z
			.string()
			.min(1)
			.optional()
			.describe('The exact string to find and replace. Must be unique in the file.'),
		oldStr: z
			.string()
			.min(1)
			.optional()
			.describe(
				'Alias for old_string. Used by hosts that expose text replacement as oldStr/newStr.',
			),
		new_string: z
			.string()
			.optional()
			.describe(
				'The replacement string. Keep this payload under 12000 characters, because a longer one can be cut off mid-call and fail.',
			),
		newStr: z
			.string()
			.optional()
			.describe(
				'Alias for new_string. Also used as inserted content when insertLine is provided. Keep this payload under 12000 characters, because a longer one can be cut off mid-call and fail.',
			),
		insertLine: z
			.union([z.coerce.number().int().min(0), z.string().min(1)])
			.optional()
			.describe(
				'Optional line insertion target. Inserts the replacement after this 1-indexed line; 0 inserts before the first line; "end" appends to the file.',
			),
		// Optional rather than defaulted, for the reason given on the entry
		// field below: `execute` takes the schema's OUTPUT type, so a default
		// here makes `replace_all` mandatory for every hand-built call —
		// including a batch call, where the top-level flag means nothing at
		// all. The default is applied in `normalizeEditInput`.
		replace_all: z
			.boolean()
			.optional()
			.describe('Replace all occurrences instead of just the first unique match'),
		edits: z
			.array(
				z
					.object({
						old_string: z
							.string()
							.min(1)
							.describe('The exact string to find. Must be unique in the file at this point.'),
						new_string: z.string().describe('The replacement string.'),
						// `.optional()` where the top-level field uses `.default(false)`,
						// and the difference is about the CALLER rather than the
						// value. `execute` takes the schema's OUTPUT type, so a
						// defaulted field is required of everyone who builds a call
						// by hand — and a batch entry is built by hand far more
						// often than the top-level object is. The default lives in
						// `normalizeEditInput` instead, where it is applied once for
						// every entry.
						replace_all: z
							.boolean()
							.optional()
							.describe('Replace every occurrence of this old_string instead of requiring one.'),
					})
					.strict(),
			)
			// No `.min(1)`: a model that fills every optional field of a flat object
			// sends `edits: []` next to a single top-level edit, and that is the
			// single edit, not an error. An empty list with nothing beside it is
			// refused by `checkEditShape` below, in a sentence that says what to send.
			.optional()
			.describe(
				'Several replacements in one file, applied in order and committed together. Nothing is written unless every one applies. Leave out when sending a single old_string/new_string.',
			),
	})
	.strict()
	.superRefine((value, ctx) => {
		const problem = checkEditShape(value)
		if (problem) ctx.addIssue({ code: 'custom', message: problem })
	})
	.transform(canonicalEditInput)

const inputSchema = z.preprocess(recoverInsertText, editSchema)

export type EditInput = z.output<typeof inputSchema>

/**
 * What an `edit` call WOULD produce for a file body, without touching any file.
 *
 * The same schema, the same normalisation and the same `applyEdit` fold that
 * `execute` runs, so a host that shows a proposed change before approval is
 * showing what the tool will do, not a second reading of the arguments. Pure:
 * the caller supplies the current body (and decides what to do when there is no
 * file). The no-op refusal is repeated because a call `execute` would refuse
 * has no change to preview.
 */
export function dryRunEdit(
	content: string,
	input: unknown,
): { success: true; content: string } | { success: false; error: string } {
	const parsed = inputSchema.safeParse(input)
	if (!parsed.success) {
		return {
			success: false,
			error: parsed.error.issues.map((issue) => issue.message).join('; '),
		}
	}
	const normalized = normalizeEditInput(parsed.data)
	if (!normalized.success) return normalized
	if (
		normalized.operations.some(
			(operation) =>
				operation.operation === 'replace' && operation.oldString === operation.newString,
		)
	) {
		return {
			success: false,
			error: 'old_string and new_string are identical — no change needed',
		}
	}
	const result = applyEdit(content, normalized.operations)
	if (!result.success) return result
	const notebook = notebookRefusal(parsed.data.path, result.content, content)
	if (notebook) return { success: false, error: notebook }
	return { success: true, content: result.content }
}

/**
 * What a capable provider constrains the model to emit: one shape, closed.
 *
 * The model-facing schema advertises canonical fields. A model offered
 * `old_string` and `oldStr` as separate optional fields has to guess which
 * one this deployment wants, and `additionalProperties: false` is what turns
 * an invented field into a generation-time refusal rather than a silent drop.
 */
const modelInputSchema: Record<string, unknown> = {
	type: 'object',
	properties: {
		path: {
			type: 'string',
			description: 'Path to the file to edit. Must not be empty.',
		},
		old_string: {
			type: 'string',
			description:
				'For a single change: exact unique text from the file, without the line number and arrow that read puts in front of each line. Must not be empty. Do not send together with edits.',
		},
		new_string: {
			type: 'string',
			description:
				'Required for a single replacement or insertion. May be empty to delete old_string. Keep it under 12000 characters, because a longer one can be cut off mid-call and fail.',
		},
		insertLine: {
			// The union the execution schema already accepts, stated so a
			// constrained decoder can emit it. Stating it as a union of an
			// integer and the literal `"end"` also makes the synonym problem
			// structurally impossible: `"EOF"`, `"append"` and `"last"` are
			// not emittable, because `"end"` is the only string the schema
			// admits.
			//
			// `anyOf`, NOT `oneOf`. Strict tool use validates against a SUBSET
			// of JSON Schema, and `oneOf` is not in it — the vendor rejects the
			// whole request with `tools.N.custom: Schema type 'oneOf' is not
			// supported`, so the tool never mounts and the turn dies before a
			// single token. Measured against the live API: strict + `oneOf` is
			// a 400, strict + `anyOf` is accepted, and non-strict + `oneOf` is
			// accepted — which is why nothing caught it. Both halves were
			// individually fine; only their combination fails, and strict is on
			// for every model at or above the gate.
			//
			// The two branches are disjoint, so `anyOf` and `oneOf` mean the
			// same thing here — nothing is loosened.
			//
			// Every branch carries a `type`. The strict subset does not let a
			// branch be a bare `{ const: 'end' }`: a validator answers
			// `Invalid schema for function 'edit': In context=('properties',
			// 'insertLine', 'anyOf', '1'), schema must have a 'type' key` and
			// refuses the WHOLE request, so the tool never mounts and the turn
			// dies before a single token. Stating `{ type: 'string', const:
			// 'end' }` says the same thing — `"end"` is still the only string
			// the branch admits — and satisfies the subset. Observed on the
			// Zen free-tier gateway, which enforces `strict` on every model
			// that reaches it.
			//
			// `minimum` is gone for the same reason: numeric constraints are
			// outside the strict subset too. The bound is not lost — the
			// execution schema still enforces it, which is where a value that
			// crosses a boundary should be checked anyway.
			anyOf: [{ type: 'integer' }, { type: 'string', const: 'end' }],
			description:
				'Insert instead of replacing. The new_string goes after this 1-indexed line; 0 inserts before the first line; "end" appends. Omit for a find-and-replace.',
		},
		replace_all: {
			type: 'boolean',
			description: 'Replace every occurrence instead of requiring one unique match.',
		},
		edits: {
			// The batch shape. Stated as an array of the same two fields
			// rather than as a second tool, because a model offered two tools
			// that both edit a file spends a decision on every turn choosing
			// between them — and the choice carries no information.
			type: 'array',
			items: {
				type: 'object',
				properties: {
					old_string: {
						type: 'string',
						description:
							'Exact text from the file at this point in the sequence, without the line number and arrow from read.',
					},
					new_string: {
						type: 'string',
						description: 'Exact replacement text.',
					},
					replace_all: {
						type: 'boolean',
						description: 'Replace every occurrence of this old_string.',
					},
				},
				required: ['old_string', 'new_string'],
				additionalProperties: false,
			},
			description:
				'For SEVERAL changes to one file: a non-empty list, applied in order and committed together. Nothing is written unless every one applies. Leave this field out entirely when you send old_string/new_string; never send an empty list.',
		},
	},
	// `old_string` is deliberately NOT required, and this is the fix.
	//
	// The tool's own description tells the model to append with `insertLine`,
	// and this schema forbade the field while `enforceModelInput` was on — so
	// the idiom the prompt ordered was the one idiom a constrained model could
	// not express. Requiring `old_string` reintroduces that, since an insert
	// has no text to match.
	//
	// Which of `old_string` / `insertLine` is present is decided by the two
	// refinements on the execution schema, which already exist and name what
	// is missing. That is a deliberate choice over a top-level `oneOf`: strict
	// structured-output modes are least surprising with a flat object, and a
	// discriminated union at the root is the construct most likely to be
	// rejected or quietly ignored by a provider. The cost is that an
	// incomplete call is now expressible and caught at execution rather than
	// at generation — paid knowingly, because the alternative is that a
	// working capability stays unreachable.
	//
	// `new_string` left the required list for exactly that reason, one shape
	// later: a batch call carries its replacements inside `edits` and has no
	// top-level `new_string` to give. This is the same trade, made the same
	// way — a third refinement names what is missing at execution, and it also
	// refuses a call that carries both shapes rather than picking one.
	required: ['path'],
	additionalProperties: false,
}

/**
 * Advance the ledger to the body this edit just wrote.
 *
 * `recordEdit` where the host's tracker offers it, so the observation carries
 * the call that produced it and the path keeps a chain back to the write it
 * started from; `recordRead` otherwise, which is exactly what this line did
 * before chains existed — and what it still does when no call id is in hand,
 * since a hop nobody can name is a hop nobody can replay. Both advance the
 * fingerprint, which is what the next mutation's drift check reads.
 */
function recordEditedContent(context: ToolContext, key: string, content: string): void {
	const tracker = context.fileReadTracker
	if (!tracker) return
	if (tracker.recordEdit && context.toolUseId) {
		tracker.recordEdit(key, content, context.toolUseId)
		return
	}
	tracker.recordRead(key, content)
}

/**
 * Tell the ledger the path it holds is behind the disk, on the way out.
 *
 * This branch has just read the real file and found it moved, which is the
 * one moment a reader with no filesystem of its own can learn that for free.
 * The flag carries no body: recording what was found here would re-baseline
 * the comparison directly above and admit the mutation it is refusing. It is
 * optional on the interface, so a tracker without it keeps today's behavior.
 */
function recordDrift(context: ToolContext, key: string): void {
	context.fileReadTracker?.recordDriftObserved?.(key)
}

type EditAdmission =
	| { success: false; output: ''; error: string; facts: ToolFacts }
	| { success: true; result: ReturnType<typeof applyEdit>; unreadNote?: string }

/** The reply line for an edit that applied after its indentation was adjusted; empty otherwise. */
function adjustedNote(notes: readonly string[]): string {
	return notes.length === 0 ? '' : ` Note: ${notes.join(' ')}`
}

/** Appended to the result of an edit that was applied to a file the session had not read. */
const UNREAD_APPLIED_NOTE = '(file was not read before; the edit matched exactly and was applied)'

/**
 * Decide whether this edit may run against the body now on disk, and apply it.
 *
 * Two rules, in this order:
 *
 * 1. A file the session never read is read here. When every replacement in the
 *    call matches the body exactly (once, or at least once under `replace_all`)
 *    the model plainly knew the text, from a shell print or a search, so the
 *    edit is applied and the read is credited. Otherwise (no match, an
 *    ambiguous match, an insertion, or a body that is not text) the edit is
 *    refused and, for a small file, the contents are handed back. A host that
 *    supplies no tracker has no ledger to ask and is not refused.
 * 2. A file that moved since the read is refused, whatever the operations are.
 *    There is no recovery: a replacement that "still applies" to the moved body
 *    can apply somewhere the model never meant (the read said `a = 1`, the file
 *    now says `a = 100`, and the replacement of `a = 1` by `a = 2` lands inside
 *    the new number and writes `a = 200`). Only the body the model read can
 *    show where its text belongs, and the ledger keeps a fingerprint of it, not
 *    the body. The refusal tells the model to read the file again.
 */
function admitAgainstRead(
	context: ToolContext,
	key: string,
	content: string,
	operations: readonly NormalizedEditInput[],
): EditAdmission {
	const tracker = context.fileReadTracker
	if (tracker && !tracker.hasRead(key)) {
		if (!content.includes('\u0000') && operations.every((op) => op.operation === 'replace')) {
			const applied = applyEdit(content, operations)
			// Only an exact match counts for a file nobody read; a match found by
			// adjusting indentation is not the model knowing the text.
			if (applied.success && applied.notes.length === 0) {
				tracker.recordRead(key, content)
				return { success: true, result: applied, unreadNote: UNREAD_APPLIED_NOTE }
			}
		}
		// The file is already in hand, so a small one is shown and the read that
		// showing amounts to is credited: the repeat is one call and is admitted.
		const shown = unreadEditShownError(key, content)
		if (shown !== undefined) tracker.recordRead(key, content)
		return {
			success: false,
			output: '',
			error: shown ?? unreadEditTooLargeError(key),
			facts: { kind: 'failure', reason: 'not_read', subject: key },
		}
	}
	const seen = tracker?.fingerprint?.(key)
	if (seen !== undefined && seen !== fingerprintContent(content)) {
		recordDrift(context, key)
		return {
			success: false,
			output: '',
			error: staleFileError(key),
			facts: { kind: 'failure', reason: 'changed_on_disk', subject: key },
		}
	}
	const applied = applyEdit(content, operations)
	return { success: true, result: applied }
}

const EDIT_SHAPES = `Three shapes. Replace: {"path":"file.md","old_string":"exact unique text","new_string":"replacement text"} (optional "replace_all": true). Insert: ${INSERT_EXAMPLE} where insertLine is a non-negative line number or "end". Batch: {"path":"file.md","edits":[{"old_string":"a","new_string":"b"},{"old_string":"c","new_string":"d"}]} applied in order, all or nothing. Exactly one of old_string, insertLine or edits — a call carrying more than one of them is refused rather than resolved.`

/**
 * What the person is told about a finished edit: the counts and hunks of a real
 * line diff of the whole file, so a batch, an insertion and `replace_all` are
 * counted by what changed and not by what the call said.
 */
function editFacts(path: string, replacements: number, before: string, after: string) {
	const diff = lineDiff(before, after)
	return {
		diff,
		facts: {
			kind: 'edit' as const,
			path,
			replacements,
			added: diff.added,
			removed: diff.removed,
			...(diff.hunks.length > 0 ? { hunks: diff.hunks } : {}),
			...(diff.truncated ? { hunksTruncated: true as const } : {}),
		},
	}
}

/** A file whose bytes are not UTF-8, refused before anything is written. */
function refusedUndecodable(error: string) {
	return { success: false as const, output: '' as const, error }
}

/** A refused edit, with the kind of refusal when the text said it. */
function refusedEdit(result: EditApplyFailure, path: string) {
	return {
		success: false as const,
		output: '' as const,
		error: result.error,
		...(result.reason
			? { facts: { kind: 'failure' as const, reason: result.reason, subject: path } }
			: {}),
	}
}

/**
 * The refusals `execute` would give that need no person's answer, asked before
 * a reviewer is: arguments that name no change, a file the session never read
 * whose text the call does not match, a file that moved since the read, and
 * replacements that do not apply. The text is the one `execute` gives, so the
 * model sees the same words with or without a dialog. It says nothing when it
 * cannot tell (an unreadable or missing file, a path outside the roots); those
 * keep their own answers at run time.
 */
async function refuseEditBeforeReview(
	input: EditInput,
	context: ToolContext,
): Promise<{ readonly error: string; readonly facts?: ToolFacts } | undefined> {
	const parsed = inputSchema.safeParse(input)
	if (!parsed.success) return undefined
	const normalized = normalizeEditInput(parsed.data)
	if (!normalized.success) return { error: normalized.error }
	const noOp = normalized.operations.findIndex(
		(operation) => operation.operation === 'replace' && operation.oldString === operation.newString,
	)
	if (noOp >= 0) {
		return {
			error:
				normalized.operations.length === 1
					? 'old_string/oldStr and new_string/newStr are identical — no change needed'
					: `edits[${noOp}]: old_string and new_string are identical — no change needed. Nothing was written.`,
		}
	}
	// In a sandbox only the moved-since-read check runs here, as before; the
	// unread-file refusals are given when the call runs there, so a guest that is
	// not admitted yet, or that holds a file the host has never seen, is not
	// judged from a read made before anyone approved the call.
	let key: string
	let content: string
	try {
		const allowed = await resolveAllowedFile(context, parsed.data.path)
		if (context.sandbox && allowed === undefined)
			return staleBeforeReview(context, parsed.data.path, 'edit')
		key = allowed ?? (await resolveWithinAnyReal(toolRoots(context), parsed.data.path))
		const bytes = await readRegularFileBytes(key, 'Edit')
		const decoded = decodeUtf8ForEdit(bytes, key)
		if (!decoded.ok) return { error: decoded.error }
		content = decoded.text
	} catch {
		return undefined
	}
	const tracker = context.fileReadTracker
	if (tracker && !tracker.hasRead(key)) {
		// An unread file is edited when every replacement matches it exactly.
		if (
			!content.includes('\u0000') &&
			normalized.operations.every((op) => op.operation === 'replace')
		) {
			const exact = applyEdit(content, normalized.operations)
			if (exact.success && exact.notes.length === 0) return undefined
		}
		const shown = unreadEditShownError(key, content)
		if (shown !== undefined) tracker.recordRead(key, content)
		return {
			error: shown ?? unreadEditTooLargeError(key),
			facts: { kind: 'failure', reason: 'not_read', subject: key },
		}
	}
	const stale = await staleBeforeReview(context, parsed.data.path, 'edit')
	if (stale) return stale
	const applied = applyEdit(content, normalized.operations)
	if (!applied.success) {
		return {
			error: applied.error,
			...(applied.reason
				? { facts: { kind: 'failure' as const, reason: applied.reason, subject: key } }
				: {}),
		}
	}
	return undefined
}

export const EditTool = defineTool({
	name: 'edit',
	description:
		'Makes targeted edits to a file using exact string find-and-replace or line insertion. Read the file with `read` first (a shell read does not count); a successful edit result is the confirmation, so do not read the file back. To change an existing file, use `edit`: `write` overwrites the whole body and discards earlier work on partial failure, while `edit` keeps the rest of the file byte-for-byte intact and is recoverable: if a single edit fails (old_string/oldStr ambiguous, broader restructuring needed), follow up with another `edit` instead of re-emitting the entire file via `write`. The old_string/oldStr must be unique in the file unless replace_all is true. For insertions, pass insertLine plus new_string/newStr; use insertLine: "end" to extend a file at the end. Keep new_string/newStr under 12000 characters, because a longer payload can be cut off mid-call and fail; use repeated bounded edits for long sections. Preserves file formatting and indentation. Copy old_string from read output after the arrow (→) and keep the tabs and spaces that follow it. If only the indentation is off and the lines match in exactly one place, the edit is applied with the indentation adjusted and the reply says so. To make several changes to one file that only make sense together, send them as `edits` (and then no top-level old_string/new_string; for a single change leave `edits` out): a list of {old_string, new_string} applied in order and committed as one write — if any of them does not apply, nothing is written and the reply names every one that failed, so the file is never left half-changed. An edit that would leave a `.ipynb` file as invalid notebook JSON is refused and the file is unchanged.',
	inputSchema,
	modelInputSchema,
	enforceModelInput: true,
	validationErrorHint: EDIT_SHAPES,
	// Replacement text is where arguments stop being JSON: a raw newline,
	// quote or backslash copied into the string. The shapes follow, since a
	// malformed call may equally have got those wrong.
	malformedInputHint: `${jsonStringEscapes('"old_string" and "new_string", in "edits" too,')} ${EDIT_SHAPES}`,
	largeStringArguments: { old_string: 12_000, new_string: 12_000 },
	truncatedInputHint:
		'Split a large change into several edit calls, each replacing a shorter unique span; to add a long section, append it in parts with insertLine: "end".',
	category: 'filesystem',
	// Declared so a path outside the turn's roots can be reviewed before the
	// call runs, rather than refused after. See `ToolDefinition.pathArgument`.
	pathArgument: 'path',
	// A file that moved since the read is refused whatever the replacement is,
	// so the person is not asked to approve one that cannot run.
	refuseBeforeReview: refuseEditBeforeReview,
	// The classifier judges which file changes and in what way, in a line.
	classifierInput: (input: EditInput) => {
		if (input.edits !== undefined && input.edits.length > 0) {
			const shown = input.edits.slice(0, 5).map((e) => describeChange(e.old_string, e.new_string))
			const more =
				input.edits.length > shown.length ? `; ${input.edits.length - shown.length} more` : ''
			return clip(`${input.path}: ${input.edits.length} edits: ${shown.join('; ')}${more}`, 1500)
		}
		const removed = input.old_string ?? input.oldStr
		const added = input.new_string ?? input.newStr
		return clip(`${input.path}: ${describeChange(removed, added)}`, 1500)
	},
	permissions: ['file_write'],
	readOnly: false,
	destructive: false,
	concurrencySafe: false,

	/**
	 * The diff this tool is about to make, described by the tool.
	 *
	 * A host used to reconstruct this by matching `name === 'edit'` and
	 * reaching into the arguments — which worked for exactly two builtin
	 * names and left every MCP or plugin tool that patches something with a
	 * truncated string. The knowledge of what an edit IS belongs here.
	 *
	 * `undefined` for an INSERT: there is no `before` text to diff against,
	 * and inventing an empty one would render as "the whole file was
	 * added". No opinion is the honest answer, and the host's generic label
	 * is a better one than a wrong diff.
	 */
	presentCall(input: EditInput) {
		const before = input.old_string ?? input.oldStr
		const after = input.new_string ?? input.newStr
		if (typeof before !== 'string' || typeof after !== 'string') return undefined
		return {
			kind: 'diff' as const,
			...(input.path ? { path: input.path } : {}),
			before,
			after,
		}
	},

	/**
	 * A label, for the same reason `write` gives one: the diff was already
	 * shown under the call, and repeating it under the result doubles the
	 * longest rows in a transcript to say nothing new. The host used to
	 * decide this by matching two names.
	 */
	presentResult(_input: EditInput, result: ToolResult) {
		return {
			kind: 'generic' as const,
			label: result.output?.split('\n')[0] ?? '',
		}
	},

	async execute(input: EditInput, context) {
		// Re-validated here rather than trusted from the registry: `execute` is
		// reachable directly, and the closed contract is only closed if the
		// check runs on the path a caller can actually take.
		const parsed = inputSchema.safeParse(input)
		if (!parsed.success) {
			return {
				success: false,
				output: '',
				error: `Invalid edit input: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
			}
		}

		const normalized = normalizeEditInput(parsed.data)
		if (!normalized.success) {
			return { success: false, output: '', error: normalized.error }
		}
		// Checked per operation, not for the call. A batch whose third entry is
		// a no-op is still a mistake worth naming: the model believed it was
		// changing something there, and a silent pass would leave it believing
		// that after the edit reported success.
		const noOp = normalized.operations.findIndex(
			(operation) =>
				operation.operation === 'replace' && operation.oldString === operation.newString,
		)
		if (noOp >= 0) {
			return {
				success: false,
				output: '',
				error:
					normalized.operations.length === 1
						? 'old_string/oldStr and new_string/newStr are identical — no change needed'
						: `edits[${noOp}]: old_string and new_string are identical — no change needed. Nothing was written.`,
			}
		}

		const allowed = await resolveAllowedFile(context, parsed.data.path)
		const sandbox = allowed === undefined ? context.sandbox : undefined
		// Host-side containment, on the host branch only. The sandbox has its
		// own root and its own resolver; canonicalizing a sandbox-relative
		// path against the HOST filesystem asks a question about the wrong
		// machine, and answers it with whatever happens to exist there.
		const filePath =
			allowed ??
			(sandbox ? undefined : await resolveWithinAnyReal(toolRoots(context), parsed.data.path))
		// Read-modify-write is not atomic on its own: two edits to the same
		// path interleave their reads, and the second write lands on content
		// the first had already replaced — so one edit vanishes and the loser
		// reports "old_string not found", blaming the model for a race. The
		// key spans both branches because sandbox and local are distinct
		// files even when the path string matches.
		const lockKey = sandbox ? `sandbox:${parsed.data.path}` : `local:${filePath as string}`

		return withFileMutationLock(lockKey, async () => {
			if (sandbox) {
				refuseSandboxHomePath(parsed.data.path)
				const buffer = await sandbox.readFile(parsed.data.path)
				const decoded = decodeUtf8ForEdit(buffer, parsed.data.path)
				if (!decoded.ok) return refusedUndecodable(decoded.error)
				const content = decoded.text
				const admitted = admitAgainstRead(context, parsed.data.path, content, normalized.operations)
				if (!admitted.success) return admitted
				const result = admitted.result
				if (!result.success) return refusedEdit(result, parsed.data.path)
				const notebook = notebookRefusal(parsed.data.path, result.content, content)
				if (notebook) return { success: false as const, output: '', error: notebook }

				await sandbox.writeFile(parsed.data.path, result.content)
				recordEditedContent(context, parsed.data.path, result.content)
				const changed = editFacts(parsed.data.path, result.replacements, content, result.content)
				return {
					success: true as const,
					output: `Edited ${parsed.data.path}: ${result.replacements} replacement(s) (+${changed.diff.added} -${changed.diff.removed}) [sandboxed]${admitted.unreadNote ? ` ${admitted.unreadNote}` : ''}. ${CURRENT_ON_DISK}${adjustedNote(result.notes)}`,
					data: {
						path: parsed.data.path,
						replacements: result.replacements,
						sandboxed: true,
					},
					facts: changed.facts,
				}
			}

			const hostPath = filePath as string
			const buffer = await readRegularFileBytes(hostPath, 'Edit')
			const decoded = decodeUtf8ForEdit(buffer, hostPath)
			if (!decoded.ok) return refusedUndecodable(decoded.error)
			const content = decoded.text

			const admitted = admitAgainstRead(context, hostPath, content, normalized.operations)
			if (!admitted.success) return admitted
			const result = admitted.result
			if (!result.success) return refusedEdit(result, hostPath)
			const notebook = notebookRefusal(hostPath, result.content, content)
			if (notebook) return { success: false as const, output: '', error: notebook }

			// Temp file, fsync, rename — a reader sees the old body or the new
			// one, never a half-written one. A plain `writeFile` that fails
			// partway leaves the user's source truncated.
			await atomicWriteFile(hostPath, result.content)
			// This runtime is now the last writer, so the next edit in the same
			// turn compares against what we just wrote rather than the read
			// before it.
			recordEditedContent(context, hostPath, result.content)
			const changed = editFacts(hostPath, result.replacements, content, result.content)
			return {
				success: true as const,
				output: `Edited ${hostPath}: ${result.replacements} replacement(s) (+${changed.diff.added} -${changed.diff.removed})${admitted.unreadNote ? ` ${admitted.unreadNote}` : ''}. ${CURRENT_ON_DISK}${adjustedNote(result.notes)}`,
				data: { path: hostPath, replacements: result.replacements },
				facts: changed.facts,
			}
		})
	},
})
