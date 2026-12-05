/**
 * Conversation names a person chose while a reply was running.
 *
 * A running reply holds the conversation's log, so the name cannot be written at once. It is kept in
 * memory for the screen and also in `pending-session-names.json` in the Namzu home, so a host that
 * exits (or a conversation that closes) before the reply ends does not lose it: the next start, or
 * the next time the conversation opens, writes it where the title is read. An entry leaves the file
 * only after the name was written to the conversation.
 */

import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { saveStateFile, withStateFileLock } from '../integrations/state/state-file.js'

export interface HeldName {
	readonly title: string
	/** The project folder the conversation belongs to, to open its log again from a later start. */
	readonly cwd: string
}

export interface HeldNamesDeps {
	/** The Namzu home that holds the pending file. */
	readonly home: () => string
	/** Write the name to the conversation; rejects while its log is busy. */
	readonly save: (sessionId: string, name: HeldName) => Promise<void>
	/** Report a failure once per conversation; the body is constant, the facts are attributes. */
	readonly warn: (facts: {
		readonly sessionId: string
		readonly step: 'keep' | 'write'
		readonly error: string
	}) => void
}

const FILE = 'pending-session-names.json'

export function createHeldNames(deps: HeldNamesDeps) {
	const memory = new Map<string, HeldName>()
	const saving = new Map<string, Promise<boolean>>()
	const warned = new Set<string>()
	const file = (): string => join(deps.home(), FILE)

	const fail = (sessionId: string, step: 'keep' | 'write', error: unknown): void => {
		if (warned.has(sessionId)) return
		warned.add(sessionId)
		deps.warn({ sessionId, step, error: error instanceof Error ? error.message : String(error) })
	}

	const readFile = (): Record<string, HeldName> => {
		try {
			const parsed: unknown = JSON.parse(readFileSync(file(), 'utf8'))
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
			const out: Record<string, HeldName> = {}
			for (const [id, value] of Object.entries(parsed)) {
				const entry = value as Partial<HeldName> | null
				if (entry && typeof entry.title === 'string' && typeof entry.cwd === 'string')
					out[id] = { title: entry.title, cwd: entry.cwd }
			}
			return out
		} catch {
			return {}
		}
	}

	/** Change the file under its lock; a failure is reported once and never stops the rename. */
	const edit = (sessionId: string, change: (entries: Record<string, HeldName>) => void): void => {
		try {
			withStateFileLock(file(), () => {
				const entries = readFile()
				change(entries)
				if (Object.keys(entries).length === 0) {
					if (existsSync(file())) rmSync(file(), { force: true })
					return
				}
				saveStateFile(file(), `${JSON.stringify(entries, null, 2)}\n`, {
					home: deps.home(),
					backup: false,
				})
			})
		} catch (error) {
			fail(sessionId, 'keep', error)
		}
	}

	const flush = (sessionId: string, name: HeldName): Promise<boolean> => {
		const running = saving.get(sessionId)
		if (running) return running
		const run = (async () => {
			try {
				await deps.save(sessionId, name)
			} catch (error) {
				// The log is busy again, or gone; the entry stays in the file for the next try.
				fail(sessionId, 'write', error)
				return false
			}
			if (memory.get(sessionId)?.title === name.title) memory.delete(sessionId)
			edit(sessionId, (entries) => {
				if (entries[sessionId]?.title === name.title) delete entries[sessionId]
			})
			warned.delete(sessionId)
			return true
		})().finally(() => saving.delete(sessionId))
		saving.set(sessionId, run)
		return run
	}

	return {
		/** Keep a name for a conversation whose reply is running. */
		hold(sessionId: string, name: HeldName): void {
			memory.set(sessionId, name)
			edit(sessionId, (entries) => {
				entries[sessionId] = name
			})
		},
		has: (sessionId: string): boolean => memory.has(sessionId),
		/** Waits for a write of this conversation's name that is running now. */
		async settled(sessionId: string): Promise<void> {
			await saving.get(sessionId)
		},
		/** Try to write the held name now. Resolves true when it was written (or none was held). */
		async flush(sessionId: string): Promise<boolean> {
			const running = saving.get(sessionId)
			if (running) await running
			const name = memory.get(sessionId) ?? readFile()[sessionId]
			if (!name) return true
			return await flush(sessionId, name)
		},
		/** The conversation closes: one last try, then the memory entry goes. A failed one stays in the file. */
		async release(sessionId: string): Promise<void> {
			await this.flush(sessionId)
			memory.delete(sessionId)
			warned.delete(sessionId)
		},
		/** A start: write every name an earlier host kept, for conversations not running here. */
		async applyStored(): Promise<void> {
			for (const [sessionId, name] of Object.entries(readFile())) {
				if (memory.has(sessionId)) continue
				await flush(sessionId, name)
			}
		},
		/** The names still waiting in the file. */
		pending: (): Record<string, HeldName> => readFile(),
	}
}

export type HeldNames = ReturnType<typeof createHeldNames>
