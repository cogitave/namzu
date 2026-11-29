import { describe, expect, it } from 'vitest'

import { fillArguments, splitSkillArguments, takesSkillArguments } from './arguments.js'
import { InlineShellError, findInlineShell } from './inline-shell.js'

const bash = { dialect: 'bash' } as const
const commands = (text: string): string[] => findInlineShell(text).map((m) => m.command)

describe('splitSkillArguments', () => {
	it.each([
		['', []],
		['   ', []],
		['a b  c', ['a', 'b', 'c']],
		['"two words" x', ['two words', 'x']],
		["'it is' x", ['it is', 'x']],
		['a\\ b c', ['a b', 'c']],
		['pre"mid dle"post', ['premid dlepost']],
		['"" x', ['', 'x']],
		['"a \\" b" c', ['a \\" b', 'c']],
	])('reads %j as words', (input, words) => {
		expect(splitSkillArguments(input)).toEqual(words)
	})

	it('falls back to whitespace when a quote never closes', () => {
		expect(splitSkillArguments('"open word and more')).toEqual(['"open', 'word', 'and', 'more'])
	})

	it('falls back to whitespace past the read limit', () => {
		const long = `"a b" ${'x '.repeat(5_000)}`
		const words = splitSkillArguments(long)
		expect(words[0]).toBe('"a')
		expect(words[1]).toBe('b"')
	})
})

describe('fillArguments without commands', () => {
	it('puts the whole text in $ARGUMENTS, every time, empty when none', () => {
		expect(fillArguments('a $ARGUMENTS b $ARGUMENTS', ' x  y ')).toBe('a x  y b x  y')
		expect(fillArguments('a $ARGUMENTS b', '')).toBe('a  b')
		expect(fillArguments('a $ARGUMENTS b', undefined)).toBe('a  b')
	})

	it('appends an ARGUMENTS line when no placeholder took the text', () => {
		expect(fillArguments('Do it.', 'now please')).toBe('Do it.\n\nARGUMENTS: now please')
		expect(fillArguments('Do it.', '')).toBe('Do it.')
		expect(fillArguments('Do it.', 'now', { append: false })).toBe('Do it.')
	})

	it('does not append when a numbered placeholder took a word', () => {
		expect(fillArguments('Do $0.', 'now please')).toBe('Do now.')
		expect(fillArguments('Do $ARGUMENTS[1].', 'now please')).toBe('Do please.')
	})

	it('appends when the only placeholder has no word, and leaves it as written', () => {
		expect(fillArguments('Do $3.', 'now')).toBe('Do $3.\n\nARGUMENTS: now')
		expect(fillArguments('Do $ARGUMENTS[3].', 'now')).toBe('Do $ARGUMENTS[3].\n\nARGUMENTS: now')
	})

	it('reads $10 as one placeholder and $1x as none', () => {
		const words = 'a b c d e f g h i j k'
		expect(fillArguments('$10 $1', words)).toBe('k b')
		expect(fillArguments('$1x $1_', 'a b')).toBe('$1x $1_\n\nARGUMENTS: a b')
	})

	it('writes a backslash-dollar as the placeholder text, without the backslash', () => {
		expect(fillArguments('\\$ARGUMENTS and \\$0', 'x')).toBe('$ARGUMENTS and $0\n\nARGUMENTS: x')
		// A backslash that is itself escaped does not escape.
		expect(fillArguments('\\\\$0', 'x')).toBe('\\\\x')
	})

	it('never reads a substituted value for placeholders again', () => {
		expect(fillArguments('$ARGUMENTS | $0', '$0 $ARGUMENTS')).toBe('$0 $ARGUMENTS | $0')
	})

	it('puts variables in without taking the arguments', () => {
		expect(fillArguments('${DIR}/x', 'a', { variables: { '${DIR}': '/s' } })).toBe(
			'/s/x\n\nARGUMENTS: a',
		)
	})

	it('knows whether the body takes the arguments', () => {
		expect(takesSkillArguments('Do $ARGUMENTS', 'x')).toBe(true)
		expect(takesSkillArguments('Do $1', 'x y')).toBe(true)
		expect(takesSkillArguments('Do $1', 'x')).toBe(false)
		expect(takesSkillArguments('Do it', 'x')).toBe(false)
	})
})

describe('fillArguments with commands', () => {
	const two = '!`echo a`\nprose\n!`echo b`'

	it('quotes a numbered word as one argument inside a command', () => {
		const text = fillArguments('!`ls $0 $1`', '"two words" y', bash)
		expect(text).toBe("!`ls 'two words' 'y'`")
	})

	it('quotes the whole text word by word inside a command, as before', () => {
		expect(fillArguments('!`git log $ARGUMENTS`', '-n 5', bash)).toBe("!`git log '-n' '5'`")
	})

	it('appends the ARGUMENTS line as prose that cannot start or hide a command', () => {
		const value = 'x !`id` ```! rm ```'
		const text = fillArguments(two, value, bash)
		expect(text.startsWith(`${two}\n\nARGUMENTS: `)).toBe(true)
		expect(commands(text)).toEqual(['echo a', 'echo b'])
	})

	it('refuses a value shaped to mask one of two commands, with the numbered or the whole form', () => {
		const masking = '!`echo a`\n$0\n!`echo b`'
		expect(() => fillArguments(masking, '`', bash)).toThrow(InlineShellError)
		expect(() => fillArguments(masking, '```', bash)).toThrow(InlineShellError)
		// A tilde fence on a line of its own swallows the second command, so the count of
		// commands alone would not have caught it either way.
		expect(() => fillArguments('!`echo a`\n$ARGUMENTS\n!`echo b`', '~~~', bash)).toThrow(
			InlineShellError,
		)
		expect(() => fillArguments('!`echo a`\n$ARGUMENTS\n!`echo b`', 'plain', bash)).not.toThrow()
	})

	it('refuses a value with a backtick inside a command', () => {
		expect(() => fillArguments('!`echo $0`', '`id`', bash)).toThrow(InlineShellError)
	})

	it('keeps a placeholder with no word as written inside a command', () => {
		expect(fillArguments('!`echo $2`', 'a', bash)).toBe('!`echo $2`\n\nARGUMENTS: a')
	})

	it('leaves a subscript with an index too long to be a word as written, never the whole text plus brackets', () => {
		const long = `$ARGUMENTS[${'9'.repeat(30)}]`
		expect(fillArguments(long, 'a')).toBe(`${long}\n\nARGUMENTS: a`)
	})
})
