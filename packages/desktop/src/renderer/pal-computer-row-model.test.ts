import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type {
	PalComputerBlock,
	PalComputerSetupPlanView,
	PalComputerSetupState,
} from '../shared/pal-computer-setup.js'
import {
	type PalComputerRowView,
	consentSentence,
	humanSize,
	humanTime,
	palComputerRowView,
	progressLabel,
	restartRequiredToast,
	setupOutcomeToast,
	setupRowVisible,
	setupStartCard,
	windowsHelp,
} from './pal-computer-row-model.js'

const MB = 1024 * 1024
const full: PalComputerSetupPlanView = {
	id: 'p',
	steps: ['download', 'install', 'load-image'],
	downloadBytes: 351 * MB,
	seconds: 200,
	elevationPrompts: 1,
	mayRestart: true,
}
const image: PalComputerSetupPlanView = {
	id: 'i',
	steps: ['load-image'],
	downloadBytes: 0,
	seconds: 20,
	elevationPrompts: 0,
	mayRestart: false,
}
const download: PalComputerSetupPlanView = {
	id: 'd',
	steps: ['download-image', 'load-image'],
	downloadBytes: 323 * MB,
	seconds: 60,
	elevationPrompts: 0,
	mayRestart: false,
}
const state = (extra: Partial<PalComputerSetupState>): PalComputerSetupState => ({
	available: true,
	phase: 'needs-setup',
	plan: full,
	...extra,
})
const row = (setup: PalComputerSetupState | undefined, consenting = false) =>
	palComputerRowView({ palName: 'Kiro', setup, consenting })

/** Everything a person could read in a row. */
function texts(view: PalComputerRowView | undefined): string[] {
	if (!view) return []
	return [
		view.status,
		view.action?.label,
		view.consent?.sentence,
		view.note,
		view.help?.paragraphs.join(' '),
	].filter((text): text is string => typeof text === 'string')
}
// Engine names, codes and developer words that must never reach the screen (Details folds excepted).
const JARGON =
	/wslc|\bwsl\b|hcs|\bvmp\b|\bsku\b|hresult|0x[0-9a-f]{4,}|\bcode\b|\berror \d|enable-windows|download-wsl|load-image|undefined|\[object/i

describe('humanised numbers', () => {
	it('rounds sizes and times for reading', () => {
		expect(humanSize(0)).toBe('less than 1 MB')
		expect(humanSize(120 * MB)).toBe('120 MB')
		expect(humanSize(351 * MB)).toBe('351 MB')
		expect(humanSize(1.26 * 1024 * MB)).toBe('1.3 GB')
		expect(humanTime(20)).toBe('about 1 minute')
		expect(humanTime(200)).toBe('about 3 minutes')
	})
})

describe('palComputerRowView', () => {
	it('leaves the row alone when setup does not apply or nothing is needed', () => {
		expect(row(undefined)).toBeUndefined()
		expect(row({ available: false, phase: 'unknown' })).toBeUndefined()
		expect(row(state({ phase: 'ready', plan: undefined }))).toBeUndefined()
		expect(row(state({ phase: 'checking', plan: undefined }))).toBeUndefined()
		expect(row(state({ phase: 'unknown', plan: undefined }))).toBeUndefined()
	})

	it('offers Start on an image-only plan: pressing it is the consent', () => {
		const view = row(state({ phase: 'image-only', plan: image }))
		expect(view).toMatchObject({
			status: 'Offline',
			action: { kind: 'start', label: 'Start Kiro' },
			busy: false,
		})
		expect(view?.consent).toBeUndefined()
	})

	it('reads Preparing while the image is added', () => {
		const view = row(state({ phase: 'image-only', plan: image, running: { step: 'checking' } }))
		expect(view).toMatchObject({ status: 'Preparing Kiro’s computer…', busy: true })
		expect(view?.action).toBeUndefined()
		expect(
			row(state({ phase: 'image-only', plan: image, running: { step: 'load-image' } }))?.status,
		).toBe('Preparing Kiro’s computer…')
	})

	it('says plainly that a start did not work and offers a quiet Try again', () => {
		const view = palComputerRowView({
			palName: 'Kiro',
			setup: { available: true, phase: 'ready' },
			consenting: false,
			startFailure: { details: 'exit 125' },
		})
		expect(view).toMatchObject({
			status: 'Offline',
			action: { kind: 'retry-start', label: 'Try again' },
			note: 'Kiro’s computer could not start. Try again.',
			details: 'exit 125',
		})
		expect(texts(view).join(' ')).not.toMatch(JARGON)
		expect(
			palComputerRowView({
				palName: 'Kiro',
				setup: { available: true, phase: 'ready' },
				consenting: false,
			}),
		).toBeUndefined()
	})

	it('says Needs setup, and offers Set up and start on hover', () => {
		expect(row(state({}))).toMatchObject({
			status: 'Needs setup',
			action: { kind: 'ask', label: 'Set up and start Kiro' },
			busy: false,
		})
	})

	it('shows one sentence with what, how much, how long and what Windows asks', () => {
		const view = row(state({}), true)
		expect(view?.consent?.sentence).toBe(
			'Namzu will add Linux support to Windows and prepare Kiro’s computer (351 MB to download, about 3 minutes); Windows will ask your permission once, and your PC may need to restart (Namzu then continues by itself).',
		)
		expect(view?.action).toBeUndefined()
	})

	it('words a plan with no download and no permission', () => {
		expect(consentSentence({ ...image, steps: ['turn-on-features', 'load-image'] }, 'Kiro')).toBe(
			'Namzu will turn on the Windows features it needs and prepare Kiro’s computer (about 1 minute); Windows will not ask for permission.',
		)
	})

	it('replaces the status with one progress label at a time', () => {
		const labels = [
			[{ step: 'checking' as const }, 'Checking this PC…'],
			[{ step: 'checking' as const, continuing: true }, 'Continuing setup…'],
			[
				{ step: 'download' as const, done: 120 * MB, total: 351 * MB },
				'Downloading Linux support · 120 MB of 351 MB',
			],
			[{ step: 'download' as const }, 'Downloading Linux support…'],
			[{ step: 'turn-on-features' as const }, 'Turning on Windows features…'],
			[{ step: 'install' as const }, 'Installing Linux support…'],
			[{ step: 'restart' as const }, 'Waiting for a restart…'],
			[{ step: 'load-image' as const }, 'Preparing Kiro’s computer…'],
		] as const
		for (const [running, label] of labels) {
			expect(progressLabel(running, 'Kiro', full)).toBe(label)
			expect(row(state({ running }))).toMatchObject({ status: label, busy: true })
		}
	})

	it('asks for a restart, with the note and the quiet action', () => {
		for (const setup of [
			state({ phase: 'restart-pending', plan: { ...full, steps: ['restart', 'load-image'] } }),
			state({ phase: 'needs-setup', outcome: { kind: 'restart-required' } }),
		])
			expect(row(setup)).toMatchObject({
				status: 'Restart to finish setup',
				note: 'Namzu continues by itself after you sign in again.',
				action: { kind: 'restart', label: 'Restart now' },
			})
	})

	it('explains each block in a plain sentence, with no Start', () => {
		const blocks: PalComputerBlock[] = [
			'virtualization-off',
			'organisation-policy',
			'windows-version',
			'processor',
			'update-needed',
			'image-missing',
		]
		const notes = blocks.map((reason) => {
			const view = row(
				state({ phase: 'blocked', plan: undefined, blocked: { reason, details: 'Plain detail.' } }),
			)
			expect(view?.action).toBeUndefined()
			expect(view?.details).toBe('Plain detail.')
			return view?.note
		})
		expect(notes[0]).toContain('virtual machines')
		expect(notes[1]).toContain('organisation')
		expect(notes[2]).toContain('version of Windows')
		expect(notes[4]).toBe('Namzu needs an update to work with this version of Windows.')
		expect(new Set(notes).size).toBe(blocks.length)
	})

	it('says what happened when permission was declined, an administrator is needed, or setup failed', () => {
		expect(row(state({ outcome: { kind: 'cancelled' } }))).toMatchObject({
			status: 'Needs your permission',
			note: 'Setup needs your permission.',
			action: { kind: 'ask', label: 'Try again' },
		})
		expect(row(state({ outcome: { kind: 'needs-administrator' } }))).toMatchObject({
			note: 'Setup needs an administrator. Ask one to approve, or try again.',
			action: { label: 'Try again' },
		})
		expect(
			row(
				state({
					outcome: {
						kind: 'failed',
						sentence: 'Windows could not install Linux support.',
						details: 'Windows ended the step.',
					},
				}),
			),
		).toMatchObject({
			status: 'Setup did not finish',
			note: 'Windows could not install Linux support.',
			details: 'Windows ended the step.',
			action: { label: 'Try again' },
		})
	})

	it('keeps Start after a failed image load, with the sentence and the fold', () => {
		const view = row(
			state({
				phase: 'image-only',
				plan: image,
				outcome: {
					kind: 'failed',
					sentence: 'The Pal computer could not be added.',
					details: 'Not enough room.',
				},
			}),
		)
		expect(view).toMatchObject({
			action: { kind: 'start', label: 'Start Kiro' },
			note: 'The Pal computer could not be added.',
			details: 'Not enough room.',
		})
	})

	it('offers no action for a paused Pal', () => {
		expect(
			palComputerRowView({ palName: 'Kiro', setup: state({}), consenting: false, paused: true })
				?.action,
		).toBeUndefined()
	})

	it('puts the firmware and policy text in the collapsed help', () => {
		expect(windowsHelp('Kiro', 'virtualization-off').paragraphs.join(' ')).toMatch(/VT-x/)
		expect(windowsHelp('Kiro', 'organisation-policy').paragraphs.join(' ')).toMatch(/IT team/)
		expect(windowsHelp('Kiro', undefined).paragraphs.join(' ')).toMatch(/permission once/)
		expect(windowsHelp('Kiro', undefined).paragraphs.join(' ')).toMatch(/restart/)
	})

	it('never shows codes, engine names or developer words', () => {
		const views: (PalComputerRowView | undefined)[] = [
			row(state({})),
			row(state({}), true),
			row(state({ phase: 'image-only', plan: image })),
			row(state({ outcome: { kind: 'cancelled' } })),
			row(state({ outcome: { kind: 'needs-administrator' } })),
			row(state({ outcome: { kind: 'restart-required' } })),
			row(state({ running: { step: 'download', done: 5 * MB, total: 10 * MB } })),
			...(
				[
					'virtualization-off',
					'organisation-policy',
					'windows-version',
					'processor',
					'update-needed',
					'image-missing',
				] as const
			).map((reason) => row(state({ phase: 'blocked', plan: undefined, blocked: { reason } }))),
		]
		for (const view of views) for (const text of texts(view)) expect(text).not.toMatch(JARGON)
	})
})

describe('setup outcome toast', () => {
	const failedOutcome = { kind: 'failed' as const, sentence: 'Setup did not finish.' }
	const admin = { kind: 'needs-administrator' as const }
	const restart = { kind: 'restart-required' as const }
	const adminSentence = 'Setup needs an administrator. Ask one to approve, or try again.'

	it('speaks when the row is off screen', () => {
		expect(setupOutcomeToast(failedOutcome, undefined, 'Kiro')).toEqual({
			message: 'Setup did not finish.',
			tone: 'error',
		})
		expect(setupOutcomeToast(admin, undefined, 'Kiro')).toEqual({
			message: adminSentence,
			tone: 'warning',
		})
		expect(setupOutcomeToast(restart, undefined, 'Kiro')).toEqual({
			message: 'Restart your PC to finish setting up Kiro’s computer.',
			tone: 'warning',
		})
	})

	it('stays quiet when the row on screen already says it', () => {
		expect(
			setupOutcomeToast(failedOutcome, { note: 'Setup did not finish.', action: 'ask' }, 'Kiro'),
		).toBeUndefined()
		expect(setupOutcomeToast(admin, { note: adminSentence, action: 'ask' }, 'Kiro')).toBeUndefined()
		expect(setupOutcomeToast(restart, { action: 'restart' }, 'Kiro')).toBeUndefined()
	})

	it('speaks when the row on screen shows something else', () => {
		// For example the check after the run could not be made, and the row fell back to its
		// ordinary state without the sentence.
		expect(setupOutcomeToast(failedOutcome, {}, 'Kiro')?.message).toBe('Setup did not finish.')
		expect(setupOutcomeToast(admin, { note: 'Something else.' }, 'Kiro')?.message).toBe(
			adminSentence,
		)
		expect(setupOutcomeToast(restart, { action: 'ask' }, undefined)?.message).toBe(
			'Restart your PC to finish setting up the Pal computer.',
		)
	})

	it('agrees with the row the model builds for each outcome', () => {
		for (const outcome of [failedOutcome, admin, restart]) {
			const view = row(state({ outcome }))
			expect(view).toBeDefined()
			expect(
				setupOutcomeToast(outcome, { note: view?.note, action: view?.action?.kind }, 'Kiro'),
			).toBeUndefined()
		}
	})

	it('has nothing to say without an outcome or after a cancel', () => {
		expect(setupOutcomeToast(undefined, undefined, 'Kiro')).toBeUndefined()
		expect(setupOutcomeToast({ kind: 'cancelled' }, undefined, 'Kiro')).toBeUndefined()
	})
})

describe('restart-required toast', () => {
	it('is one plain sentence naming the Pal', () => {
		expect(restartRequiredToast('Kiro')).toBe(
			'Restart your PC to finish setting up Kiro’s computer.',
		)
		expect(restartRequiredToast(undefined)).toBe(
			'Restart your PC to finish setting up the Pal computer.',
		)
	})

	it('carries no button of its own: the row keeps Restart now', () => {
		const source = readFileSync(new URL('./app.tsx', import.meta.url), 'utf8')
		expect(source).not.toMatch(/action:\s*\{\s*label:\s*'Restart now'/)
	})
})

describe('setupStartCard in needs-setup', () => {
	it('points at the row instead of offering its own Start', () => {
		const setup = {
			available: true,
			phase: 'needs-setup',
			plan: full,
		} as unknown as PalComputerSetupState
		const card = setupStartCard('Kiro', setup, { kind: 'ask', text: 'Start Kiro to read.' })
		expect(card.kind).toBe('pointer')
		expect(card.kind === 'pointer' && card.text).toContain('Set up and start Kiro')
	})
})

describe('setupRowVisible', () => {
	const base = {
		focused: true,
		palWorkspace: true,
		hasPal: true,
		computerPage: false,
		palProfileOpen: true,
		computerProfileOpen: false,
		computerChat: 'hidden' as const,
		floatingChatMinimized: false,
	}
	const computer = { ...base, computerPage: true, palProfileOpen: false, computerProfileOpen: true }

	it('follows the profile card on the Chat tab', () => {
		expect(setupRowVisible(base)).toBe(true)
		expect(setupRowVisible({ ...base, palProfileOpen: false })).toBe(false)
	})

	it('is hidden when the window is unfocused, there is no Pal, or another page shows', () => {
		expect(setupRowVisible({ ...base, focused: false })).toBe(false)
		expect(setupRowVisible({ ...base, hasPal: false })).toBe(false)
		expect(setupRowVisible({ ...base, palWorkspace: false })).toBe(false)
		expect(setupRowVisible({ ...computer, palWorkspace: false })).toBe(false)
	})

	it('on the Computer tab needs the profile card open', () => {
		expect(setupRowVisible(computer)).toBe(true)
		expect(setupRowVisible({ ...computer, computerProfileOpen: false })).toBe(false)
	})

	it('on the Computer tab shows with a hidden, split or open floating chat', () => {
		expect(setupRowVisible({ ...computer, computerChat: 'hidden' })).toBe(true)
		expect(setupRowVisible({ ...computer, computerChat: 'split' })).toBe(true)
		expect(setupRowVisible({ ...computer, computerChat: 'floating' })).toBe(true)
	})

	it('on the Computer tab does not show under a minimized floating chat', () => {
		expect(
			setupRowVisible({ ...computer, computerChat: 'floating', floatingChatMinimized: true }),
		).toBe(false)
	})
})

describe('the Pal computer downloaded on first use', () => {
	it('shows the size before anything starts, and no Windows permission', () => {
		const sentence = consentSentence(download, 'Kiro')
		expect(sentence).toContain('download and prepare Kiro’s computer')
		expect(sentence).toContain(humanSize(323 * MB))
		expect(sentence).toContain('Windows will not ask for permission')
		const view = row(state({ plan: download }), true)
		expect(view?.consent?.sentence).toBe(sentence)
	})

	it('shows progress with the bytes done, then without them while the size is unknown', () => {
		expect(
			progressLabel({ step: 'download-image', done: 100 * MB, total: 323 * MB }, 'Kiro', download),
		).toBe(`Downloading Kiro’s computer · ${humanSize(100 * MB)} of ${humanSize(323 * MB)}`)
		expect(progressLabel({ step: 'download-image' }, 'Kiro', download)).toBe(
			'Downloading Kiro’s computer…',
		)
	})
})
