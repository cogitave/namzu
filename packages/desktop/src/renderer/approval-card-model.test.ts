import { describe, expect, it } from 'vitest'
import type { PermissionView } from '../shared/protocol.js'
import {
	CONVERSATION_ALLOWANCE_SCOPE,
	FEEDBACK_NOTE_MAX,
	appAccessNote,
	approvalDetails,
	approvalRuleDraft,
	approvalWarning,
	baseName,
	browserWindowNote,
	buildApprovalCard,
	declineFeedback,
	offersConversationAllowance,
	palMessageNote,
	previewNote,
	rejectsFirst,
	screenMomentNote,
	summarizeInput,
} from './approval-card-model.js'

it('explains a missing preview and names the file a warning is about, in plain words', () => {
	const write = buildApprovalCard(
		request([
			call('write', { path: 'özet ışık.txt', content: 'merhaba' }, { isDestructive: true }),
		]),
	)
	expect(previewNote(write)).toBe(
		'Namzu couldn’t show what’s in özet ışık.txt now. This is what it wants to write.',
	)
	expect(approvalWarning(write)).toBe('This writes over özet ışık.txt if it already exists.')
	const edit = buildApprovalCard(
		request([call('edit', { path: 'a.ts', old_string: 'foo', new_string: 'bar' })]),
	)
	expect(previewNote(edit)).toBe(
		'Namzu couldn’t show the whole file. This is the part it wants to change.',
	)
	expect(previewNote(buildApprovalCard(request([call('edit', { path: 'a.ts' })])))).toBe(
		'Namzu couldn’t show a preview of this change.',
	)
	const overwrite = buildApprovalCard(
		request([
			call(
				'write',
				{ path: 'n.md' },
				{ isDestructive: true, preview: { path: '/w/n.md', before: 'x\n', after: 'y\n' } },
			),
		]),
	)
	expect(approvalWarning(overwrite)).toBe('This replaces n.md, which already exists.')
	expect(
		approvalWarning(buildApprovalCard(request([call('delete', { path: '/w/old.txt' })]))),
	).toBe('This deletes old.txt.')
	const command = buildApprovalCard(request([call('bash', { command: 'rm -rf x' })]))
	expect(approvalWarning(command)).toBe('This command can change or remove files on your computer.')
})

const request = (calls: PermissionView['calls']): PermissionView => ({
	id: 'r',
	sessionId: 's',
	projectId: 'p',
	calls,
})
const call = (
	name: string,
	input: unknown,
	extra: Partial<PermissionView['calls'][number]> = {},
): PermissionView['calls'][number] => ({
	id: `c-${name}`,
	name,
	input,
	isDestructive: false,
	...extra,
})

it('titles an edit with the file name, counts its lines and keeps the full path for the tooltip', () => {
	const model = buildApprovalCard(
		request([
			call(
				'edit',
				{ path: 'src/a.ts' },
				{
					preview: {
						path: '/work/src/a.ts',
						before: 'one\ntwo\nthree\n',
						after: 'one\nTWO\nthree\nfour\n',
					},
				},
			),
		]),
	)
	expect(model).toMatchObject({
		kind: 'edit',
		title: 'Edit a.ts?',
		fileName: 'a.ts',
		path: '/work/src/a.ts',
		added: 2,
		removed: 1,
		previewMissing: false,
	})
	expect(model.diff?.fragment).toBe(false)
})

it('calls a write to a new file Create, and a write over an existing one Write', () => {
	const created = buildApprovalCard(
		request([
			call(
				'write',
				{ path: 'n.md' },
				{ isDestructive: true, preview: { path: '/w/n.md', before: null, after: 'a\nb\n' } },
			),
		]),
	)
	expect(created).toMatchObject({ kind: 'create', title: 'Create n.md?', added: 2, removed: 0 })
	const over = buildApprovalCard(
		request([
			call(
				'write',
				{ path: 'n.md' },
				{ preview: { path: '/w/n.md', before: 'x\n', after: 'y\n' } },
			),
		]),
	)
	expect(over.title).toBe('Write n.md?')
})

it('falls back to the fragment in the call, labelled as no preview, when the engine sent none', () => {
	const model = buildApprovalCard(
		request([call('edit', { path: 'a.ts', old_string: 'foo', new_string: 'bar\nbaz' })]),
	)
	expect(model).toMatchObject({
		title: 'Edit a.ts?',
		previewMissing: true,
		diff: { before: 'foo\n', after: 'bar\nbaz\n', fragment: true },
		added: 2,
		removed: 1,
	})
	const batch = buildApprovalCard(
		request([
			call('edit', {
				path: 'a.ts',
				edits: [
					{ old_string: 'a', new_string: 'b' },
					{ old_string: 'c', new_string: 'd' },
				],
			}),
		]),
	)
	expect(batch.diff).toMatchObject({ before: 'a\nc\n', after: 'b\nd\n' })
	// A call with no usable change still names the file and says so.
	const bare = buildApprovalCard(request([call('edit', { path: 'a.ts' })]))
	expect(bare).toMatchObject({ title: 'Edit a.ts?', previewMissing: true })
	expect(bare.diff).toBeUndefined()
})

it('shows a command in a box and any other tool as readable pairs', () => {
	expect(
		buildApprovalCard(request([call('bash', { command: 'ls -la' }, { isDestructive: true })])),
	).toMatchObject({
		kind: 'command',
		title: 'Run this command?',
		command: 'ls -la',
		destructive: true,
	})
	const other = buildApprovalCard(
		request([
			call('web_fetch', {
				url: 'https://x.dev',
				maxBytes: 5,
				followRedirects: true,
				extra: { a: 1 },
			}),
		]),
	)
	expect(other.title).toBe('Allow Namzu to read a web page?')
	expect(other.entries).toEqual([
		{ label: 'Url', value: 'https://x.dev' },
		{ label: 'Max bytes', value: '5' },
		{ label: 'Follow redirects', value: 'true' },
		{ label: 'Extra', value: '{"a":1}' },
	])
})

it('titles a delete, and lists the other calls of a batch', () => {
	const model = buildApprovalCard(
		request([call('delete_file', { path: 'old/x.ts' }), call('bash', { command: 'pnpm test' })]),
	)
	expect(model).toMatchObject({ kind: 'delete', title: 'Delete x.ts?', destructive: true })
	expect(model.others).toEqual(['Run pnpm test'])
})

it('reads a Windows path and a trailing slash as a file name', () => {
	expect(baseName('C:\\work\\src\\a.ts')).toBe('a.ts')
	expect(baseName('/work/dir/')).toBe('dir')
})

it('clips a long value and caps the pairs', () => {
	const entries = summarizeInput(
		Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, 'v'.repeat(500)])),
	)
	expect(entries).toHaveLength(8)
	expect(entries[0]?.value.length).toBeLessThan(300)
	expect(summarizeInput('plain')).toEqual([{ label: 'Input', value: 'plain' }])
})

it('builds the note the model reads and leaves room for it inside the wire limit', () => {
	expect(declineFeedback('  use tabs  ')).toBe('The user declined this change and said: use tabs')
	expect(declineFeedback('x'.repeat(FEEDBACK_NOTE_MAX)).length).toBe(4000)
})

it('titles a message to a Pal with its name and shows the whole message, not a summary', () => {
	const body = `Check the build.\n${'detail '.repeat(100)}`
	const model = buildApprovalCard(
		request([call('send_pal_message', { palId: 'pal-1', body })]),
		new Map([['pal-1', 'Review']]),
	)
	expect(model).toMatchObject({
		kind: 'other',
		title: 'Message to Review',
		message: body,
		entries: [],
	})
	expect(model.destructive).toBe(false)
})

it('does not guess a Pal name it was not given, and never cuts a very long message', () => {
	const model = buildApprovalCard(
		request([call('send_pal_message', { palId: 'unknown', body: 'x'.repeat(5_000) })]),
		new Map([['pal-1', 'Review']]),
	)
	expect(model.title).toBe('Message to a Pal')
	expect(model.message).toBe('x'.repeat(5_000))
})

it('names a message to a Pal among the other calls one answer covers', () => {
	const model = buildApprovalCard(
		request([
			call('bash', { command: 'ls' }),
			call('send_pal_message', { palId: 'pal-1', body: 'Hi' }),
		]),
		new Map([['pal-1', 'Review']]),
	)
	expect(model.others).toEqual(['Message to Review'])
})

it('keeps the Pal name on a message so the card can say whose inbox it goes to', () => {
	const model = buildApprovalCard(
		request([call('send_pal_message', { palId: 'pal-1', body: 'Hi' })]),
		new Map([['pal-1', 'Işık']]),
	)
	expect(model.palName).toBe('Işık')
	expect(
		buildApprovalCard(request([call('send_pal_message', { palId: 'x', body: 'Hi' })])).palName,
	).toBeUndefined()
})

it('tells the person where an approved message goes and that starting the Pal comes after', () => {
	const note = palMessageNote('Işık')
	expect(note).toBe(
		'Goes to Işık’s inbox. You can start Işık after sending, and it will read the message on its own computer.',
	)
	expect(note).not.toContain('namzu pal dispatch')
	expect(palMessageNote(undefined)).toContain('You can start the Pal after sending')
	expect(palMessageNote('Işık', true)).toBe(
		'Goes to Işık’s inbox. Işık will read it at its next step.',
	)
})

it('says there is no change when the file already holds what the call writes', () => {
	const same = buildApprovalCard(
		request([
			call(
				'write',
				{ path: 'hello.txt' },
				{ isDestructive: true, preview: { path: '/w/hello.txt', before: 'hi\n', after: 'hi\n' } },
			),
		]),
	)
	expect(same.unchanged).toBe(true)
	expect(previewNote(same)).toBe('No change to hello.txt. It already holds this.')
	const created = buildApprovalCard(
		request([
			call('write', { path: 'n.txt' }, { preview: { path: '/w/n.txt', before: null, after: '' } }),
		]),
	)
	expect(created.unchanged).toBeUndefined()
})

it('words the conversation-wide yes as ending the ordinary asks and keeping the few that always need a person', () => {
	expect(CONVERSATION_ALLOWANCE_SCOPE).toContain('Applies to this conversation only.')
	// The ordinary asks, deletes and commands included, are what stops.
	expect(CONVERSATION_ALLOWANCE_SCOPE).toContain('deletes and commands included')
	// And the exception is promised, because the agent keeps it.
	expect(CONVERSATION_ALLOWANCE_SCOPE).toContain(
		'still asks before the few things that always need you',
	)
	expect(CONVERSATION_ALLOWANCE_SCOPE).not.toMatch(/will not ask again|for anything/)
})

describe('approvalDetails', () => {
	it('shows a message to a Pal as labelled fields, with the Pal named and no id or JSON', () => {
		const groups = approvalDetails(
			[
				call('send_pal_message', {
					palId: 'b83320cc-1e36-4a75-a715-eb802057d9ba',
					body: 'Please summarise.',
				}),
			],
			new Map([['b83320cc-1e36-4a75-a715-eb802057d9ba', 'Işık']]),
		)
		expect(groups).toEqual([
			{
				entries: [
					{ label: 'To', value: 'Işık' },
					{ label: 'Message', value: 'Please summarise.' },
				],
			},
		])
		expect(JSON.stringify(groups)).not.toMatch(/b83320cc|palId/)
	})
	it('drops identifiers, words booleans and counts nested values', () => {
		const [group] = approvalDetails([
			call('web_fetch', {
				requestId: '0a1b2c3d-1111-2222-3333-444455556666',
				url: 'https://example.com',
				followRedirects: true,
				headers: { a: 1, b: 2 },
				tags: ['x'],
			}),
		])
		expect(group?.entries).toEqual([
			{ label: 'Url', value: 'https://example.com' },
			{ label: 'Follow redirects', value: 'Yes' },
			{ label: 'Headers', value: '2 settings' },
			{ label: 'Tags', value: '1 item' },
		])
	})
	it('titles each call when a request carries several', () => {
		const groups = approvalDetails([
			call('bash', { command: 'ls' }),
			call('bash', { command: 'pwd' }),
		])
		expect(groups).toHaveLength(2)
		expect(groups.every((group) => typeof group.title === 'string')).toBe(true)
	})
})

describe('the standing yes and where Enter lands', () => {
	const created = call(
		'write',
		{ path: 'n.md' },
		{ isDestructive: true, preview: { path: '/w/n.md', before: null, after: 'x\n' } },
	)
	const overwrite = call(
		'write',
		{ path: 'n.md' },
		{ isDestructive: true, preview: { path: '/w/n.md', before: 'a\n', after: 'b\n' } },
	)
	const offered = (...calls: PermissionView['calls']) => offersConversationAllowance(request(calls))

	it('offers it for an edit, a new file, an ordinary command and a read-only tool', () => {
		expect(offered(call('edit', { path: 'a.ts', old_string: 'a', new_string: 'b' }))).toBe(true)
		// The agent flags every write destructive, but a write to a path that held no file replaces nothing.
		expect(offered(created)).toBe(true)
		expect(offered(call('bash', { command: 'pnpm test' }))).toBe(true)
		expect(offered(call('web_fetch', { url: 'https://example.com' }))).toBe(true)
	})

	it('withholds it from anything that deletes, overwrites, runs a risky command or reaches beyond the project', () => {
		expect(offered(overwrite)).toBe(false)
		// A write whose before cannot be shown might replace a file.
		expect(offered(call('write', { path: 'n.md', content: 'x' }, { isDestructive: true }))).toBe(
			false,
		)
		expect(offered(call('delete_file', { path: 'a.ts' }))).toBe(false)
		expect(offered(call('bash', { command: 'rm -rf build' }))).toBe(false)
		expect(offered(call('bash', { command: 'ls' }, { isDestructive: true }))).toBe(false)
		expect(offered(call('computer_use', { action: 'click' }))).toBe(false)
		expect(offered(call('browser_act', { action: 'click' }))).toBe(false)
		expect(offered()).toBe(false)
	})

	it('withholds it from a call the agent marks as one it always asks about, whatever the tool is', () => {
		// Read from the agent's word, not the name: a write that creates a file is otherwise offered it,
		// but one the agent marks (a protected path, a path outside the project) would only be approved once.
		expect(offered(call('write', { path: 'n.md' }, { ...created, alwaysAsk: true }))).toBe(false)
		expect(offered(call('edit', { path: 'a.ts' }, { alwaysAsk: true }))).toBe(false)
		expect(offered(call('web_fetch', { url: 'https://example.com' }, { alwaysAsk: true }))).toBe(
			false,
		)
		// One marked call is enough to withhold it from the whole request.
		expect(
			offered(
				call('edit', { path: 'a.ts', old_string: 'a', new_string: 'b' }),
				call('bash', { command: 'ls' }, { alwaysAsk: true }),
			),
		).toBe(false)
	})

	it('does not offer it on the strength of the mark for a call that is not marked', () => {
		// The mark says which asks come back. It says nothing for a call without it, so the name checks
		// stay: a later delete or screen action would run with no card under a standing yes.
		expect(offered(call('delete_file', { path: 'a.ts' }))).toBe(false)
		expect(offered(call('computer_use', { action: 'click' }))).toBe(false)
		expect(offered(call('bash', { command: 'rm -rf build' }))).toBe(false)
	})

	it('withholds it when any call of the batch is one of those', () => {
		expect(offered(created, overwrite)).toBe(false)
		expect(offered(created, call('bash', { command: 'sudo make install' }))).toBe(false)
		expect(offered(created, call('edit', { path: 'a.ts', old_string: 'a', new_string: 'b' }))).toBe(
			true,
		)
	})

	it('puts the keyboard on Reject for a delete, a command that deletes and a destructive other tool, not on a file write', () => {
		const rejectFirst = (...calls: PermissionView['calls']) => {
			const permission = request(calls)
			return rejectsFirst(buildApprovalCard(permission), permission)
		}
		expect(rejectFirst(call('delete_file', { path: 'a.ts' }))).toBe(true)
		expect(rejectFirst(call('bash', { command: 'git reset --hard' }))).toBe(true)
		expect(rejectFirst(call('browser_act', { action: 'remove' }, { isDestructive: true }))).toBe(
			true,
		)
		expect(rejectFirst(call('bash', { command: 'ls' }))).toBe(false)
		expect(rejectFirst(overwrite)).toBe(false)
		expect(rejectFirst(created)).toBe(false)
		expect(rejectFirst(call('edit', { path: 'a.ts', old_string: 'a', new_string: 'b' }))).toBe(
			false,
		)
	})
})

it('builds the screen question from the engine call and never offers a standing yes for it', () => {
	const screen = request([call('screen_moment', { app: 'Editor' }, { alwaysAsk: true })])
	const model = buildApprovalCard(screen)
	expect(model.screenMoment).toEqual({ app: 'Editor' })
	expect(offersConversationAllowance(screen)).toBe(false)
	expect(rejectsFirst(model, screen)).toBe(true)
	expect(screenMomentNote('Editor')).toContain('for the rest of this conversation')
})

it('names the window in the browser window question when the engine sends one', () => {
	const asked = request([
		call('browser_window', { app: 'Brave', windowId: '0x32b09ae' }, { alwaysAsk: true }),
	])
	const model = buildApprovalCard(asked)
	expect(model.title).toBe(
		'Let Namzu click and type in Brave window 0x32b09ae in this conversation?',
	)
	expect(model.screenMoment).toEqual({ app: 'Brave', browser: true })
	expect(browserWindowNote('Brave')).toContain('that window')
	expect(browserWindowNote('Brave')).not.toContain('every Brave window')
})

it('builds the browser window question and never offers a standing yes for it', () => {
	const asked = request([call('browser_window', { app: 'Brave' }, { alwaysAsk: true })])
	const model = buildApprovalCard(asked)
	expect(model.title).toBe('Let Namzu click and type in Brave in this conversation?')
	expect(model.screenMoment).toEqual({ app: 'Brave', browser: true })
	expect(offersConversationAllowance(asked)).toBe(false)
	expect(rejectsFirst(model, asked)).toBe(true)
	expect(browserWindowNote('Brave')).toContain('for the rest of this conversation')
})

it('turns a request that asks about applications into one question, not one about a click', () => {
	const asked: PermissionView = {
		...request([
			call('computer_use', { type: 'mouse_click', at: { x: 1, y: 1 } }, { isDestructive: true }),
		]),
		appRequest: { apps: ['Notepad', 'Edge'] },
	}
	const model = buildApprovalCard(asked)
	expect(model.title).toBe('Allow Namzu to use Notepad and Edge in this conversation?')
	expect(model.appAccess).toEqual({ apps: ['Notepad', 'Edge'] })
	// A stray Enter says no, and the note names what a yes covers and what it does not.
	expect(rejectsFirst(model, asked)).toBe(true)
	expect(appAccessNote(['Notepad'])).toContain(
		'still asks before it closes, deletes, sends or submits',
	)
	// A plain computer action keeps its ordinary card, titled in words a person uses.
	const plainCard = buildApprovalCard(request([call('computer_use', { type: 'key', keys: 'A' })]))
	expect(plainCard.appAccess).toBeUndefined()
	expect(plainCard.title).toBe('Allow Namzu to use your computer?')
})

describe('a change to one of the settings', () => {
	const change = { setting: 'Notification sound', from: 'None', to: 'System sound' }
	const settingCall = () =>
		call(
			'set_setting',
			{ setting: 'notification_sound', value: 'system' },
			{
				alwaysAsk: true,
				settingChange: change,
			},
		)

	it('is drawn with the setting name and the old and new value, never a key', () => {
		const card = buildApprovalCard(request([settingCall()]))
		expect(card).toMatchObject({
			kind: 'other',
			title: 'Change Notification sound?',
			settingChange: change,
			entries: [
				{ label: 'Now', value: 'None' },
				{ label: 'Change to', value: 'System sound' },
			],
		})
		expect(JSON.stringify(card)).not.toContain('notification_sound')
	})

	it('hides the raw input in the details and never offers a standing yes', () => {
		expect(approvalDetails([settingCall()])).toEqual([{ entries: [] }])
		expect(offersConversationAllowance(request([settingCall()]))).toBe(false)
	})
})

describe('a browser application request', () => {
	it('is the one browser card: browser wording, and the yes covers the conversation', () => {
		const card = buildApprovalCard({
			...request([call('computer_use', { type: 'mouse_click' })]),
			appRequest: { apps: ['Brave'], browser: true },
		})
		expect(card.title).toBe('Let Namzu click and type in Brave in this conversation?')
		expect(card.appAccess).toEqual({ apps: ['Brave'], browser: true })
	})

	it('keeps the ordinary wording for any other application', () => {
		const card = buildApprovalCard({
			...request([call('computer_use', { type: 'mouse_click' })]),
			appRequest: { apps: ['Notepad'] },
		})
		expect(card.title).toBe('Allow Namzu to use Notepad in this conversation?')
		expect(card.appAccess).toEqual({ apps: ['Notepad'] })
	})
})

describe('rules from reviewed approvals', () => {
	it('keeps the whole literal command and URL', () => {
		for (const [name, input, pattern] of [
			['bash', { command: 'touch özet.txt' }, 'touch özet.txt'],
			['web_fetch', { url: 'https://example.test/docs/page' }, 'https://example.test/docs/page'],
		] as const) {
			expect(approvalRuleDraft(request([call(name, input)]))).toEqual({
				tool: name,
				pattern,
				target: pattern,
			})
		}
	})

	it('anchors a reviewed file to its absolute path in user settings', () => {
		const write = call(
			'write',
			{ path: 'özet 文.txt' },
			{
				preview: { path: '/work/özet 文.txt', before: null, after: 'text' },
			},
		)
		expect(approvalRuleDraft(request([write]), '/work')).toEqual({
			tool: 'write',
			pattern: '//work/özet 文.txt',
			target: '/work/özet 文.txt',
		})
		const windowsWrite = {
			...write,
			preview: { path: 'C:\\work\\özet 文.txt', before: null, after: 'text' },
		}
		expect(approvalRuleDraft(request([windowsWrite]), 'C:\\work')?.pattern).toBe(
			'C:/work/özet 文.txt',
		)
		expect(approvalRuleDraft(request([write]), '/different')).toBeUndefined()
		expect(approvalRuleDraft(request([write]))).toBeUndefined()
	})

	it.each([
		call('bash', { command: 'touch *.txt' }),
		call('bash', { command: 'touch a && touch b' }),
		call('bash', { command: 'touch a' }, { alwaysAsk: true }),
		call('bash', { command: 'touch a' }, { isDestructive: true }),
		call('bash', { command: 'touch a', dangerously_disable_sandbox: true }),
		call('web_fetch', { url: 'https://example.test/path?token=value' }),
		call('web_fetch', { url: 'https://user:secret@example.test/path' }),
		call(
			'write',
			{ path: '[ab].txt' },
			{
				preview: { path: '/work/[ab].txt', before: null, after: 'text' },
			},
		),
		call('some_tool', {}),
	])('withholds a persistent rule for unrepresentable or one-time input ($name)', (single) => {
		expect(approvalRuleDraft(request([single]), '/work')).toBeUndefined()
	})

	it('withholds a rule when one approval covers a batch', () => {
		expect(
			approvalRuleDraft(
				request([call('bash', { command: 'touch a' }), call('bash', { command: 'touch b' })]),
			),
		).toBeUndefined()
	})
})
