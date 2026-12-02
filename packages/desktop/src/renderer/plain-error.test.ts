import { describe, expect, it } from 'vitest'
import {
	cleanErrorMessage,
	ensurePlain,
	isPlainMessage,
	plainError,
	plainErrorText,
} from './plain-error.js'

const RAW = [
	"Error invoking remote method 'namzu:renameProject': Error: ENOENT: no such file or directory, open '/x/y'",
	'SupersededConversationSettingsError: The conversation settings changed while loading.',
	"TypeError: Cannot read properties of undefined (reading 'id')\n    at Object.run (/app/main.js:10:5)",
	'Namzu returned an oversized protocol frame.',
	'Invalid workspace action.',
	'Namzu exited while descendants retained its protocol pipes.',
	'Local speech cleanup ownership check failed.',
	'Speech ended before playback acknowledged audio.',
	'Could not stop the owned Namzu process tree.',
	'EPERM: operation not permitted, unlink C:\\Users\\a\\x',
	'[object Object]',
	'undefined',
]

describe('plainError named reads', () => {
	it('says what is wrong with the undo status and the model, in plain words', () => {
		expect(plainError(new Error('Namzu returned an invalid undo status.')).text).toMatch(
			/could not tell which files/,
		)
		expect(plainError(new Error('Provider zen is not configured')).text).toMatch(/not set up yet/)
	})
	it('names a read that failed without a sentence by what it was reading', () => {
		expect(plainError(new Error('rpc_failed_-32603'), 'load', 'draftSettings').text).toBe(
			'Saved message settings could not be loaded. Try again.',
		)
		expect(plainError(new Error('rpc_failed_-32603'), 'load', 'send').text).toBe(
			'Couldn’t load. Try again.',
		)
	})
})

describe('plainError', () => {
	it.each(RAW)('never shows %j', (raw) => {
		const { text } = plainError(new Error(raw), 'rename the project')
		expect(text).not.toMatch(/Error invoking remote method|[A-Za-z]+Error\b|ENOENT|EPERM|EACCES/)
		expect(text).not.toMatch(
			/\n\s+at\s|undefined|\[object|protocol|frame|pipes|descendants|ownership/,
		)
		expect(text).toMatch(/[.!?]$/)
		expect(text.length).toBeLessThan(160)
	})

	it('maps a developer sentence to the action that failed and keeps the original behind Details', () => {
		expect(plainError(new Error('Invalid terminal tab.'), 'close the terminal')).toMatchObject({
			text: 'Namzu ran into a problem and stopped that. Try again, or restart Namzu if it keeps happening.',
			details: 'Invalid terminal tab.',
		})
		expect(plainError(new Error('boom_happened'), 'rename the project')).toEqual({
			text: 'Couldn’t rename the project. Try again.',
			details: 'boom_happened',
		})
	})

	it('turns operating-system codes into a sentence with a next step', () => {
		expect(
			plainError(new Error("Error invoking remote method 'x': Error: ENOENT: no such file")).text,
		).toBe('That file or folder no longer exists. Choose another one.')
		expect(plainError(new Error('EACCES: permission denied, open /x')).text).toMatch(
			/isn’t allowed to open that/,
		)
	})

	it('lets a sentence the product wrote through, including a quoted file name', () => {
		expect(plainError(new Error('Stop this conversation before changing its model.')).text).toBe(
			'Stop this conversation before changing its model.',
		)
		const named = '“quarterly_report.pdf” can’t be attached. Namzu reads images and text files.'
		expect(plainError(new Error(named))).toEqual({ text: named })
	})

	it.each([
		'Request failed with status code 500.',
		'Win32 error 5 at C:\\Users\\a\\x.',
		'Fetch to https://api.example.com/v1/chat failed.',
		'Could not open /home/a/b/c.',
	])('keeps a path, URL or status code behind Details: %j', (raw) => {
		const result = plainError(new Error(raw), 'load the models')
		expect(result.text).toBe('Couldn’t load the models. Try again.')
		expect(result.details).toBe(raw)
	})

	it('has a sentence for a value that is not an Error', () => {
		expect(plainError(undefined, 'open the folder').text).toBe(
			'Couldn’t open the folder. Try again.',
		)
		expect(plainError({ code: 1 }).text).toBe('That didn’t work. Try again.')
	})
})

describe('cleanErrorMessage', () => {
	it('drops Electron’s prefix, class names and stacks', () => {
		expect(
			cleanErrorMessage("Error invoking remote method 'a:b': TypeError: nope\n    at x (y:1:2)"),
		).toBe('nope')
	})
})

describe('ensurePlain', () => {
	it('leaves a built sentence alone and cleans a raw one', () => {
		expect(ensurePlain('Namzu is reconnecting.')).toEqual({ text: 'Namzu is reconnecting.' })
		expect(ensurePlain('Error: ENOENT: no such file').text).not.toMatch(/ENOENT|Error:/)
	})
})

describe('isPlainMessage', () => {
	it('rejects codes, class names and snake_case', () => {
		expect(isPlainMessage('Every file is fine.')).toBe(true)
		expect(isPlainMessage('Failed with ERR_INVALID_ARG_TYPE.')).toBe(false)
		expect(isPlainMessage('The value was undefined here.')).toBe(false)
		expect(isPlainMessage('no capital and no stop')).toBe(false)
	})
})

describe('a refusal to close a paused reply', () => {
	it.each([
		'This connection cannot close paused turns.',
		'This connection cannot resume durable paused turns.',
	])('an older host’s %j reads as one plain sentence', (raw) => {
		const { text } = plainError(new Error(raw), 'continue without this reply')
		expect(text).toBe(
			'Namzu can’t close this reply right now. Try again in a moment, or restart Namzu if it keeps happening.',
		)
		expect(text).not.toMatch(/connection|turn|new conversation/i)
	})
	it('the host’s own sentence passes through unchanged', () => {
		const own = 'Namzu can’t read this conversation right now. Open it again.'
		expect(plainError(new Error(own), 'continue without this reply')).toEqual({ text: own })
	})
})

describe('engine codes', () => {
	it('words a coded failure by its code, and an older engine by its sentence', async () => {
		const { engineFailureText, ENGINE_CODE_SENTENCES } = await import('../shared/plain-error.js')
		const coded = Object.assign(new Error('anything'), { engineCode: 'folder-not-trusted' })
		expect(engineFailureText(coded)).toBe(ENGINE_CODE_SENTENCES['folder-not-trusted'])
		expect(engineFailureText(new Error('No LLM provider is available on this machine: x'))).toBe(
			ENGINE_CODE_SENTENCES['no-provider'],
		)
		expect(engineFailureText(new Error('Some provider text'))).toBe('Some provider text')
		expect(
			engineFailureText(Object.assign(new Error('x y z'), { engineCode: 'never-heard-of-it' })),
		).toBe('x y z')
	})
	it('never shows the words of an older engine', () => {
		for (const raw of [
			'The live input mailbox is full. Your message was not admitted.',
			'ACP session "s" is already being constructed.',
			'An explicit permission mode is required to retry this retained turn.',
		])
			expect(plainErrorText(new Error(raw))).not.toMatch(
				/mailbox|admitted|ACP|session|permission mode/,
			)
	})
	it('keeps an unknown sentence with a stop word out of the banner', () => {
		const text = plainErrorText(
			new Error('The credential handshake over the protocol failed.'),
			'send',
		)
		expect(text).toBe('Couldn’t send. Try again.')
	})
})

describe('plainError on a validation error from the engine', () => {
	const issueList =
		'[\n  {\n    "expected": "number",\n    "code": "invalid_type",\n    "path": [\n      "compaction",\n      "threshold"\n    ],\n    "message": "Invalid input: expected number, received string"\n  }\n]'
	const SHAPES = [
		`ZodError: ${issueList}`,
		`Error invoking remote method 'namzu:getSettings': ZodError: ${issueList}`,
		'Invalid input: expected string, received undefined',
		'Expected boolean, received string',
	]

	it('shows one plain sentence and keeps the raw text for Details', () => {
		for (const raw of SHAPES) {
			const out = plainError(new Error(raw), 'read your settings')
			expect(out.text).not.toMatch(/expected|received|Zod|invalid_type|\[|\{/i)
			expect(out.text).toMatch(/^Namzu /)
			expect(out.details).toContain('received')
			expect(isPlainMessage(out.text)).toBe(true)
		}
	})

	it('names the setting when the issue path says which', () => {
		expect(plainError(new Error(SHAPES[0] as string)).text).toBe(
			'Namzu couldn’t use the value for “compaction.threshold”. Check that setting, then try again.',
		)
	})

	it('rebuilds a sentence that arrives already built with the raw text in it', () => {
		const out = ensurePlain(SHAPES[2] as string, 'load settings')
		expect(out.text).not.toMatch(/received/)
	})
})
