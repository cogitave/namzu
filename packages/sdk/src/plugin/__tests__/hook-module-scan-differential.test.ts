/**
 * The scan and the worker must read every accepted file as the same program.
 *
 * The scan analyses a hooks module as an ES module; the worker compiles the
 * scan's text inside a wrapper as a classic script. Wherever the two grammars
 * differ (HTML-like comments, `await` as a name, a regular expression read as
 * a division), a file could show the scan one program and run another. For
 * every source here, either the scan refuses it, or the wrapper text parses to
 * the same tree as a module and as a script, so nothing the worker runs was
 * hidden from the scan. Legitimate sources must still be accepted.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as acorn from 'acorn'
import { afterEach, describe, expect, it } from 'vitest'

import {
	type HookModuleScan,
	WORKER_WRAPPER_HEAD,
	WORKER_WRAPPER_TAIL,
	scanHookModule,
} from '../hook-module/scan.js'
import { HARVESTED_SOURCES } from './hook-module-scan-corpus.js'

const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function scan(rel: string, source: string): HookModuleScan {
	const root = join(mkdtempSync(join(tmpdir(), 'namzu-hdiff-')), 'plug')
	roots.push(dirname(root))
	const full = join(root, rel)
	mkdirSync(dirname(full), { recursive: true })
	writeFileSync(full, source)
	return scanHookModule(root, rel)
}

/** Keys that say where or how a tree was read, not what it says. */
const READING_KEYS = new Set(['start', 'end', 'loc', 'range', 'sourceType'])

/** A parse tree without positions or its reading mode, so two readings can be compared. */
function shape(text: string, sourceType: 'module' | 'script'): unknown {
	const tree = acorn.parse(text, { ecmaVersion: 'latest', sourceType })
	return JSON.parse(
		JSON.stringify(tree, (key, value) => (READING_KEYS.has(key) ? undefined : value)),
	)
}

/** Every file of an accepted scan reads as one program under both grammars. */
function expectOneReading(result: HookModuleScan): void {
	expect(result.program).toBeDefined()
	for (const text of Object.values(result.program?.files ?? {})) {
		const wrapped = WORKER_WRAPPER_HEAD + text + WORKER_WRAPPER_TAIL
		expect(shape(wrapped, 'script')).toEqual(shape(wrapped, 'module'))
	}
}

const register = "export function register(on) { on('classic.Stop', () => ({})) }"

/** Grammar corners where a module reader and a script reader can part ways. */
const CORNERS: readonly { name: string; source: string; accept: boolean }[] = [
	{
		name: 'regex after a closing paren',
		source: `const r = (1) / 2 / 3\n${register}`,
		accept: true,
	},
	{
		name: 'regex as a statement start',
		source: `if (true) /x/.test('x')\n${register}`,
		accept: true,
	},
	{
		name: 'division after a member named like a keyword',
		source: `const a = { if: 4 }\nconst b = a.if / 2 / 1\n${register}`,
		accept: true,
	},
	{ name: 'regex after a block', source: `{ }\n/x/g.test('x')\n${register}`, accept: true },
	{
		name: 'nested templates with braces',
		source: 'const t = `a${`b${ {c: 1}.c }`}d`\n' + register,
		accept: true,
	},
	{ name: 'numeric separators', source: `const n = 1_000_000\n${register}`, accept: true },
	{
		name: 'labelled statement',
		source: `outer: for (;;) { break outer }\n${register}`,
		accept: true,
	},
	{
		name: 'decrement then greater-than in a loop',
		source: `let n = 3\nwhile (n --> 0) {}\n${register}`,
		accept: true,
	},
	{
		name: 'comment openers inside a string',
		source: `const s = '<!-- -->'\n${register}`,
		accept: true,
	},
	{ name: 'comment opener inside a regex', source: `const r = /<!--/\n${register}`, accept: true },
	{
		name: 'comment opener inside a template',
		source: 'const t = `<!-- ${1} -->`\n' + register,
		accept: true,
	},
	{ name: 'comment openers in comments', source: `// <!--\n/* --> */\n${register}`, accept: true },
	{ name: 'a line separator in a string', source: `const s = 'a b'\n${register}`, accept: true },
	{ name: 'a unicode escape in a name', source: `const \\u0061b = 1\n${register}`, accept: true },
	{
		name: 'an HTML open comment hiding code',
		source: `let y = 1\nlet x = y <!--y; const t = \`\n${register}`,
		accept: false,
	},
	{
		name: 'a line-start HTML close comment',
		source: `let a = 1\n--> hidden()\n${register}`,
		accept: false,
	},
	{
		name: 'a close comment after a block comment',
		source: `/* x */ --> hidden()\n${register}`,
		accept: false,
	},
	{
		name: 'a close comment after a line separator',
		source: `let a = 1 --> hidden()\n${register}`,
		accept: false,
	},
	{ name: 'await as a name', source: `const await = 1\n${register}`, accept: false },
	{ name: 'a hashbang line', source: `#!/usr/bin/env node\n${register}`, accept: false },
	{ name: 'a with statement', source: `with ({}) {}\n${register}`, accept: false },
]

describe('every source the plugin tests scan', () => {
	it.each(HARVESTED_SOURCES.map((item, index) => [index, item] as const))(
		'source %i: refused, or one program under both grammars',
		(_, item) => {
			const result = scan(item.rel, item.text)
			if (result.program !== undefined) expectOneReading(result)
		},
	)
})

describe('grammar corners', () => {
	it.each(CORNERS.map((item) => [item.name, item] as const))('%s', (_, item) => {
		const result = scan('hooks/mod.js', item.source)
		if (item.accept) {
			expect(result.refusals).toEqual([])
			expectOneReading(result)
		} else {
			expect(result.program).toBeUndefined()
		}
	})
})
