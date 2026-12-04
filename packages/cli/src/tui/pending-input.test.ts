import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { QueuedPrompt } from '../rounds/types.js'
import { PendingInputStore, readPendingInput } from './pending-input.js'

const human = (text: string, extra: Record<string, unknown> = {}): QueuedPrompt =>
	({ kind: 'human', text, recallable: true, ...extra }) as QueuedPrompt

describe('pending input on disk', () => {
	let dir: string
	let file: string
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'pending-input-'))
		file = join(dir, 'pending-input.json')
	})
	afterEach(() => rmSync(dir, { recursive: true, force: true }))

	it('writes what waits as it changes and removes the file when nothing waits', () => {
		const store = new PendingInputStore()
		store.sync(file, [human('first')])
		expect(readPendingInput(file)?.text).toBe('first')
		store.sync(file, [human('first'), human('second')])
		expect(readPendingInput(file)).toMatchObject({ count: 2, text: 'first\nsecond' })
		// The first one was sent: only the second is left.
		store.sync(file, [human('second')])
		expect(readPendingInput(file)).toMatchObject({ count: 1, text: 'second' })
		store.sync(file, [])
		expect(existsSync(file)).toBe(false)
	})

	it('keeps only what a person typed', () => {
		const store = new PendingInputStore()
		store.sync(file, [
			{ kind: 'human', text: '/compact', command: true, recallable: true } as QueuedPrompt,
			{ kind: 'human', text: 'not recallable' } as QueuedPrompt,
			{ kind: 'notice', text: 'a run ended', generation: 1 },
			human('typed', { recallText: 'typed as written' }),
		])
		expect(readPendingInput(file)).toMatchObject({ count: 1, text: 'typed as written' })
	})

	it('keeps the recalled attachments and triggers', () => {
		const store = new PendingInputStore()
		const attachment = { kind: 'image', mediaType: 'image/png', data: 'AAAA' }
		store.sync(file, [human('look', { attachments: [attachment], triggers: ['hypermode'] })])
		expect(readPendingInput(file)).toMatchObject({
			attachments: [attachment],
			triggers: ['hypermode'],
		})
	})

	it('does not erase a file it only adopted, so a resume can still read it', () => {
		const first = new PendingInputStore()
		first.sync(file, [human('queued before the quit')])
		const resumed = new PendingInputStore()
		resumed.sync(file, [])
		resumed.sync(file, [])
		expect(readPendingInput(file)?.text).toBe('queued before the quit')
		// The first change after that replaces it: the message was sent.
		resumed.sync(file, [human('new')])
		resumed.sync(file, [])
		expect(existsSync(file)).toBe(false)
	})

	it('leaving a conversation saves what waits and stops writing its file', () => {
		const store = new PendingInputStore()
		const other = join(dir, 'other.json')
		store.sync(file, [human('waiting')])
		store.leave(file, [human('waiting'), human('also waiting')])
		// The queue is emptied by the switch while the old file is still named.
		store.sync(file, [])
		expect(readPendingInput(file)).toMatchObject({ count: 2 })
		store.sync(other, [])
		expect(existsSync(other)).toBe(false)
		expect(readPendingInput(file)).toMatchObject({ count: 2 })
	})

	it('mirrors text a resume put in the box until the box is emptied', () => {
		const first = new PendingInputStore()
		first.sync(file, [human('alpha'), human('beta')])
		const resumed = new PendingInputStore()
		// The box holds the restored text: the file follows it, as the only copy on disk.
		resumed.sync(file, [], { text: 'alpha\nbeta' })
		expect(readPendingInput(file)).toMatchObject({ text: 'alpha\nbeta' })
		// Edited in the box.
		resumed.sync(file, [], { text: 'alpha' })
		expect(readPendingInput(file)?.text).toBe('alpha')
		// Sent or deleted: the file goes with it.
		resumed.sync(file, [])
		expect(existsSync(file)).toBe(false)
	})

	it('leaving twice does not overwrite what the first leave saved', () => {
		const store = new PendingInputStore()
		store.sync(file, [human('one'), human('two')])
		store.leave(file, [human('one'), human('two')], { text: 'box' })
		// The exit after the reply was stopped: the queue is empty now.
		store.leave(file, [], { text: 'box' })
		expect(readPendingInput(file)).toMatchObject({ count: 3, text: 'box\none\ntwo' })
	})

	it('leaving for another conversation takes its mirrored box text out of the file', () => {
		const store = new PendingInputStore()
		store.sync(file, [], { text: 'carried' })
		expect(readPendingInput(file)?.text).toBe('carried')
		store.leave(file, [])
		expect(existsSync(file)).toBe(false)
	})

	it('reads nothing from a file that is not its own', () => {
		writeFileSync(file, '{"v":2,"kind":"pending-input","messages":[{"text":"x"}]}')
		expect(readPendingInput(file)).toBeNull()
		writeFileSync(file, 'not json')
		expect(readPendingInput(file)).toBeNull()
		expect(readPendingInput(join(dir, 'missing.json'))).toBeNull()
		writeFileSync(file, readFileSync(file))
	})
})
