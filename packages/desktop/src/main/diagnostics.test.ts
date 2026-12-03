import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ExpectedHostAnswer } from '../shared/expected-host-answer.js'
import {
	DesktopDiagnostics,
	desktopFailure,
	desktopStderrDetails,
	isBenignResizeObserverNote,
	observeDesktopIpc,
	observeRendererConsole,
} from './diagnostics.js'
import { ExpectedRuntimeCloseError } from './expected-close.js'
import { SupersededConversationSettingsError } from './superseded-settings.js'

const roots: string[] = []
function create(now?: () => number) {
	const root = mkdtempSync(join(tmpdir(), 'namzu-desktop-diagnostics-'))
	roots.push(root)
	return { root, sink: new DesktopDiagnostics(root, now) }
}
function records(sink: DesktopDiagnostics) {
	return readFileSync(sink.path, 'utf8')
		.trim()
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line))
}
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('records a caught IPC rejection with its method and correlation without retaining error content', async () => {
	const { sink } = create()
	const error = new Error(
		'A local Docker engine running Linux containers and image are required. Bearer SECRET_TOKEN; prompt="private user body"; C:\\Users\\Private\\keys.txt',
	)
	await expect(
		observeDesktopIpc(
			sink,
			'startPalComputer',
			async () => {
				throw error
			},
			42,
		),
	).rejects.toBe(error)
	expect(records(sink)).toMatchObject([
		{
			eventName: 'namzu.desktop.ipc_failed',
			body: 'Desktop operation failed',
			attributes: {
				'namzu.desktop.operation': 'startPalComputer',
				'namzu.desktop.request': 42,
				'namzu.desktop.failure.reason': 'docker-engine-or-image-required',
			},
		},
	])
	const text = readFileSync(sink.path, 'utf8')
	for (const privateText of ['SECRET_TOKEN', 'private user body', 'Private', 'keys.txt', 'Bearer'])
		expect(text).not.toContain(privateText)
})

it('records only typed superseded settings reads as informational without hiding lookalike failures', async () => {
	const { sink } = create()
	const superseded = new SupersededConversationSettingsError()
	const observe = (error: Error, request: number) =>
		observeDesktopIpc(
			sink,
			'modelSettings',
			async () => {
				throw error
			},
			request,
		)
	await expect(observe(superseded, 117)).rejects.toBe(superseded)
	const lookalike = Object.assign(new Error(superseded.message), { name: superseded.name })
	await expect(observe(lookalike, 118)).rejects.toBe(lookalike)
	expect(records(sink)).toMatchObject([
		{
			eventName: 'namzu.desktop.ipc_superseded',
			severityText: 'info',
			attributes: {
				'namzu.desktop.request': 117,
				'namzu.desktop.operation': 'modelSettings',
				'namzu.desktop.failure.reason': 'conversation-settings-superseded',
			},
		},
		{
			eventName: 'namzu.desktop.ipc_failed',
			severityText: 'error',
			attributes: {
				'namzu.desktop.request': 118,
				'namzu.desktop.failure.reason': 'settings-unavailable',
			},
		},
	])
	expect(readFileSync(sink.path, 'utf8')).not.toContain(superseded.message)
})

it('records an expected host answer as informational and a lookalike as a failure', async () => {
	const { sink } = create()
	const expected = new ExpectedHostAnswer('Open this conversation first.')
	const lookalike = Object.assign(new Error(expected.message), { name: expected.name })
	await expect(
		observeDesktopIpc(sink, 'refreshTasks', async () => Promise.reject(expected), 7),
	).rejects.toBe(expected)
	await expect(
		observeDesktopIpc(sink, 'refreshTasks', async () => Promise.reject(lookalike), 8),
	).rejects.toBe(lookalike)
	expect(records(sink)).toMatchObject([
		{ eventName: 'namzu.desktop.ipc_expected', severityText: 'info' },
		{ eventName: 'namzu.desktop.ipc_failed', severityText: 'error' },
	])
})

it('recognizes actionable catalogue, machine and OS failures without persisting arbitrary attributes', () => {
	const { sink } = create()
	sink.record('cli_stderr', {
		error: Object.assign(new Error('spawn /private/path ENOENT apiKey=PRIVATE'), {
			code: 'ENOENT',
		}),
		operation: 'namzu/providers/models',
		connection: '12345678-1234-1234-1234-123456789abc',
		request: 3,
	})
	sink.record('cli_notice', {
		error: 'The provider catalogue could not be loaded. rawResult=PRIVATE',
	})
	sink.record('ipc_failed', {
		error: 'The selected Podman machine is stopped or unavailable; start it explicitly',
	})
	expect(records(sink).map((record) => record.attributes['namzu.desktop.failure.reason'])).toEqual([
		'os-error',
		'model-catalogue-unavailable',
		'podman-machine-stopped',
	])
	expect(records(sink)[0].attributes).toMatchObject({
		'namzu.desktop.failure.code': 'ENOENT',
		'namzu.desktop.connection': '12345678-1234-1234-1234-123456789abc',
		'namzu.desktop.request': 3,
	})
	expect(readFileSync(sink.path, 'utf8')).not.toContain('PRIVATE')
	expect(desktopFailure({ message: 'SECRET', code: 'SECRET_CODE', stack: 'SECRET_STACK' })).toEqual(
		{ reason: 'unclassified', type: 'Unknown' },
	)
})

it('keeps genuine structured and pretty INFO stderr informational without failure attributes', () => {
	const { sink } = create()
	const structured = JSON.stringify({
		timestamp: 1,
		observedTimestamp: 1,
		severityText: 'info',
		severityNumber: 9,
		body: 'JSON catalogue ready; ACP protocol server started',
		scope: { name: 'cli' },
		resource: { 'service.name': 'namzu' },
		attributes: { private: 'PRIVATE_STDERR_ATTRIBUTE' },
	})
	sink.record('cli_stderr', desktopStderrDetails(structured))
	sink.record(
		'cli_stderr',
		desktopStderrDetails('[2026-10-02T09:00:00.000Z] [INFO] [cli] ACP protocol server started'),
	)
	for (const record of records(sink)) {
		expect(record.severityText).toBe('info')
		expect(record.severityNumber).toBe(9)
		expect(record.attributes).not.toHaveProperty('namzu.desktop.failure.reason')
	}
	expect(readFileSync(sink.path, 'utf8')).not.toContain('PRIVATE_STDERR_ATTRIBUTE')
	expect(desktopFailure('JSON catalogue ready')).toMatchObject({ reason: 'unclassified' })
	expect(desktopFailure('ACP protocol server started')).toMatchObject({ reason: 'unclassified' })
	expect(desktopFailure('Invalid Namzu protocol response.')).toMatchObject({
		reason: 'protocol-invalid',
	})
	expect(desktopFailure('Unexpected token in response; not valid JSON')).toMatchObject({
		reason: 'protocol-invalid',
	})
})

it('names the undo, settings and provider reads that used to be unclassified', () => {
	expect(desktopFailure(new Error('Namzu returned an invalid undo status.'))).toMatchObject({
		reason: 'undo-status-invalid',
	})
	expect(desktopFailure(new Error('request failed'), 'namzu/turns/undo-status')).toMatchObject({
		reason: 'undo-status-unavailable',
	})
	expect(desktopFailure(new Error('request failed'), 'draftSettings')).toMatchObject({
		reason: 'settings-unavailable',
	})
	expect(desktopFailure(new Error('request failed'), 'namzu/providers/settings')).toMatchObject({
		reason: 'provider-setup-unavailable',
	})
	expect(
		desktopFailure(new Error('The provider is not configured.'), 'modelSettings'),
	).toMatchObject({
		reason: 'provider-not-configured',
	})
	expect(desktopFailure(new Error('request failed'), 'send')).toMatchObject({
		reason: 'unclassified',
	})
})

it('preserves real structured stderr severity and treats unrecognized output as a warning', () => {
	const { sink } = create()
	for (const [severity, severityNumber] of [
		['debug', 5],
		['warn', 13],
		['error', 17],
	] as const)
		sink.record(
			'cli_stderr',
			desktopStderrDetails(
				JSON.stringify({
					timestamp: 1,
					observedTimestamp: 1,
					severityText: severity,
					severityNumber,
					body: 'Invalid Namzu protocol response.',
					scope: {},
					resource: {},
					attributes: { content: 'PRIVATE_STDERR_ATTRIBUTE' },
				}),
			),
		)
	sink.record(
		'cli_stderr',
		desktopStderrDetails('Unstructured Node warning mentioning JSON; PRIVATE_WARNING'),
	)
	expect(records(sink).map((record) => record.severityText)).toEqual([
		'debug',
		'warn',
		'error',
		'warn',
	])
	expect(records(sink)[2].attributes['namzu.desktop.failure.reason']).toBe('protocol-invalid')
	expect(records(sink)[3].attributes['namzu.desktop.failure.reason']).not.toBe('protocol-invalid')
	expect(readFileSync(sink.path, 'utf8')).not.toContain('PRIVATE_')
})

it('captures a caught renderer console error without persisting its content or ordinary console output', () => {
	const { sink } = create()
	observeRendererConsole(sink, { level: 'info', message: 'PRIVATE_RENDERER_INFO', lineNumber: 1 })
	observeRendererConsole(sink, {
		level: 'error',
		message: 'The provider catalogue could not be loaded: PRIVATE_RENDERER_CONTENT',
		lineNumber: 17,
	})
	expect(records(sink)).toMatchObject([
		{
			eventName: 'namzu.desktop.renderer_failed',
			attributes: {
				'namzu.desktop.failure.reason': 'model-catalogue-unavailable',
				'namzu.desktop.line': 17,
			},
		},
	])
	expect(readFileSync(sink.path, 'utf8')).not.toContain('PRIVATE_')
})

it('does not record the browser\u2019s harmless resize-observer note as a renderer failure', () => {
	const { sink } = create()
	observeRendererConsole(sink, {
		level: 'error',
		message: 'ResizeObserver loop completed with undelivered notifications.',
		lineNumber: 0,
	})
	expect(records(sink)).toEqual([])
	expect(isBenignResizeObserverNote('ResizeObserver loop limit exceeded')).toBe(true)
	expect(isBenignResizeObserverNote('TypeError: x is not a function')).toBe(false)
	expect(isBenignResizeObserverNote(undefined)).toBe(false)
})

it('rotates to one bounded previous file and limits a deterministic renderer flood', () => {
	let now = 0
	const { sink } = create(() => now)
	for (let index = 0; index < 3000; index++) {
		now += 10
		sink.record('cli_request_failed', {
			operation: 'namzu/pals/computer/start',
			request: index,
			error: 'A local Docker engine and image are required.',
		})
	}
	expect(statSync(sink.path).size).toBeLessThanOrEqual(512 * 1024)
	expect(statSync(sink.previousPath).size).toBeLessThanOrEqual(512 * 1024)
	const before = records(sink).length
	now = 100_000
	for (let index = 0; index < 1000; index++) sink.record('renderer_failed')
	expect(records(sink).length - before).toBe(201)
	expect(records(sink).at(-1).eventName).toBe('namzu.desktop.rate_limited')
	sink.record('ipc_failed', {
		operation: 'startPalComputer',
		error: 'The selected Podman machine is stopped or unavailable',
	})
	expect(records(sink).at(-1).attributes['namzu.desktop.failure.reason']).toBe(
		'podman-machine-stopped',
	)
	now += 1000
	sink.record('renderer_failed')
	expect(records(sink).at(-1).eventName).toBe('namzu.desktop.renderer_failed')
	// Several thousand synchronous appends and stats on a real log file, enough to cross the 512 KiB
	// rotation bound; the file system, not the CPU, sets the pace on a loaded runner.
}, 30_000)

it('reports unavailable storage without throwing or changing the original operation failure', async () => {
	const { root } = create()
	const invalid = join(root, 'not-a-directory')
	writeFileSync(invalid, 'owned fixture')
	const sink = new DesktopDiagnostics(invalid)
	expect(sink.view()).toMatchObject({
		available: false,
		notice: expect.stringContaining('unavailable'),
	})
	expect(() => sink.record('startup_failed', { error: 'private' })).not.toThrow()
	const original = new Error('original')
	await expect(
		observeDesktopIpc(
			{
				record: () => {
					throw new Error('bad sink')
				},
			},
			'pals',
			() => {
				throw original
			},
			1,
		),
	).rejects.toBe(original)
})

it('refuses a redirected diagnostic file without touching its target', () => {
	const { root, sink } = create()
	const target = join(root, 'other-file')
	writeFileSync(target, 'untouched')
	rmSync(sink.path)
	symlinkSync(target, sink.path)
	sink.record('ipc_failed', { error: 'private' })
	expect(sink.view().available).toBe(false)
	expect(readFileSync(target, 'utf8')).toBe('untouched')
})

it('refuses a logs directory replaced after startup without appending to its redirected target', () => {
	const { root, sink } = create()
	const target = join(root, 'other-directory')
	mkdirSync(target)
	const redirected = join(target, 'desktop.ndjson')
	writeFileSync(redirected, 'untouched')
	renameSync(sink.directory, `${sink.directory}-old`)
	symlinkSync(target, sink.directory, 'junction')
	sink.record('ipc_failed', { error: 'private' })
	expect(sink.view().available).toBe(false)
	expect(readFileSync(redirected, 'utf8')).toBe('untouched')
})

it('does not classify a deliberate typed transport cancellation as IPC failure', async () => {
	const sink = { record: vi.fn() }
	const expected = new ExpectedRuntimeCloseError()
	await expect(
		observeDesktopIpc(
			sink,
			'palComputer',
			async () => {
				throw expected
			},
			61,
		),
	).rejects.toBe(expected)
	expect(sink.record).not.toHaveBeenCalled()
	// Neither a copied name nor a matching message from a wire error grants this exemption.
	const unexpected = Object.assign(new Error(expected.message), { name: expected.name })
	await expect(
		observeDesktopIpc(
			sink,
			'palComputer',
			async () => {
				throw unexpected
			},
			62,
		),
	).rejects.toBe(unexpected)
	expect(sink.record).toHaveBeenCalledWith('ipc_failed', {
		operation: 'palComputer',
		request: 62,
		error: unexpected,
	})
})

it('records engine start timings as numbers only, with the engine and step, and nothing else from the report', () => {
	const { sink } = create()
	sink.record('engine_timing', {
		engineId: 'codex-cli',
		step: 'models',
		timings: { spawnMs: 41, initializeMs: 93, modelListMs: 12, totalMs: 160, reused: false },
	})
	sink.record('engine_timing', {
		engineId: 'claude-code',
		step: 'open',
		timings: {
			totalMs: 1.5,
			spawnMs: -3,
			reused: true,
			path: 'C:\\Users\\Private\\codex.exe',
		} as never,
	})
	const [first, second] = records(sink)
	expect(first).toMatchObject({
		eventName: 'namzu.desktop.engine_timing',
		severityText: 'info',
		attributes: {
			'namzu.desktop.engine.id': 'codex-cli',
			'namzu.desktop.engine.step': 'models',
			'namzu.desktop.engine.spawnMs': 41,
			'namzu.desktop.engine.initializeMs': 93,
			'namzu.desktop.engine.modelListMs': 12,
			'namzu.desktop.engine.totalMs': 160,
		},
	})
	expect(first.attributes).not.toHaveProperty('namzu.desktop.engine.reused')
	expect(second.attributes).toEqual({
		'namzu.desktop.engine.id': 'claude-code',
		'namzu.desktop.engine.step': 'open',
		'namzu.desktop.engine.reused': 1,
	})
	expect(JSON.stringify(second)).not.toContain('Private')
})

it('names the wslc engine and classifies its setup failures without keeping their text', () => {
	const { sink } = create()
	sink.record('started', { engine: 'wslc', platform: 'win32' })
	expect(records(sink).at(-1).attributes['namzu.desktop.engine']).toBe('wslc')
	const reasons = [
		['Linux container support is not installed on this PC.', 'wslc-engine-missing-or-old'],
		[
			'This PC has virtualization switched off. Turn it on in the PC startup settings, then try again.',
			'wslc-virtualization-off',
		],
		['Your organisation does not allow Linux containers on this PC.', 'wslc-blocked-by-policy'],
		[
			"Namzu needs an update to work with this version of Windows' Linux support.",
			'wslc-sdk-mismatch',
		],
		[
			'The Pal computer is not set up on this PC yet. Namzu sets it up; finish the setup from the Pal computer and try again.',
			'wslc-computer-not-set-up',
		],
	] as const
	for (const [error, reason] of reasons) expect(desktopFailure(error)).toMatchObject({ reason })
})

it('classifies a typed setup error by its code, whatever its wording', () => {
	for (const [code, reason] of [
		['engine-too-old', 'wslc-engine-missing-or-old'],
		['virtualization-off', 'wslc-virtualization-off'],
		['blocked-by-policy', 'wslc-blocked-by-policy'],
		['sdk-mismatch', 'wslc-sdk-mismatch'],
		['image-missing', 'wslc-computer-not-set-up'],
	] as const)
		expect(desktopFailure(Object.assign(new Error('reworded message'), { code }))).toMatchObject({
			reason,
		})
})

it('classifies the sentences the project open path throws', () => {
	expect(desktopFailure('That folder no longer exists. Choose another folder.')).toMatchObject({
		reason: 'project-folder-missing',
	})
	expect(
		desktopFailure(
			'Namzu can’t open that folder. Check that you have access to it, or choose another folder.',
		),
	).toMatchObject({ reason: 'project-folder-unreadable' })
	expect(desktopFailure('That is a file, not a folder. Choose a folder.')).toMatchObject({
		reason: 'project-folder-not-a-directory',
	})
})

it('never reads a storage or permission fault of the engine as a sign-in failure', () => {
	for (const message of [
		'C:\\Users\\a\\.namzu\\pals grants access to an account other than yours (the local Administrator account (LA)) \u2014 refusing to keep a credential there.',
		'icacls.exe could not secure C:\\x. namzu will not keep a credential in a file it cannot prove is private.',
		'credential directory must be a real directory: C:\\x',
		'C:\\x still inherits permissions from its parent folder, so accounts other than yours may read it.',
	])
		expect(desktopFailure(message, 'pals').reason).toBe('storage-permission-denied')
	expect(desktopFailure('401 Unauthorized', 'pals').reason).toBe('authentication-failed')
})

it('records the open and quit timeline as events with the milliseconds since the process started', () => {
	const { sink } = create()
	for (const event of [
		'window_shown',
		'engine_ready',
		'conversations_listed',
		'quit_requested',
	] as const)
		sink.record(event, { elapsedMs: 1234 })
	const lines = records(sink)
	expect(lines.map((line) => line.eventName)).toEqual([
		'namzu.desktop.window_shown',
		'namzu.desktop.engine_ready',
		'namzu.desktop.conversations_listed',
		'namzu.desktop.quit_requested',
	])
	for (const line of lines) {
		expect(line.severityText).toBe('info')
		expect(line.attributes).toEqual({ 'namzu.desktop.elapsedMs': 1234 })
	}
})
