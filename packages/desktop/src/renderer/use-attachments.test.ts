import { beforeEach, expect, it, vi } from 'vitest'
import type { AttachmentInput, AttachmentView, DesktopApi } from '../shared/protocol.js'
import { useAttachments } from './use-attachments.js'

// Exercise the actual hook's read and mutation handlers, choosing exactly when
// the owner effect starts or cleans up. No DOM timing or live IPC is involved.
const hooks = vi.hoisted(() => ({
	refs: [] as { current: unknown }[],
	refIndex: 0,
	states: [] as unknown[],
	stateIndex: 0,
	callbacks: [] as { value: unknown; dependencies: readonly unknown[] }[],
	callbackIndex: 0,
	memos: [] as { value: unknown; dependencies: readonly unknown[] }[],
	memoIndex: 0,
	setups: [] as (() => undefined | (() => void))[],
	layoutSetups: [] as { setup: () => undefined | (() => void); dependencies: readonly unknown[] }[],
}))
vi.mock('react', async (original) => ({
	...(await original<typeof import('react')>()),
	useRef(initial: unknown) {
		const index = hooks.refIndex++
		hooks.refs[index] ??= { current: initial }
		return hooks.refs[index]
	},
	useState(initial: unknown) {
		const index = hooks.stateIndex++
		if (!(index in hooks.states)) hooks.states[index] = initial
		return [
			hooks.states[index],
			(value: unknown) => {
				hooks.states[index] = typeof value === 'function' ? value(hooks.states[index]) : value
			},
		]
	},
	useCallback(value: unknown, dependencies: readonly unknown[]) {
		const index = hooks.callbackIndex++
		const previous = hooks.callbacks[index]
		if (
			!previous ||
			dependencies.length !== previous.dependencies.length ||
			dependencies.some((dependency, position) => dependency !== previous.dependencies[position])
		)
			hooks.callbacks[index] = { value, dependencies }
		return hooks.callbacks[index]?.value
	},
	useMemo<T>(create: () => T, dependencies: readonly unknown[]): T {
		const index = hooks.memoIndex++
		const previous = hooks.memos[index]
		if (
			!previous ||
			dependencies.length !== previous.dependencies.length ||
			dependencies.some((dependency, position) => dependency !== previous.dependencies[position])
		)
			hooks.memos[index] = { value: create(), dependencies }
		return hooks.memos[index]?.value as T
	},
	useLayoutEffect(setup: () => undefined | (() => void), dependencies: readonly unknown[]) {
		hooks.layoutSetups.push({ setup, dependencies })
	},
	useEffect(setup: () => undefined | (() => void)) {
		hooks.setups.push(setup)
	},
}))

beforeEach(() => {
	hooks.refs = []
	hooks.refIndex = 0
	hooks.states = []
	hooks.stateIndex = 0
	hooks.callbacks = []
	hooks.callbackIndex = 0
	hooks.setups = []
	hooks.memos = []
	hooks.memoIndex = 0
	hooks.layoutSetups = []
})
function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((yes, no) => {
		resolve = yes
		reject = no
	})
	return { promise, resolve, reject }
}
function file(id: string): AttachmentView {
	return { id, name: `${id}.txt`, kind: 'text', size: 5, mediaType: 'text/plain' }
}
function fixture() {
	const attachments = vi.fn<DesktopApi['attachments']>()
	const pickAttachments = vi.fn<DesktopApi['pickAttachments']>()
	const addAttachments = vi
		.fn<DesktopApi['addAttachments']>()
		.mockImplementation(async (_owner, files) => files.map(({ name }) => file(name)))
	const report = vi.fn()
	const api = { attachments, pickAttachments, addAttachments } as unknown as DesktopApi
	let layouts: {
		dependencies: readonly unknown[]
		cleanup: undefined | (() => void)
	}[] = []
	const render = (owner = 'session', connected = true, bridge = api, commit = true) => {
		hooks.refIndex = 0
		hooks.stateIndex = 0
		hooks.callbackIndex = 0
		hooks.memoIndex = 0
		hooks.setups = []
		hooks.layoutSetups = []
		const result = useAttachments(owner, connected, report, bridge)
		if (commit)
			for (const [index, { setup, dependencies }] of hooks.layoutSetups.entries()) {
				const previous = layouts[index]
				if (
					!previous ||
					dependencies.some(
						(dependency, position) => dependency !== previous.dependencies[position],
					)
				) {
					previous?.cleanup?.()
					layouts[index] = { dependencies, cleanup: setup() }
				}
			}
		return result
	}
	const speculativeRender = (owner = 'session', bridge = api) => {
		const memos = hooks.memos.slice()
		const callbacks = hooks.callbacks.slice()
		const result = render(owner, true, bridge, false)
		hooks.memos = memos
		hooks.callbacks = callbacks
		return result
	}
	const startEligibilityEffect = () => hooks.setups[0]?.()
	const startLifetimeEffect = () => {
		const captured = layouts[1]
		return () => {
			captured?.cleanup?.()
			if (layouts[1] === captured) layouts = []
		}
	}
	const startEffect = () => {
		const leave = startLifetimeEffect()
		const cleanups = hooks.setups.map((setup) => setup())
		return () => {
			leave()
			for (const cleanup of cleanups) cleanup?.()
		}
	}
	return {
		attachments,
		pickAttachments,
		report,
		render,
		speculativeRender,
		startEffect,
		startEligibilityEffect,
		startLifetimeEffect,
	}
}

it('keeps the selected owner opening reload admitted while history or harness readiness pauses', async () => {
	const { attachments, report, render, startEligibilityEffect, startLifetimeEffect } = fixture()
	const read = deferred<AttachmentView[]>()
	attachments.mockReturnValue(read.promise)
	const opening = render()
	const reload = opening.reload('session')
	const pauseEligibility = startEligibilityEffect()
	const leaveOwner = startLifetimeEffect()
	await Promise.resolve()
	// A harness switch reopens this same owner while pending history disables
	// automatic attachment reads. It must keep the explicit setup read alive.
	pauseEligibility?.()
	render('session', false)
	startEligibilityEffect()
	read.resolve([file('saved')])
	await reload
	expect(render('session', false).files).toEqual([file('saved')])
	expect(report).not.toHaveBeenCalled()
	render('session', true)
	startEligibilityEffect()
	expect(attachments).toHaveBeenCalledExactlyOnceWith('session')
	expect(render().loaded).toBe(true)
	leaveOwner?.()
})

it('keeps a reload started while readiness is paused when that same owner becomes ready', async () => {
	const { attachments, report, render, startEligibilityEffect, startLifetimeEffect } = fixture()
	const read = deferred<AttachmentView[]>()
	attachments.mockReturnValue(read.promise)
	const opening = render('session', false)
	startEligibilityEffect()
	const leaveOwner = startLifetimeEffect()
	const reload = opening.reload('session')
	render('session', true)
	startEligibilityEffect()
	await Promise.resolve()
	read.resolve([file('fresh')])
	await reload
	expect(render().files).toEqual([file('fresh')])
	expect(attachments).toHaveBeenCalledExactlyOnceWith('session')
	expect(report).not.toHaveBeenCalled()
	leaveOwner?.()
})

it('refuses a committed retired bridge snapshot without reporting its refusal in the new pane', async () => {
	const { attachments, report, render, startEffect } = fixture()
	const previous = deferred<AttachmentView[]>()
	const current = deferred<AttachmentView[]>()
	attachments.mockReturnValue(previous.promise)
	const opening = render()
	const reload = opening.reload('session')
	const refused = expect(reload).rejects.toThrow('attachments changed while loading')
	const cleanup = startEffect()
	const nextAttachments = vi.fn<DesktopApi['attachments']>().mockReturnValue(current.promise)
	const nextBridge = { attachments: nextAttachments } as unknown as DesktopApi
	// Layout commits retire the bridge before the old passive observer cleans up.
	render('session', true, nextBridge)
	previous.resolve([file('retired')])
	await refused
	expect(render('session', true, nextBridge).files).toEqual([])
	const returning = render('session', true, nextBridge)
	const reloading = returning.reload('session')
	// The old bridge's delayed cleanup cannot retire a new bridge's same-owner read.
	cleanup?.()
	startEffect()
	current.resolve([file('current')])
	await reloading
	expect(render('session', true, nextBridge).files).toEqual([file('current')])
	expect(nextAttachments).toHaveBeenCalledExactlyOnceWith('session')
	expect(report).not.toHaveBeenCalled()
})

it('shares an explicit opening reload with the newly selected owner effect and admits files before it resolves', async () => {
	const { attachments, render, startEffect } = fixture()
	const read = deferred<AttachmentView[]>()
	attachments.mockReturnValue(read.promise)
	const opening = render()
	const reloading = opening.reload('session')
	startEffect()
	await Promise.resolve()
	expect(attachments).toHaveBeenCalledExactlyOnceWith('session')
	expect(render().loaded).toBe(false)
	read.resolve([file('saved')])
	await reloading
	expect(render().loaded).toBe(true)
	expect(render().files).toEqual([file('saved')])
	expect(opening.get('session')).toEqual([file('saved')])
})

it('shares an initial owner read with explicit reload, reports its failure, and permits a fresh retry', async () => {
	const { attachments, report, render, startEffect } = fixture()
	const read = deferred<AttachmentView[]>()
	const failure = new Error('Read refused')
	attachments.mockReturnValueOnce(read.promise).mockResolvedValueOnce([file('recovered')])
	const opening = render()
	startEffect()
	const reloading = opening.reload('session')
	const refused = expect(reloading).rejects.toBe(failure)
	read.reject(failure)
	await refused
	expect(attachments).toHaveBeenCalledExactlyOnceWith('session')
	expect(report).toHaveBeenCalledExactlyOnceWith(failure)
	expect(render().loaded).toBe(false)
	await opening.reload('session')
	expect(attachments).toHaveBeenCalledTimes(2)
	expect(render().files).toEqual([file('recovered')])
})

it('refreshes authoritative files on later explicit reloads while an admitted owner effect stays warm', async () => {
	const { attachments, render, startEffect } = fixture()
	attachments.mockResolvedValueOnce([file('before')]).mockResolvedValueOnce([file('after')])
	const opening = render()
	await opening.reload('session')
	startEffect()
	expect(attachments).toHaveBeenCalledOnce()
	await opening.reload('session')
	expect(attachments).toHaveBeenCalledTimes(2)
	expect(render().files).toEqual([file('after')])
})

it('rejects a read superseded by an admitted chooser result without replacing its files', async () => {
	const { attachments, pickAttachments, render, startEffect, report } = fixture()
	const read = deferred<AttachmentView[]>()
	const picked = deferred<AttachmentInput[]>()
	attachments.mockReturnValue(read.promise)
	pickAttachments.mockReturnValue(picked.promise)
	const opening = render()
	const picking = opening.pick()
	const reloading = opening.reload('session')
	const refused = expect(reloading).rejects.toThrow('attachments changed while loading')
	startEffect()
	picked.resolve([{ name: 'authored', bytes: new Uint8Array([65]) }])
	await picking
	read.resolve([file('old')])
	await refused
	expect(render().files).toEqual([file('authored')])
	expect(report).not.toHaveBeenCalled()
})

it('starts a fresh read after a mutation begins and rejects the earlier snapshot', async () => {
	const { attachments, pickAttachments, render } = fixture()
	const before = deferred<AttachmentView[]>()
	const after = deferred<AttachmentView[]>()
	const picked = deferred<AttachmentInput[]>()
	attachments.mockReturnValueOnce(before.promise).mockReturnValueOnce(after.promise)
	pickAttachments.mockReturnValue(picked.promise)
	const opening = render()
	const previous = opening.reload('session')
	const refused = expect(previous).rejects.toThrow('attachments changed while loading')
	const picking = opening.pick()
	const current = opening.reload('session')
	before.resolve([file('old')])
	await refused
	after.resolve([file('during')])
	await current
	expect(attachments).toHaveBeenCalledTimes(2)
	expect(render().files).toEqual([file('during')])
	picked.resolve([{ name: 'authored', bytes: new Uint8Array([65]) }])
	await picking
	expect(render().files).toEqual([file('authored')])
})

it('retires a pending owner read on cleanup and requires a fresh read when that owner returns', async () => {
	const { attachments, report, render, startEffect } = fixture()
	const previous = deferred<AttachmentView[]>()
	const current = deferred<AttachmentView[]>()
	attachments.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise)
	const opening = render()
	const older = opening.reload('session')
	const refused = expect(older).rejects.toThrow('attachments changed while loading')
	const cleanup = startEffect()
	cleanup?.()
	const returning = render()
	const reloading = returning.reload('session')
	startEffect()
	previous.resolve([file('old')])
	await refused
	expect(returning.get('session')).toEqual([])
	current.resolve([file('current')])
	await reloading
	expect(attachments).toHaveBeenCalledTimes(2)
	expect(render().files).toEqual([file('current')])
	expect(report).not.toHaveBeenCalled()
})

it('suppresses a departed owner failure before its passive observer cleanup', async () => {
	const f = fixture()
	const read = deferred<AttachmentView[]>()
	f.attachments.mockReturnValue(read.promise)
	const opening = f.render('previous')
	f.startEligibilityEffect()
	const refreshing = opening.reload('previous')
	const refused = expect(refreshing).rejects.toThrow('Previous owner read failed')
	await Promise.resolve()
	// Commit B without cleaning up A's passive effect: A cannot use the current
	// error handler merely because its eligibility cleanup has not run yet.
	f.render('current', false)
	read.reject(new Error('Previous owner read failed'))
	await refused
	expect(f.report).not.toHaveBeenCalled()
	expect(f.render('current', false).files).toEqual([])
})

it('fences a departed read when the same owner returns before old observer cleanup', async () => {
	const f = fixture()
	const previous = deferred<AttachmentView[]>()
	const current = deferred<AttachmentView[]>()
	f.attachments.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise)
	const opening = f.render()
	f.startEligibilityEffect()
	const older = opening.reload('session')
	const refused = expect(older).rejects.toThrow('attachments changed while loading')
	await Promise.resolve()
	f.render('another-owner', false)
	const returning = f.render()
	f.startEligibilityEffect()
	const newer = returning.reload('session')
	previous.resolve([file('retired')])
	await refused
	expect(f.render().files).toEqual([])
	expect(f.report).not.toHaveBeenCalled()
	current.resolve([file('current')])
	await newer
	expect(f.render().files).toEqual([file('current')])
	expect(f.attachments).toHaveBeenCalledTimes(2)
})

it.each(['owner', 'api'] as const)(
	'keeps the committed read when a speculative %s render never commits',
	async (replacement) => {
		const f = fixture()
		const read = deferred<AttachmentView[]>()
		f.attachments.mockReturnValue(read.promise)
		const opening = f.render()
		f.startEligibilityEffect()
		const refreshing = opening.reload('session')
		await Promise.resolve()
		if (replacement === 'owner') f.speculativeRender('another-owner')
		else
			f.speculativeRender('session', {
				attachments: vi.fn().mockResolvedValue([file('another-bridge')]),
			} as unknown as DesktopApi)
		read.resolve([file('committed')])
		await refreshing
		expect(f.render().files).toEqual([file('committed')])
		expect(f.attachments).toHaveBeenCalledExactlyOnceWith('session')
		expect(f.report).not.toHaveBeenCalled()
	},
)

it('does not reuse a known same-owner snapshot across committed bridges', async () => {
	const f = fixture()
	f.attachments.mockResolvedValue([file('old-bridge')])
	await f.render().reload('session')
	expect(f.render().loaded).toBe(true)
	const nextAttachments = vi.fn<DesktopApi['attachments']>().mockResolvedValue([file('new-bridge')])
	const nextBridge = { attachments: nextAttachments } as unknown as DesktopApi
	const next = f.render('session', true, nextBridge)
	expect(next.files).toEqual([])
	expect(next.loaded).toBe(false)
	f.startEligibilityEffect()
	await next.reload('session')
	expect(f.render('session', true, nextBridge).files).toEqual([file('new-bridge')])
	expect(nextAttachments).toHaveBeenCalledExactlyOnceWith('session')
})

it('keeps an admitted chooser on its captured bridge without publishing into its replacement', async () => {
	const f = fixture()
	const picked = deferred<AttachmentInput[]>()
	f.pickAttachments.mockReturnValue(picked.promise)
	const picking = f.render().pick()
	const nextPick = vi.fn<DesktopApi['pickAttachments']>()
	const nextBridge = { attachments: vi.fn(), pickAttachments: nextPick } as unknown as DesktopApi
	f.render('session', false, nextBridge)
	picked.resolve([{ name: 'old-bridge', bytes: new Uint8Array([65]) }])
	await picking
	expect(f.pickAttachments).toHaveBeenCalledExactlyOnceWith('session')
	expect(nextPick).not.toHaveBeenCalled()
	const current = f.render('session', false, nextBridge)
	expect(current.files).toEqual([])
	expect(current.loaded).toBe(false)
	expect(current.busy).toBe(false)
	expect(f.report).not.toHaveBeenCalled()
})

it('keeps a next-owner explicit reload through the previous owner layout cleanup', async () => {
	const f = fixture()
	const read = deferred<AttachmentView[]>()
	f.attachments.mockReturnValue(read.promise)
	const previous = f.render('previous', false)
	// Opening starts metadata before React commits the next visible owner.
	const refreshing = previous.reload('next')
	await Promise.resolve()
	const next = f.render('next')
	f.startEligibilityEffect()
	read.resolve([file('next-owner')])
	await refreshing
	expect(next.get('next')).toEqual([file('next-owner')])
	expect(f.render('next').files).toEqual([file('next-owner')])
	expect(f.attachments).toHaveBeenCalledExactlyOnceWith('next')
})

it('retains the chooser owner while another conversation is displayed', async () => {
	const f = fixture()
	const picked = deferred<AttachmentInput[]>()
	f.pickAttachments.mockReturnValue(picked.promise)
	const picking = f.render('previous').pick()
	f.render('current', false)
	picked.resolve([{ name: 'previous-owner', bytes: new Uint8Array([65]) }])
	await picking
	expect(f.pickAttachments).toHaveBeenCalledExactlyOnceWith('previous')
	expect(f.render('current', false).files).toEqual([])
	expect(f.render('previous', false).files).toEqual([file('previous-owner')])
})

it.each(['pick', 'drop'] as const)('resizes a 3.6 MB screenshot on %s', async (route) => {
	const bytes = new Uint8Array(Math.round(3.59 * 1024 * 1024))
	bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
	const screenshot = new File([bytes], 'screenshot.png', { type: 'image/png' })
	const addAttachments = vi.fn<DesktopApi['addAttachments']>().mockResolvedValue([])
	const bitmap = { width: 4000, height: 3000, close: vi.fn() }
	const drawImage = vi.fn()
	const encoded = new Uint8Array([255, 216, 255, 0])
	const canvas = {
		width: 0,
		height: 0,
		getContext: () => ({ drawImage, fillRect: vi.fn() }),
		toBlob: (done: (blob: Blob) => void) => done(new Blob([encoded])),
	}
	vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
	vi.stubGlobal('document', { createElement: () => canvas })
	try {
		const pickAttachments = vi.fn().mockResolvedValue([{ name: screenshot.name, bytes }])
		const draft = fixture().render('session', false, {
			addAttachments,
			pickAttachments,
		} as unknown as DesktopApi)
		if (route === 'pick') await draft.pick()
		else await draft.add([screenshot])
		expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 2000, 1500)
		expect(addAttachments).toHaveBeenCalledExactlyOnceWith('session', [
			{ name: 'screenshot.jpg', bytes: encoded },
		])
		expect(bitmap.close).toHaveBeenCalledOnce()
	} finally {
		vi.unstubAllGlobals()
	}
})

it('names the 20 MB image limit before decoding or uploading an oversized file', async () => {
	const bytes = new Uint8Array(30 * 1024 * 1024)
	bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
	const image = new File([bytes], 'ekran-📷-画面.png', { type: 'image/png' })
	const addAttachments = vi.fn<DesktopApi['addAttachments']>()
	const decode = vi.fn()
	vi.stubGlobal('createImageBitmap', decode)
	try {
		const draft = fixture().render('session', false, { addAttachments } as unknown as DesktopApi)
		await expect(draft.add([image])).rejects.toThrow(
			'“ekran-📷-画面.png” is 30 MB. Images can be up to 20 MB. Choose a smaller file.',
		)
		expect(decode).not.toHaveBeenCalled()
		expect(addAttachments).not.toHaveBeenCalled()
	} finally {
		vi.unstubAllGlobals()
	}
})
