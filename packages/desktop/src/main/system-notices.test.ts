import { describe, expect, it } from 'vitest'
import { FINISHED_NOTICE_AFTER_MS } from '../shared/settings-protocol.js'
import {
	FOLD_MS,
	NOTICE_SENTENCES,
	type NoticePayload,
	type NoticeSettings,
	PREVIEW_CHARS,
	SystemNotices,
	replyPreview,
} from './system-notices.js'

function setup(initial: Partial<NoticeSettings> = {}, finishedAfterMs?: number, foldMs?: number) {
	let clock = 1_000_000
	let focused = false
	let supported = true
	const settings: NoticeSettings = {
		permission: 'banner',
		question: 'banner',
		failed: 'banner',
		finished: 'banner',
		sound: false,
		...initial,
	}
	const shown: { payload: NoticePayload; click: () => void; closed: boolean }[] = []
	const opened: string[] = []
	const timers: { at: number; run: () => void; live: boolean }[] = []
	const names: Record<string, string> = { a: 'Alpha', b: 'Beta', c: 'Gamma' }
	const notices = new SystemNotices({
		supported: () => supported,
		windowFocused: () => focused,
		show: (payload, click) => {
			const record = { payload, click, closed: false }
			shown.push(record)
			return {
				close: () => {
					record.closed = true
				},
			}
		},
		now: () => clock,
		...(finishedAfterMs === undefined ? {} : { finishedAfterMs: () => finishedAfterMs }),
		...(foldMs === undefined ? {} : { foldMs: () => foldMs }),
		schedule: (ms, run) => {
			const timer = { at: clock + ms, run, live: true }
			timers.push(timer)
			return () => {
				timer.live = false
			}
		},
		settings: () => ({ ...settings }),
		projectName: (id) => names[id],
		open: (id) => opened.push(id),
	})
	const advance = (ms: number) => {
		clock += ms
		for (const timer of timers) {
			if (timer.live && timer.at <= clock) {
				timer.live = false
				timer.run()
			}
		}
	}
	return {
		notices,
		shown,
		opened,
		settings,
		advance,
		focus: (value: boolean) => {
			focused = value
			if (value) notices.focused()
		},
		support: (value: boolean) => {
			supported = value
		},
	}
}

const LONG = FINISHED_NOTICE_AFTER_MS + 1

describe('system notices', () => {
	it('says the project name and the fixed sentence when a conversation needs an answer', () => {
		const t = setup()
		t.notices.needsYou(['a'])
		expect(t.shown).toHaveLength(0)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload)).toEqual([
			{ title: 'Alpha', body: 'A conversation needs your answer', silent: true },
		])
	})

	it('raises nothing for a message that waits while a reply runs, or for the next reply starting from it', () => {
		const t = setup()
		// Waiting messages have no notice of their own: the only calls are about permissions, questions and turns.
		const methods = Object.getOwnPropertyNames(SystemNotices.prototype).filter(
			(name) => name !== 'constructor',
		)
		expect(methods.filter((name) => /queue|waiting|pending|message/i.test(name))).toEqual([])
		t.notices.turnStarted('a')
		t.advance(1000)
		// The first reply ends quickly and the queued message starts the next one at once.
		t.notices.turnEnded('a', 'finished', false)
		t.notices.turnStarted('a')
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
	})

	it('notifies a turn that ran past the threshold and stays quiet for one you watched end', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.advance(LONG)
		t.notices.turnEnded('a', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload)).toEqual([
			{ title: 'Alpha', body: 'Finished', silent: true },
		])
		t.notices.turnStarted('b')
		t.advance(FINISHED_NOTICE_AFTER_MS - 1)
		t.notices.turnEnded('b', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
	})

	it('notifies a turn that ran exactly the threshold, and not one a millisecond short of it', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.advance(FINISHED_NOTICE_AFTER_MS)
		t.notices.turnEnded('a', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
	})

	it('folds for the time the host names, not the default', () => {
		const t = setup({}, undefined, 50)
		t.notices.needsYou(['a'])
		t.advance(49)
		expect(t.shown).toHaveLength(0)
		t.advance(1)
		expect(t.shown).toHaveLength(1)
	})

	it('drops a second event of the same kind for a conversation until a window is focused', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.advance(FOLD_MS)
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
		t.focus(true)
		t.focus(false)
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(2)
	})

	it('reads the threshold from the host when it names one', () => {
		const t = setup({}, 5000)
		t.notices.turnStarted('a')
		t.advance(5000)
		t.notices.turnEnded('a', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
	})

	it('notifies a failed turn at any length', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body)).toEqual(['Stopped with an error'])
	})

	it('ignores a stop the person asked for and a turn it never saw start', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.advance(LONG)
		t.notices.turnEnded('a', 'other', false)
		t.notices.turnEnded('b', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
	})

	it('folds events that arrive together into one notification per kind', () => {
		const t = setup()
		for (const id of ['a', 'b', 'c']) t.notices.turnStarted(id)
		t.advance(LONG)
		t.notices.turnEnded('a', 'finished', false)
		t.advance(1000)
		t.notices.turnEnded('b', 'finished', false)
		t.notices.turnEnded('c', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload)).toEqual([
			{ title: 'Namzu', body: '3 conversations finished', silent: true },
		])
		t.shown[0]?.click()
		expect(t.opened).toEqual(['a'])
	})

	it('folds each kind on its own', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.notices.needsYou(['b'])
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body).sort()).toEqual(
			[NOTICE_SENTENCES.failed, NOTICE_SENTENCES['needs-you']].sort(),
		)
	})

	it('shows a conversation at most once per kind until the person comes back', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.advance(FOLD_MS)
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
		t.focus(true)
		expect(t.shown[0]?.closed).toBe(true)
		t.focus(false)
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(2)
	})

	it('shows nothing while a window is focused, and drops events when the person returns first', () => {
		const t = setup()
		t.focus(true)
		t.notices.needsYou(['a'])
		t.notices.turnStarted('b')
		t.notices.turnEnded('b', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
		t.focus(false)
		t.notices.turnStarted('c')
		t.notices.turnEnded('c', 'failed', false)
		t.focus(true)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
	})

	it('does not announce a conversation that was already waiting when the window lost focus', () => {
		const t = setup()
		t.focus(true)
		t.notices.needsYou(['a'])
		t.focus(false)
		t.notices.needsYou(['a'])
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
	})

	it('treats a Pal as needs-you only', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.advance(LONG)
		t.notices.turnEnded('a', 'finished', true)
		t.notices.turnStarted('b')
		t.notices.turnEnded('b', 'failed', true)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
		t.notices.needsYou(['c'])
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body)).toEqual([NOTICE_SENTENCES['needs-you']])
	})

	it('follows each switch, read on every event', () => {
		const t = setup({ permission: 'off', question: 'badge', failed: 'off', finished: 'off' })
		t.notices.needsYou(['a'])
		t.notices.turnStarted('b')
		t.advance(LONG)
		t.notices.turnEnded('b', 'finished', false)
		t.notices.turnStarted('c')
		t.notices.turnEnded('c', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
		t.settings.finished = 'banner'
		t.notices.turnStarted('b')
		t.advance(LONG)
		t.notices.turnEnded('b', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body)).toEqual(['Finished'])
	})

	it('makes a sound only when the sound switch is on', () => {
		const t = setup({ sound: true })
		t.notices.needsYou(['a'])
		t.advance(FOLD_MS)
		expect(t.shown[0]?.payload.silent).toBe(false)
	})

	it('does nothing where the system cannot show notifications', () => {
		const t = setup()
		t.support(false)
		t.notices.needsYou(['a'])
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
	})

	it('opens the conversation of a single notification when it is clicked', () => {
		const t = setup()
		t.notices.needsYou(['b'])
		t.advance(FOLD_MS)
		t.shown[0]?.click()
		expect(t.opened).toEqual(['b'])
	})

	it('puts only the project name and a fixed sentence in any payload', () => {
		const t = setup()
		t.notices.needsYou(['a'])
		t.notices.turnStarted('b')
		t.advance(LONG)
		t.notices.turnEnded('b', 'finished', false)
		t.notices.turnStarted('c')
		t.notices.turnEnded('c', 'failed', false)
		t.advance(FOLD_MS)
		const sentences: string[] = Object.values(NOTICE_SENTENCES)
		expect(t.shown).toHaveLength(3)
		for (const { payload } of t.shown) {
			expect(Object.keys(payload).sort()).toEqual(['body', 'silent', 'title'])
			expect(sentences).toContain(payload.body)
			expect(['Alpha', 'Beta', 'Gamma']).toContain(payload.title)
		}
	})
})

describe('levels per kind', () => {
	it('shows a banner only at the Banner level; Badge only is the icon count, which is not here', () => {
		const t = setup({ permission: 'badge', question: 'banner' })
		t.notices.needsYou(['a'], ['b'])
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
		expect(t.shown[0]?.payload.title).toBe('Beta')
	})

	it('treats a permission and a question as separate events for one conversation', () => {
		const t = setup()
		t.notices.needsYou(['a'], [])
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
		// The same conversation is already shown once until the person comes back.
		t.notices.needsYou(['a'], ['a'])
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
	})

	it('reads each level on every event', () => {
		const t = setup({ question: 'off' })
		t.notices.needsYou([], ['a'])
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(0)
		t.settings.question = 'banner'
		t.notices.needsYou([], [])
		t.notices.needsYou([], ['a'])
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
	})

	it('keeps errors apart from Task complete, and a short reply never notifies', () => {
		const t = setup({ finished: 'off' }, 10_000)
		t.notices.turnStarted('a')
		t.advance(20_000)
		t.notices.turnEnded('a', 'finished', false)
		t.notices.turnStarted('b')
		t.advance(1_000)
		t.notices.turnEnded('b', 'failed', false)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body)).toEqual([NOTICE_SENTENCES.failed])
		t.settings.finished = 'banner'
		t.notices.turnStarted('c')
		t.advance(9_999)
		t.notices.turnEnded('c', 'finished', false)
		t.advance(FOLD_MS)
		expect(t.shown).toHaveLength(1)
	})
})

describe('replyPreview', () => {
	it('is one trimmed line: breaks and runs of spaces become one space', () => {
		expect(replyPreview('  Done.\n\nThe file\tis   written.  ')).toBe('Done. The file is written.')
	})

	it('keeps a reply of exactly the limit whole and cuts a longer one with an ellipsis', () => {
		const exact = 'a'.repeat(PREVIEW_CHARS)
		expect(replyPreview(exact)).toBe(exact)
		expect(replyPreview(`${exact}b`)).toBe(`${exact}…`)
		expect(PREVIEW_CHARS).toBe(80)
	})

	it('counts characters, so a cut never splits an emoji, and drops a space left at the cut', () => {
		const emoji = '😀'.repeat(PREVIEW_CHARS + 5)
		expect(replyPreview(emoji)).toBe(`${'😀'.repeat(PREVIEW_CHARS)}…`)
		expect(replyPreview(`${'a'.repeat(PREVIEW_CHARS - 1)} tail`)).toBe(
			`${'a'.repeat(PREVIEW_CHARS - 1)}…`,
		)
	})

	it('has nothing to show for no reply, an empty one or only whitespace', () => {
		expect(replyPreview(undefined)).toBeUndefined()
		expect(replyPreview('')).toBeUndefined()
		expect(replyPreview(' \n\t ')).toBeUndefined()
	})
})

describe('a finished turn notification', () => {
	it('says the first 80 characters of the reply under the project name', () => {
		const t = setup()
		const reply = `${'word '.repeat(30)}end`
		t.notices.turnStarted('a')
		t.advance(LONG)
		t.notices.turnEnded('a', 'finished', false, reply)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload)).toEqual([
			{ title: 'Alpha', body: `${reply.slice(0, 79).trimEnd()}…`, silent: true },
		])
	})

	it('keeps the fixed sentence when the turn ended with no reply text, as a tool-only turn does', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.advance(LONG)
		t.notices.turnEnded('a', 'finished', false, undefined)
		t.advance(FOLD_MS)
		t.notices.turnStarted('b')
		t.advance(LONG)
		t.notices.turnEnded('b', 'finished', false, '  \n ')
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body)).toEqual(['Finished', 'Finished'])
	})

	it('does not carry one turn reply into the next turn of the conversation', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.advance(LONG)
		t.notices.turnEnded('a', 'finished', false, 'First answer.')
		t.advance(FOLD_MS)
		t.notices.focused()
		t.notices.turnStarted('a')
		t.advance(LONG)
		t.notices.turnEnded('a', 'finished', false, undefined)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body)).toEqual(['First answer.', 'Finished'])
	})

	it('says a count, never a reply, when several conversations finish together', () => {
		const t = setup()
		for (const id of ['a', 'b']) t.notices.turnStarted(id)
		t.advance(LONG)
		for (const id of ['a', 'b']) t.notices.turnEnded(id, 'finished', false, `Answer from ${id}.`)
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload)).toEqual([
			{ title: 'Namzu', body: '2 conversations finished', silent: true },
		])
	})

	it('never puts a reply in a needs-you or failed notification', () => {
		const t = setup()
		t.notices.turnStarted('a')
		t.notices.turnEnded('a', 'failed', false, 'secret text')
		t.advance(FOLD_MS)
		expect(t.shown.map((item) => item.payload.body)).toEqual([NOTICE_SENTENCES.failed])
	})
})
