import { describe, expect, it, vi } from 'vitest'
import type { DraftSettings } from '../shared/protocol.js'
import { DraftSettingsStore } from './draft-settings-store.js'

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((yes, no) => {
		resolve = yes
		reject = no
	})
	return { promise, resolve, reject }
}

const choice: DraftSettings = {
	choice: { provider: 'codex-cli', model: 'actual-native-model' },
	options: { permissionMode: 'prompt', effort: 'high' },
}
const otherChoice: DraftSettings = {
	choice: { provider: 'zen', model: 'actual-provider-model' },
	options: { permissionMode: 'plan' },
}

describe('saved draft settings admission', () => {
	it('joins a first read already in flight instead of reading the owner twice', async () => {
		const pending = deferred<DraftSettings>()
		const read = vi
			.fn<(_owner: string) => Promise<DraftSettings>>()
			.mockReturnValue(pending.promise)
		const loading: boolean[] = []
		const store = new DraftSettingsStore(
			read,
			async () => {},
			(_owner, snapshot) => loading.push(snapshot.loading),
			() => {},
		)
		const first = store.load('session')
		const refreshing = store.reload('session')
		pending.resolve(choice)
		await Promise.all([first, refreshing])
		expect(read).toHaveBeenCalledTimes(1)
		// Loading went true once and false once: the picker is not disabled a second time.
		expect(loading).toEqual([true, false])
		expect(store.snapshot('session').value).toEqual(choice)
	})
	it('coalesces overlapping authoritative refreshes into one admitted snapshot', async () => {
		const started = deferred<void>()
		const refreshed = deferred<DraftSettings>()
		const read = vi
			.fn<(_owner: string) => Promise<DraftSettings>>()
			.mockResolvedValueOnce(choice)
			.mockImplementationOnce(() => {
				started.resolve()
				return refreshed.promise
			})
		const store = new DraftSettingsStore(
			read,
			async () => {},
			() => {},
			() => {},
		)
		await store.load('session')
		const first = store.reload('session')
		const second = store.reload('session')
		expect(first).toBe(second)
		await started.promise
		expect(read).toHaveBeenCalledTimes(2)
		refreshed.resolve(otherChoice)
		await Promise.all([first, second])
		expect(store.snapshot('session')).toEqual({
			value: otherChoice,
			loading: false,
			error: undefined,
		})
	})
	it('refuses a cancelled refresh without letting its settlement retire the returning owner read', async () => {
		const previous = deferred<DraftSettings>()
		const current = deferred<DraftSettings>()
		const oldStarted = deferred<void>()
		const newStarted = deferred<void>()
		const read = vi
			.fn<(_owner: string) => Promise<DraftSettings>>()
			.mockImplementationOnce(() => {
				oldStarted.resolve()
				return previous.promise
			})
			.mockImplementationOnce(() => {
				newStarted.resolve()
				return current.promise
			})
		const store = new DraftSettingsStore(
			read,
			async () => {},
			() => {},
			() => {},
		)
		const older = store.reload('session')
		const refused = expect(older).rejects.toThrow('message settings changed while loading')
		await oldStarted.promise
		store.cancelRead('session')
		const newer = store.reload('session')
		await newStarted.promise
		previous.resolve(choice)
		await refused
		expect(store.snapshot('session').loading).toBe(true)
		expect(store.reload('session')).toBe(newer)
		current.resolve(otherChoice)
		await newer
		expect(store.get('session')).toEqual(otherChoice)
	})
	it('refuses a refresh superseded by queued saves and waits for those writes before the next refresh', async () => {
		const previous = deferred<DraftSettings>()
		const current = deferred<DraftSettings>()
		const oldStarted = deferred<void>()
		const newStarted = deferred<void>()
		const writeStarted = deferred<void>()
		const firstWrite = deferred<void>()
		const read = vi
			.fn<(_owner: string) => Promise<DraftSettings>>()
			.mockImplementationOnce(() => {
				oldStarted.resolve()
				return previous.promise
			})
			.mockImplementationOnce(() => {
				newStarted.resolve()
				return current.promise
			})
		const write = vi
			.fn<(_owner: string, _value: DraftSettings) => Promise<void>>()
			.mockImplementationOnce(() => {
				writeStarted.resolve()
				return firstWrite.promise
			})
			.mockResolvedValueOnce(undefined)
		const store = new DraftSettingsStore(
			read,
			write,
			() => {},
			() => {},
		)
		const older = store.reload('session')
		const refused = expect(older).rejects.toThrow('message settings changed while loading')
		await oldStarted.promise
		const first = store.save('session', choice)
		await writeStarted.promise
		const second = store.save('session', otherChoice)
		const reloading = store.reload('session')
		previous.resolve(choice)
		await refused
		expect(read).toHaveBeenCalledOnce()
		expect(store.get('session')).toEqual(otherChoice)
		firstWrite.resolve()
		await Promise.all([first, second])
		await newStarted.promise
		current.resolve(otherChoice)
		await reloading
		expect(write.mock.calls.map(([, value]) => value)).toEqual([choice, otherChoice])
		expect(store.get('session')).toEqual(otherChoice)
		expect(store.snapshot('session').loading).toBe(false)
	})
	it('keeps a failed read unavailable and recovers the actual saved model on explicit retry', async () => {
		const failed = vi.fn()
		const changed = vi.fn()
		const read = vi
			.fn<() => Promise<DraftSettings>>()
			.mockRejectedValueOnce(new Error('IPC read failed'))
			.mockResolvedValueOnce(choice)
		const write = vi.fn<() => Promise<void>>()
		const store = new DraftSettingsStore(read, write, changed, failed)
		await store.load('session')
		expect(store.snapshot('session')).toEqual({
			value: undefined,
			loading: true,
			error: 'Saved message settings could not be loaded. Try again.',
		})
		expect(changed.mock.calls.every(([, snapshot]) => snapshot.value === undefined)).toBe(true)
		expect(failed).toHaveBeenCalledOnce()
		expect(write).not.toHaveBeenCalled()
		await store.retry('session')
		expect(store.snapshot('session')).toEqual({ value: choice, loading: false, error: undefined })
		expect(read).toHaveBeenCalledTimes(2)
	})
	it('asks a read that failed once again on the next reconnect, and then leaves it to the person', async () => {
		const read = vi
			.fn<() => Promise<DraftSettings>>()
			.mockRejectedValueOnce(new Error('IPC read failed'))
			.mockRejectedValueOnce(new Error('IPC read failed again'))
			.mockResolvedValue(choice)
		const store = new DraftSettingsStore(read, vi.fn(), vi.fn(), vi.fn())
		await store.load('session')
		expect(read).toHaveBeenCalledTimes(1)
		store.reconnected()
		await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
		await vi.waitFor(() => expect(store.snapshot('session').error).toBeDefined())
		// The retry failed too: later connection events do not ask again.
		store.reconnected()
		store.reconnected()
		expect(read).toHaveBeenCalledTimes(2)
		// The explicit Try again still works.
		await store.retry('session')
		expect(store.snapshot('session').value).toEqual(choice)
	})
	it('a read that failed once and recovers on reconnect shows its settings', async () => {
		const read = vi
			.fn<() => Promise<DraftSettings>>()
			.mockRejectedValueOnce(new Error('IPC read failed'))
			.mockResolvedValue(choice)
		const store = new DraftSettingsStore(read, vi.fn(), vi.fn(), vi.fn())
		await store.load('session')
		store.reconnected()
		await vi.waitFor(() => expect(store.snapshot('session').value).toEqual(choice))
		expect(store.snapshot('session').error).toBeUndefined()
	})
	it('accepts a successful empty draft without treating it as a read failure', async () => {
		const read = vi.fn(async () => ({}))
		const store = new DraftSettingsStore(
			read,
			async () => {},
			() => {},
			() => {},
		)
		await store.load('project:known')
		expect(store.snapshot('project:known')).toEqual({ value: {}, loading: false, error: undefined })
		await store.load('project:known')
		expect(read).toHaveBeenCalledOnce()
	})
	it('does not let an older read replace a newer explicit choice while its save is pending', async () => {
		const olderRead = deferred<DraftSettings>()
		const saved = deferred<void>()
		const store = new DraftSettingsStore(
			() => olderRead.promise,
			() => saved.promise,
			() => {},
			() => {},
		)
		const reading = store.load('session')
		const saving = store.save('session', choice)
		olderRead.resolve(otherChoice)
		await reading
		expect(store.get('session')).toEqual(choice)
		expect(store.snapshot('session').loading).toBe(true)
		saved.resolve()
		await saving
		expect(store.snapshot('session')).toEqual({ value: choice, loading: false, error: undefined })
	})
	it('retains an unconfirmed explicit choice after save failure and retries that write', async () => {
		const read = vi.fn(async () => otherChoice)
		const write = vi
			.fn<(_owner: string, _value: DraftSettings) => Promise<void>>()
			.mockRejectedValueOnce(new Error('IPC write failed'))
			.mockResolvedValueOnce(undefined)
		const store = new DraftSettingsStore(
			read,
			write,
			() => {},
			() => {},
		)
		await expect(store.save('session', choice)).rejects.toThrow('IPC write failed')
		expect(store.snapshot('session')).toEqual({
			value: choice,
			loading: true,
			error: 'Message settings could not be saved. Try again.',
		})
		await store.retry('session')
		expect(read).not.toHaveBeenCalled()
		expect(write.mock.calls.map(([, value]) => value)).toEqual([choice, choice])
		expect(store.snapshot('session')).toEqual({ value: choice, loading: false, error: undefined })
	})
	it('serializes owner writes after failure without rolling back a later model selection', async () => {
		const firstStarted = deferred<void>()
		const firstWrite = deferred<void>()
		const write = vi
			.fn<(_owner: string, _value: DraftSettings) => Promise<void>>()
			.mockImplementationOnce(() => {
				firstStarted.resolve()
				return firstWrite.promise
			})
			.mockResolvedValueOnce(undefined)
		const store = new DraftSettingsStore(
			async () => ({}),
			write,
			() => {},
			() => {},
		)
		await store.load('session')
		const savingFirst = store.save('session', choice)
		const firstRefused = expect(savingFirst).rejects.toThrow('first write failed')
		const savingSecond = store.save('session', otherChoice)
		await firstStarted.promise
		expect(write).toHaveBeenCalledTimes(1)
		expect(store.get('session')).toEqual(otherChoice)
		firstWrite.reject(new Error('first write failed'))
		await firstRefused
		await savingSecond
		expect(write.mock.calls.map(([, value]) => value)).toEqual([choice, otherChoice])
		expect(store.snapshot('session')).toEqual({
			value: otherChoice,
			loading: false,
			error: undefined,
		})
	})
	it('fences a cancelled owner read and prevents its late failure from affecting another project', async () => {
		const previous = deferred<DraftSettings>()
		const failed = vi.fn()
		const read = vi.fn((owner: string) =>
			owner === 'project:previous' ? previous.promise : Promise.resolve(choice),
		)
		const store = new DraftSettingsStore(
			read,
			async () => {},
			() => {},
			failed,
		)
		const older = store.load('project:previous')
		store.cancelRead('project:previous')
		await store.load('project:current')
		previous.reject(new Error('late read failure'))
		await older
		expect(failed).not.toHaveBeenCalled()
		expect(store.snapshot('project:previous')).toEqual({
			value: undefined,
			loading: true,
			error: undefined,
		})
		expect(store.snapshot('project:current')).toEqual({
			value: choice,
			loading: false,
			error: undefined,
		})
	})
	it('reacquires the actual main choices after another pane has owned the conversation', async () => {
		const read = vi
			.fn<(_owner: string) => Promise<DraftSettings>>()
			.mockResolvedValueOnce(choice)
			.mockResolvedValueOnce(otherChoice)
		const store = new DraftSettingsStore(
			read,
			async () => {},
			() => {},
			() => {},
		)
		await store.load('session')
		expect(store.get('session')).toEqual(choice)
		await store.reload('session')
		expect(store.get('session')).toEqual(otherChoice)
		expect(store.snapshot('session')).toEqual({
			value: otherChoice,
			loading: false,
			error: undefined,
		})
		expect(read).toHaveBeenCalledTimes(2)
	})
	it('waits for a pending local save before reloading authoritative choices', async () => {
		const started = deferred<void>()
		const saved = deferred<void>()
		const read = vi.fn(async () => choice)
		const store = new DraftSettingsStore(
			read,
			async () => {
				started.resolve()
				await saved.promise
			},
			() => {},
			() => {},
		)
		const saving = store.save('session', choice)
		await started.promise
		const reloading = store.reload('session')
		expect(read).not.toHaveBeenCalled()
		saved.resolve()
		await Promise.all([saving, reloading])
		expect(read).toHaveBeenCalledExactlyOnceWith('session')
		expect(store.get('session')).toEqual(choice)
	})
	it('preserves a failed local save instead of replacing it with an older main choice on reacquisition', async () => {
		const read = vi.fn(async () => otherChoice)
		const failure = new Error('write failed')
		const write = vi
			.fn<(_owner: string, _value: DraftSettings) => Promise<void>>()
			.mockRejectedValueOnce(failure)
			.mockResolvedValue(undefined)
		const store = new DraftSettingsStore(
			read,
			write,
			() => {},
			() => {},
		)
		await expect(store.save('session', choice)).rejects.toBe(failure)
		await expect(store.reload('session')).rejects.toBe(failure)
		expect(read).not.toHaveBeenCalled()
		expect(store.get('session')).toEqual(choice)
		expect(store.snapshot('session').error).toBe('Message settings could not be saved. Try again.')
		await store.retry('session')
		await store.reload('session')
		expect(read).toHaveBeenCalledExactlyOnceWith('session')
	})
	it('refuses transfer readiness when the authoritative settings refresh fails', async () => {
		const read = vi
			.fn<(_owner: string) => Promise<DraftSettings>>()
			.mockResolvedValueOnce(choice)
			.mockRejectedValueOnce(new Error('read failed'))
		const failed = vi.fn()
		const store = new DraftSettingsStore(
			read,
			async () => {},
			() => {},
			failed,
		)
		await store.load('session')
		await expect(store.reload('session')).rejects.toThrow('could not be loaded')
		expect(store.snapshot('session').loading).toBe(true)
		expect(store.get('session')).toEqual(choice)
		expect(failed).toHaveBeenCalledOnce()
	})
})

describe('a permission mode the engine refused', () => {
	const REASON =
		'The mode that skips every question is off. Turn on Allow bypass permissions mode in Settings first.'

	it('goes back to the mode before it and says why, so the menu never shows what was not taken', async () => {
		const failures: unknown[] = []
		const store = new DraftSettingsStore(
			async () => choice,
			async () => ({ permissionModeRefused: REASON }),
			() => {},
			(_owner, error) => failures.push(error),
		)
		await store.load('session')

		await store.save('session', {
			...choice,
			options: { ...choice.options, permissionMode: 'bypass' },
		})

		expect(store.get('session').options).toEqual({ permissionMode: 'prompt', effort: 'high' })
		expect(store.snapshot('session').value?.options?.permissionMode).toBe('prompt')
		expect(failures).toEqual([new Error(REASON)])
	})

	it('keeps the new mode when the engine took it', async () => {
		const failures: unknown[] = []
		const store = new DraftSettingsStore(
			async () => choice,
			async () => undefined,
			() => {},
			(_owner, error) => failures.push(error),
		)
		await store.load('session')

		await store.save('session', {
			...choice,
			options: { ...choice.options, permissionMode: 'bypass' },
		})

		expect(store.get('session').options?.permissionMode).toBe('bypass')
		expect(failures).toEqual([])
	})
})

it('keeps a pending model across a store restart and clears it only when applied', async () => {
	let persisted: DraftSettings = {}
	const makeStore = () =>
		new DraftSettingsStore(
			async () => structuredClone(persisted),
			async (_owner, value) => {
				persisted = structuredClone(value)
			},
			() => {},
			() => {},
		)
	const pending = { ...otherChoice, modelPending: true as const }
	await makeStore().save('conversation', pending)
	const store = makeStore()
	await store.load('conversation')
	expect(store.get('conversation')).toEqual(pending)
	await expect(
		store.applyModel('conversation', async () => {
			throw new Error('Wait for active work to finish.')
		}),
	).rejects.toThrow('Wait for active work to finish.')
	expect(store.get('conversation')).toEqual(pending)
	expect(persisted).toEqual(pending)
	await store.applyModel('conversation', async () => {})
	expect(store.get('conversation')).toEqual(otherChoice)
	expect(persisted).toEqual(otherChoice)
})
