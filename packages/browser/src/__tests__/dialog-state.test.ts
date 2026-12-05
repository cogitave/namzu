import { describe, expect, it, vi } from 'vitest'
import { PlaywrightBrowserHost } from '../host.js'

const origin = 'https://shop.example.com'

function deferred() {
	let resolve!: () => void
	let reject!: (reason: Error) => void
	const promise = new Promise<void>((onResolve, onReject) => {
		resolve = onResolve
		reject = onReject
	})
	return { promise, resolve, reject }
}

function setup() {
	const host = new PlaywrightBrowserHost({ sites: { [origin]: 'act' } })
	const tab = {
		id: 't1',
		page: { url: () => origin, isClosed: () => false },
		mainFrameCommits: 0,
	}
	const internals = host as unknown as {
		activeTab(): Promise<typeof tab>
		settle(): Promise<{ quiet: boolean; waitedMs: number; capMs: number }>
		readTree(): Promise<unknown>
		beginDocumentResponseChange(): Promise<undefined>
		finishDocumentResponseChange(): Promise<void>
		checkHuman(): Promise<void>
		perform(): Promise<void>
		unknownOnFailure(tab: unknown, action: 'click', run: () => Promise<void>): Promise<void>
		onDialog(tab: unknown, dialog: unknown): void
	}
	vi.spyOn(internals, 'activeTab').mockResolvedValue(tab)
	const settle = vi
		.spyOn(internals, 'settle')
		.mockResolvedValue({ quiet: true, waitedMs: 0, capMs: 2000 })
	vi.spyOn(internals, 'readTree').mockResolvedValue({ whole: { text: '', refs: new Map() } })
	vi.spyOn(internals, 'beginDocumentResponseChange').mockResolvedValue(undefined)
	vi.spyOn(internals, 'finishDocumentResponseChange').mockResolvedValue(undefined)
	vi.spyOn(internals, 'checkHuman').mockResolvedValue(undefined)
	const dispatch = vi.spyOn(internals, 'perform').mockResolvedValue(undefined)
	return {
		tab,
		settle,
		dispatch,
		run: (runner: () => Promise<void>) => internals.unknownOnFailure(tab, 'click', runner),
		open: (message = 'Order ready', onTab: unknown = tab) =>
			internals.onDialog(onTab, { type: () => 'alert', message: () => message }),
		click: (snapshot = false) => host.act({ action: 'click', text: 'Open', origin, snapshot }),
	}
}

const alertCases = ['Order ready', '', 'Sipariş hazır', '注文完了', 'Ready! 🎉'].flatMap(
	(message) =>
		[false, true].flatMap((snapshot) =>
			[false, true].map((timeoutBeforeResult) => ({ message, snapshot, timeoutBeforeResult })),
		),
)

describe('browser action dialog state', () => {
	it.each(alertCases)(
		'returns alert $message (snapshot $snapshot, early timeout $timeoutBeforeResult)',
		async ({ message, snapshot, timeoutBeforeResult }) => {
			const fixture = setup()
			const started = deferred()
			const input = deferred()
			fixture.dispatch.mockImplementationOnce(() =>
				fixture.run(() => {
					started.resolve()
					return input.promise
				}),
			)
			const click = fixture.click(snapshot)
			await started.promise
			if (timeoutBeforeResult) input.reject(new Error('input timed out'))
			fixture.open(message)
			await expect(click).resolves.toMatchObject({
				dialog: { type: 'alert', message },
				effect: { dispatched: true, navigationCommitted: false, dialogPending: true },
			})
			if (!timeoutBeforeResult) input.reject(new Error('input timed out after the result'))
			expect(fixture.dispatch).toHaveBeenCalledOnce()
			expect(fixture.settle).toHaveBeenCalledOnce()
		},
	)

	it('returns the dialog if it opens during an unsuccessful settle', async () => {
		const fixture = setup()
		const started = deferred()
		const settling = deferred()
		fixture.settle.mockImplementationOnce(async () => ({ quiet: true, waitedMs: 0, capMs: 500 }))
		fixture.settle.mockImplementationOnce(() => {
			started.resolve()
			return settling.promise.then(() => {
				throw new Error('expected settle rejection')
			})
		})
		const click = fixture.click()
		await started.promise
		fixture.open()
		settling.reject(new Error('settle failed'))
		await expect(click).resolves.toMatchObject({ effect: { dialogPending: true } })
	})

	it('keeps an unknown outcome when the dialog belongs to a different tab', async () => {
		const fixture = setup()
		const started = deferred()
		const input = deferred()
		fixture.dispatch.mockImplementationOnce(() =>
			fixture.run(() => {
				started.resolve()
				return input.promise
			}),
		)
		const click = fixture.click()
		await started.promise
		fixture.open('Other tab', { id: 't2' })
		input.reject(new Error('input timed out'))
		await expect(click).rejects.toMatchObject({ code: 'browser_outcome_unknown' })
		expect(fixture.dispatch).toHaveBeenCalledOnce()
	})
})
