/**
 * The person's keybindings file: `keybindings.json` in the Namzu home.
 *
 * Shape: keys are contexts (`Global`, `Chat`, `HistorySearch`, `Task`), each
 * holding action ids. An action's value is a key (`"ctrl+s"`), a chord
 * (`"ctrl+x ctrl+s"`), a list of those, or `null` to unbind it. Lines starting
 * with `//` are comments. An entry that cannot be used is reported in plain
 * words and ignored; every other entry, and every default, still works.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { resolveNamzuHome } from '../integrations/state/home.js'
import { ACTIONS, type KeyContext, describeStroke, isKnownBase, keyLabel } from './keymap.js'

export const KEYBINDINGS_FILE = 'keybindings.json'

/** Keys no binding may take: they stop the reply, leave, or belong to the terminal. */
export const RESERVED_KEYS: readonly string[] = ['ctrl+c', 'ctrl+d', 'ctrl+z']

/** Actions that are the way out; they cannot be moved or unbound. */
export const FIXED_ACTIONS: readonly string[] = ['app:interrupt', 'app:exit']

const CONTEXTS: readonly KeyContext[] = ['Global', 'Chat', 'HistorySearch', 'Task']

export interface KeybindingsResult {
	readonly overrides: ReadonlyMap<string, readonly string[]>
	/** One plain sentence per entry that was ignored. */
	readonly warnings: readonly string[]
}

export function keybindingsPath(env: NodeJS.ProcessEnv = process.env): string {
	return join(resolveNamzuHome({ env }), KEYBINDINGS_FILE)
}

const MODS = new Set(['ctrl', 'meta', 'alt', 'shift'])

/** One key in a canonical spelling (`alt` is `meta`, modifiers in a fixed order), or why it is not a key. */
export function normaliseKey(raw: string): { key: string } | { problem: string } {
	const strokes = raw.trim().toLowerCase().split(/\s+/u)
	if (strokes.length === 0 || strokes[0] === '') return { problem: 'is empty' }
	if (strokes.length > 2) return { problem: 'has more than two keys in a chord' }
	const out: string[] = []
	for (const text of strokes) {
		const plus = text.endsWith('+') && text.length > 1
		const parts = (plus ? text.slice(0, -1) : text).split('+')
		const base = plus ? '+' : (parts.pop() ?? '')
		if (!plus && base === '') return { problem: `has an empty key in "${text}"` }
		for (const m of parts) {
			if (!MODS.has(m))
				return { problem: `uses "${m}", which is not a modifier (ctrl, alt, shift)` }
		}
		if (!isKnownBase(base)) return { problem: `uses "${base}", which is not a key Namzu knows` }
		const stroke = describeStroke(text)
		if (!stroke.ctrl && !stroke.meta && base.length === 1) {
			return { problem: `"${text}" is plain typing; add ctrl or alt` }
		}
		out.push(
			[stroke.ctrl ? 'ctrl' : '', stroke.meta ? 'meta' : '', stroke.shift ? 'shift' : '', base]
				.filter((p) => p !== '')
				.join('+'),
		)
	}
	return { key: out.join(' ') }
}

function stripComments(text: string): string {
	return text
		.split('\n')
		.filter((line) => !line.trimStart().startsWith('//'))
		.join('\n')
}

function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Read a keybindings file's text into the keys it changes and the entries it ignored. */
export function parseKeybindings(text: string): KeybindingsResult {
	const warnings: string[] = []
	const wanted = new Map<string, { context: KeyContext; keys: string[] }>()
	let doc: unknown
	if (stripComments(text).trim() === '') return { overrides: new Map(), warnings }
	try {
		doc = JSON.parse(stripComments(text))
	} catch {
		return {
			overrides: new Map(),
			warnings: ['The keybindings file is not valid JSON, so every key keeps its default.'],
		}
	}
	if (!isObject(doc)) {
		return {
			overrides: new Map(),
			warnings: [
				'The keybindings file must hold one object of contexts, so every key keeps its default.',
			],
		}
	}
	for (const [context, entries] of Object.entries(doc)) {
		if (!CONTEXTS.includes(context as KeyContext)) {
			warnings.push(`"${context}" is not a keybinding context (${CONTEXTS.join(', ')}); ignored.`)
			continue
		}
		if (!isObject(entries)) {
			warnings.push(`"${context}" must hold action names; ignored.`)
			continue
		}
		for (const [id, value] of Object.entries(entries)) {
			const spec = ACTIONS.find((a) => a.id === id)
			if (!spec) {
				warnings.push(`"${id}" is not an action Namzu has; ignored.`)
				continue
			}
			if (spec.context !== context) {
				warnings.push(`"${id}" belongs under "${spec.context}", not "${context}"; ignored.`)
				continue
			}
			if (FIXED_ACTIONS.includes(id)) {
				warnings.push(`"${id}" is how you stop or leave, so it keeps its key.`)
				continue
			}
			const list = value === null ? [] : Array.isArray(value) ? value : [value]
			const keys: string[] = []
			let ok = true
			for (const item of list) {
				if (typeof item !== 'string') {
					warnings.push(`"${id}" must be a key, a list of keys, or null; ignored.`)
					ok = false
					break
				}
				const norm = normaliseKey(item)
				if ('problem' in norm) {
					warnings.push(`"${id}": the key "${item}" ${norm.problem}; ignored.`)
					ok = false
					break
				}
				const reserved = RESERVED_KEYS.find((r) => norm.key === r)
				if (reserved) {
					warnings.push(`"${id}": ${keyLabel(reserved)} is reserved and cannot be bound; ignored.`)
					ok = false
					break
				}
				keys.push(norm.key)
			}
			if (ok) wanted.set(id, { context: spec.context, keys })
		}
	}
	return resolveConflicts(wanted, warnings)
}

function overlaps(a: KeyContext, b: KeyContext): boolean {
	return a === b || a === 'Global' || b === 'Global'
}

function clashOf(
	id: string,
	table: ReadonlyMap<string, readonly string[]>,
	contexts: ReadonlyMap<string, KeyContext>,
	keys: readonly string[],
): string | undefined {
	const mine = contexts.get(id)
	for (const [other, otherKeys] of table) {
		const theirs = contexts.get(other)
		if (other === id || !mine || !theirs || !overlaps(mine, theirs)) continue
		for (const key of keys) {
			for (const k of otherKeys) {
				const lead = k.split(' ')
				const mineLead = key.split(' ')
				if (k === key || (lead.length === 2 && mineLead.length === 1 && lead[0] === key)) {
					return `${keyLabel(key)} is already used by ${other}`
				}
				if (mineLead.length === 2 && lead.length === 1 && mineLead[0] === k) {
					return `${keyLabel(k)} is already used by ${other}`
				}
			}
		}
	}
	return undefined
}

function resolveConflicts(
	wanted: Map<string, { context: KeyContext; keys: string[] }>,
	warnings: string[],
): KeybindingsResult {
	const contexts = new Map<string, KeyContext>(ACTIONS.map((a) => [a.id, a.context]))
	for (;;) {
		const table = new Map<string, readonly string[]>(ACTIONS.map((a) => [a.id, a.keys]))
		for (const [id, w] of wanted) table.set(id, w.keys)
		let dropped = false
		for (const [id, w] of wanted) {
			const clash = clashOf(id, table, contexts, w.keys)
			if (clash) {
				warnings.push(`"${id}": ${clash}; ignored.`)
				wanted.delete(id)
				dropped = true
				break
			}
		}
		if (!dropped) break
	}
	const overrides = new Map<string, readonly string[]>()
	for (const [id, w] of wanted) overrides.set(id, w.keys)
	return { overrides, warnings }
}

/** Read the file; a missing file is no overrides and no warning. */
export function loadKeybindings(file: string): KeybindingsResult {
	let text: string
	try {
		if (!existsSync(file)) return { overrides: new Map(), warnings: [] }
		text = readFileSync(file, 'utf8')
	} catch {
		return {
			overrides: new Map(),
			warnings: ['The keybindings file could not be read, so every key keeps its default.'],
		}
	}
	return parseKeybindings(text)
}

/** The commented file `/keybindings` starts a person with; every action id is listed, none bound. */
export function keybindingsTemplate(): string {
	const lines = [
		'// Namzu keyboard shortcuts. Saving this file applies the change at once.',
		'// Write an action under its context with a key ("ctrl+s"), a chord ("ctrl+x ctrl+s"),',
		'// a list of keys, or null to unbind it. Uncomment a line below to use it.',
		'// Modifiers: ctrl, alt, shift. Reserved and fixed: ctrl+c, ctrl+d, ctrl+z.',
		'{',
	]
	const byContext = CONTEXTS.map((c) => ({
		c,
		specs: ACTIONS.filter((a) => a.context === c && !FIXED_ACTIONS.includes(a.id)),
	})).filter((g) => g.specs.length > 0)
	byContext.forEach((g, gi) => {
		lines.push(`  "${g.c}": {`)
		g.specs.forEach((a, i) => {
			lines.push(`    // ${a.id}: ${a.help} (now ${a.keys.join(' or ')})`)
			lines.push(
				`    // "${a.id}": ${JSON.stringify(a.keys[0] ?? null)}${i < g.specs.length - 1 ? ',' : ''}`,
			)
		})
		lines.push(`  }${gi < byContext.length - 1 ? ',' : ''}`)
	})
	lines.push('}', '')
	return lines.join('\n')
}

/** Create the file with the starting point when it is missing; returns its path and whether it was made. */
export function ensureKeybindingsFile(file: string): { created: boolean } {
	if (existsSync(file)) return { created: false }
	mkdirSync(dirname(file), { recursive: true })
	writeFileSync(file, keybindingsTemplate(), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
	return { created: true }
}
