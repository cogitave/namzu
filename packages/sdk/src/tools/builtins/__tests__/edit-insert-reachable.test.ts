import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'

import type { ToolContext } from '../../../types/tool/index.js'
import { EditTool, dryRunEdit } from '../edit.js'
import { WriteFileTool } from '../write-file.js'

/**
 * The tool's description ordered an idiom its own schema forbade.
 *
 * `edit`'s description says "For insertions, pass insertLine … use
 * insertLine: 'end' to extend a file at the end". `modelInputSchema` listed
 * only path/old_string/new_string/replace_all with
 * `additionalProperties: false`, and `enforceModelInput: true` — so under
 * constrained decoding the append idiom the prompt recommends was the one
 * idiom a model could not emit.
 *
 * A consuming host measured the consequence over 7 days on one tenant: 94 of
 * 159 tool failures were `edit` rejecting an `insertLine` the model had
 * guessed a spelling for. That number is theirs and not reproducible here;
 * the contradiction below is reproducible and is what these pin.
 */

let dirs: string[] = []

afterEach(async () => {
	await removeTempDirs(dirs)
	dirs = []
})

async function workdir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'namzu-edit-insert-'))
	dirs.push(dir)
	return dir
}

const ctx = (workingDirectory: string): ToolContext =>
	({
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b',
		turnId: '5c7199f4-0953-4c53-9580-a77224d2fe7a',
		workingDirectory,
		abortSignal: new AbortController().signal,
		env: {},
		log: () => undefined,
	}) as unknown as ToolContext

const schema = () =>
	(EditTool as unknown as { modelInputSchema: Record<string, unknown> }).modelInputSchema

describe('the model can emit the idiom the description recommends', () => {
	it('advertises insertLine at all', () => {
		const props = schema().properties as Record<string, unknown>

		expect(props.insertLine).toBeDefined()
	})

	it('keeps the closed shape, so an invented field is still refused', () => {
		expect(schema().additionalProperties).toBe(false)
	})

	it('does not require old_string, which an insert cannot supply', () => {
		// Requiring it is what made the append idiom unexpressible: an insert
		// has no text to match.
		expect(schema().required).not.toContain('old_string')
	})

	it('still requires the one field every shape needs', () => {
		// `path` and nothing else. `new_string` left the list when the batch
		// shape arrived: a call carrying `edits` has its replacements inside
		// the list and none at the top level, so requiring one would make the
		// batch unexpressible the same way requiring `old_string` made the
		// append unexpressible.
		expect(schema().required).toEqual(['path'])
	})

	it('leaves what each shape needs to a refinement that names what is missing', () => {
		// The cost of the line above, stated where it can be checked: an
		// incomplete call is expressible and must be caught at execution.
		const parsed = EditTool.inputSchema.safeParse({ path: 'doc.md' })

		expect(parsed.success).toBe(false)
		expect(JSON.stringify(parsed)).toContain('new_string')
	})

	it('admits only "end" as a string, so a synonym cannot be generated', () => {
		const insert = (schema().properties as Record<string, { anyOf?: unknown[] }>).insertLine

		// The schema is where the synonym problem is solved for a provider that
		// constrains: `"EOF"` is not emittable because `"end"` is the only
		// string the union admits.
		//
		// `anyOf`, not `oneOf`: strict tool use validates against a subset of
		// JSON Schema that excludes `oneOf`, and the vendor rejects the whole
		// request rather than one field — so the spelling here is load-bearing,
		// not stylistic. The two are equivalent for disjoint branches.
		// `minimum` is gone for the same reason; the execution schema keeps it.
		//
		// Every branch states a `type`. A branch that is a bare `{ const:
		// 'end' }` is also outside the subset: the Zen free-tier gateway
		// answers `Invalid schema for function 'edit': In context=('properties',
		// 'insertLine', 'anyOf', '1'), schema must have a 'type' key` and
		// refuses the whole request, so nothing mounts. Stating the type does
		// not widen the branch — `"end"` is still the only string it admits.
		expect(insert?.anyOf).toEqual([{ type: 'integer' }, { type: 'string', const: 'end' }])
	})
})

describe('recovering the text of an insert', () => {
	it.each(['content', 'text', 'new_str'])('uses %s as the inserted text', (field) => {
		expect(dryRunEdit('first\n', { path: 'a.md', insertLine: 'end', [field]: 'second' })).toEqual({
			success: true,
			content: 'first\nsecond\n',
		})
	})

	it.each([
		{ content: 'one', text: 'two' },
		{ content: 'one', new_string: 'two' },
		{ content: 'one', edits: [{ old_string: 'first', new_string: 'two' }] },
	])('refuses conflicting insert text or operations (%j)', (fields) => {
		expect(dryRunEdit('first\n', { path: 'a.md', insertLine: 'end', ...fields }).success).toBe(
			false,
		)
	})

	it('keeps recovery specific to inserts', () => {
		expect(
			dryRunEdit('first\n', { path: 'a.md', old_string: 'first', content: 'second' }).success,
		).toBe(false)
	})
})

describe('an insert actually works end to end', () => {
	it('appends with insertLine "end"', async () => {
		const dir = await workdir()
		await writeFile(join(dir, 'a.md'), 'first\n', 'utf-8')

		const result = await EditTool.execute(
			{ path: 'a.md', insertLine: 'end', new_string: 'second', replace_all: false },
			ctx(dir),
		)

		expect(result.success).toBe(true)
		expect(await readFile(join(dir, 'a.md'), 'utf-8')).toContain('second')
	})

	it('inserts after a numbered line', async () => {
		const dir = await workdir()
		await writeFile(join(dir, 'a.md'), 'one\ntwo\n', 'utf-8')

		await EditTool.execute(
			{ path: 'a.md', insertLine: 1, new_string: 'inserted', replace_all: false },
			ctx(dir),
		)

		const lines = (await readFile(join(dir, 'a.md'), 'utf-8')).split('\n')
		expect(lines[1]).toBe('inserted')
	})
})

describe('a synonym for the end of the file is accepted, not charged for', () => {
	it.each(['EOF', 'append', 'last', 'End_Of_File'])('accepts %s', async (spelling) => {
		const dir = await workdir()
		await writeFile(join(dir, 'a.md'), 'first\n', 'utf-8')

		const result = await EditTool.execute(
			{ path: 'a.md', insertLine: spelling, new_string: 'second', replace_all: false },
			ctx(dir),
		)

		// Liberal here and strict in the schema, which is the right way round.
		// None of these is ambiguous; refusing one costs a full model round
		// trip to be told a synonym.
		expect(result.success).toBe(true)
	})

	it('still refuses something that is not a line and not the end', async () => {
		const dir = await workdir()
		await writeFile(join(dir, 'a.md'), 'first\n', 'utf-8')

		const result = await EditTool.execute(
			{ path: 'a.md', insertLine: 'somewhere in the middle', new_string: 'x', replace_all: false },
			ctx(dir),
		)

		expect(result.success).toBe(false)
		// The rejection names what was received, so the retry is informed.
		expect(result.error).toContain('somewhere in the middle')
	})

	it('still refuses a negative line', async () => {
		const dir = await workdir()
		await writeFile(join(dir, 'a.md'), 'first\n', 'utf-8')

		const result = await EditTool.execute(
			{ path: 'a.md', insertLine: -3, new_string: 'x', replace_all: false },
			ctx(dir),
		)

		expect(result.success).toBe(false)
	})
})

describe('the two mutating tools agree on what a path is', () => {
	it('write refuses a whitespace-only path, as edit already did', async () => {
		const dir = await workdir()

		const w = await WriteFileTool.execute({ path: '   ', content: 'x' }, ctx(dir))
		const e = await EditTool.execute(
			{ path: '   ', old_string: 'a', new_string: 'b', replace_all: false },
			ctx(dir),
		)

		expect(w.success).toBe(false)
		expect(e.success).toBe(false)
	})
})
