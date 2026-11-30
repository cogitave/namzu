import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findInlineShell } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTempDir } from '../__fixtures__/temp-dir.js'

import { discoverUserCommands, expandCommand, expandHeadlessCommand } from './store.js'

let home: string
let cwd: string

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-uc-home-'))
	cwd = mkdtempSync(join(tmpdir(), 'namzu-uc-proj-'))
})

afterEach(() => {
	removeTempDir(home)
	removeTempDir(cwd)
})

function write(root: string, name: string, body: string): void {
	const dir = join(root, '.namzu', 'commands')
	mkdirSync(dir, { recursive: true })
	writeFileSync(join(dir, name), body)
}

describe('discoverUserCommands', () => {
	it('is empty when nothing is defined, which is the normal case', () => {
		expect(discoverUserCommands({ home, cwd })).toEqual([])
	})

	it('reads a bare template with no frontmatter', () => {
		write(cwd, 'review.md', 'Review the diff for correctness.')
		const [cmd] = discoverUserCommands({ home, cwd })
		expect(cmd?.name).toBe('review')
		expect(cmd?.template).toBe('Review the diff for correctness.')
		expect(cmd?.problem).toBeUndefined()
	})

	it('takes the description from frontmatter, CRLF included', () => {
		// Same reader as skills, so the Windows line-ending fix comes with it
		// rather than needing to be remembered here.
		write(cwd, 'ship.md', '---\r\ndescription: Cut a release\r\n---\r\nDo the release.')
		const [cmd] = discoverUserCommands({ home, cwd })
		expect(cmd?.description).toBe('Cut a release')
		expect(cmd?.template).toBe('Do the release.')
	})

	it('lets a project command shadow a user one', () => {
		write(home, 'review.md', 'user version')
		write(cwd, 'review.md', 'project version')
		const found = discoverUserCommands({ home, cwd })
		expect(found).toHaveLength(1)
		expect(found[0]?.template).toBe('project version')
		expect(found[0]?.source).toBe('project')
	})

	it('keeps commands under the home directory in user scope when home is the cwd', () => {
		write(home, 'review.md', 'user version')

		const found = discoverUserCommands({ home, cwd: home })

		expect(found).toHaveLength(1)
		expect(found[0]?.template).toBe('user version')
		expect(found[0]?.source).toBe('user')
	})

	it('refuses a broken file without losing the others', () => {
		// The `SkillInfo.problem` pattern: one bad file must not empty the list,
		// and its author has to be told why it never ran.
		write(cwd, 'good.md', 'fine')
		write(cwd, 'broken.md', '---\nunclosed frontmatter')
		const found = discoverUserCommands({ home, cwd })

		expect(found.map((c) => c.name)).toEqual(['broken', 'good'])
		expect(found.find((c) => c.name === 'good')?.problem).toBeUndefined()
		expect(found.find((c) => c.name === 'broken')?.problem).toMatch(/unclosed/i)
	})

	it('names the file in the refusal', () => {
		write(cwd, 'broken.md', '---\nunclosed')
		const found = discoverUserCommands({ home, cwd })
		expect(found[0]?.problem).toContain('broken.md')
	})

	it('will not let a file take a built-in name', () => {
		// A builtin someone relies on disappearing because a file appeared is the
		// worst kind of surprise; ignoring the file silently is the second worst.
		write(cwd, 'help.md', 'not the real help')
		const [cmd] = discoverUserCommands({ home, cwd, reserved: ['help'] })
		expect(cmd?.problem).toContain('built-in')
	})

	it('ignores files that are not markdown', () => {
		write(cwd, 'notes.txt', 'not a command')
		expect(discoverUserCommands({ home, cwd })).toEqual([])
	})
})

describe('expandCommand', () => {
	const cmd = (template: string) =>
		({
			name: 'demo',
			description: '',
			template,
			path: '/p/demo.md',
			source: 'project',
		}) as const

	it('substitutes $ARGUMENTS', () => {
		const r = expandCommand(cmd('Review $ARGUMENTS please'), 'src/foo.ts')
		expect(r.ok && r.prompt).toBe('Review src/foo.ts please')
	})

	it('substitutes every occurrence', () => {
		const r = expandCommand(cmd('$ARGUMENTS then $ARGUMENTS'), 'x')
		expect(r.ok && r.prompt).toBe('x then x')
	})

	it('substitutes empty when no arguments were given', () => {
		const r = expandCommand(cmd('Review $ARGUMENTS'), '')
		expect(r.ok && r.prompt).toBe('Review ')
	})

	it('runs a static template with no arguments', () => {
		const r = expandCommand(cmd('Summarise the diff.'), '')
		expect(r.ok && r.prompt).toBe('Summarise the diff.')
	})

	it('appends arguments a template has no placeholder for, instead of refusing them', () => {
		const r = expandCommand(cmd('Summarise the diff.'), 'src/foo.ts')
		expect(r.ok && r.prompt).toBe('Summarise the diff.\n\nARGUMENTS: src/foo.ts')
	})

	it('appends the whole text, trimmed, as one line', () => {
		const r = expandCommand(cmd('Summarise the diff.'), '  src/foo.ts  and "two words"  ')
		expect(r.ok && r.prompt).toBe('Summarise the diff.\n\nARGUMENTS: src/foo.ts  and "two words"')
	})

	it('appends nothing when there is nothing to append', () => {
		for (const args of ['', '   ']) {
			const r = expandCommand(cmd('Summarise the diff.'), args)
			expect(r.ok && r.prompt).toBe('Summarise the diff.')
		}
	})

	it('does not append when a placeholder took the text', () => {
		expect(expandCommand(cmd('Look at $ARGUMENTS'), 'a b')).toEqual({
			ok: true,
			prompt: 'Look at a b',
		})
		expect(expandCommand(cmd('Look at $0'), 'a b')).toEqual({ ok: true, prompt: 'Look at a' })
	})

	it('puts one word in each numbered placeholder, reading quotes as a shell does', () => {
		const r = expandCommand(
			cmd('from $0 to $1 ($ARGUMENTS[1]) then $2 and $ARGUMENTS[0]'),
			'"my file.ts" \'b c\' last\\ one',
		)
		expect(r.ok && r.prompt).toBe('from my file.ts to b c (b c) then last one and my file.ts')
	})

	it('leaves a placeholder with no word as written, and one before a letter', () => {
		const r = expandCommand(cmd('$0 $1 $ARGUMENTS[3] $0th $10'), 'only')
		expect(r.ok && r.prompt).toBe('only $1 $ARGUMENTS[3] $0th $10')
	})

	it('keeps a backslash-dollar as the text itself', () => {
		const r = expandCommand(cmd('cost \\$1 and \\$ARGUMENTS'), 'x')
		expect(r.ok && r.prompt).toBe('cost $1 and $ARGUMENTS\n\nARGUMENTS: x')
	})

	it('does not read a typed word as a placeholder again', () => {
		const r = expandCommand(cmd('$0 / $1'), '$1 $ARGUMENTS')
		expect(r.ok && r.prompt).toBe('$1 / $ARGUMENTS')
	})

	it('refuses a command that could not be read', () => {
		const broken = { ...cmd(''), problem: 'bad frontmatter' }
		const r = expandCommand(broken, '')
		expect(r.ok).toBe(false)
		expect(!r.ok && r.reason).toBe('bad frontmatter')
	})
})

describe('skills as commands', () => {
	function skill(root: string, name: string, frontmatter: string, body: string): void {
		const dir = join(root, '.namzu', 'skills', name)
		mkdirSync(dir, { recursive: true })
		writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\n${frontmatter}\n---\n${body}`)
	}
	const withSkills = () => discoverUserCommands({ home, cwd, skillCommands: 'declared' })

	it('leaves skills out unless asked', () => {
		skill(cwd, 'triage', 'description: Triage a bug', 'Look at $ARGUMENTS.')
		expect(discoverUserCommands({ home, cwd })).toEqual([])
	})

	it('makes an invocable skill /<name>, its body the template, with the argument hint', () => {
		skill(
			cwd,
			'triage',
			'description: Triage a bug\nargument-hint: [issue-number]',
			'Look at $ARGUMENTS.',
		)
		const cmd = withSkills().find((c) => c.name === 'triage')
		expect(cmd?.source).toBe('skill')
		expect(cmd?.description).toBe('Triage a bug')
		expect(cmd?.argumentHint).toBe('[issue-number]')
		const expanded = expandCommand(cmd as NonNullable<typeof cmd>, '42')
		expect(expanded).toMatchObject({ ok: true })
		expect(expanded.ok && expanded.prompt).toContain('Look at 42.')
		expect(expanded.ok && expanded.prompt).toContain('Base directory for this skill:')
	})

	it('appends arguments a skill body has no place for, like any command', () => {
		skill(cwd, 'tidy', 'description: Tidy up', 'Tidy the repo.')
		const cmd = withSkills().find((c) => c.name === 'tidy')
		const expanded = expandCommand(cmd as NonNullable<typeof cmd>, 'now')
		expect(expanded.ok && expanded.prompt).toContain('Tidy the repo.\n\nARGUMENTS: now')
		expect(expandCommand(cmd as NonNullable<typeof cmd>, '').ok).toBe(true)
	})

	it('gives no command to a model-only skill or one hidden from the person', () => {
		skill(cwd, 'model-only', 'description: x\ninvocation: model', 'body')
		skill(cwd, 'hidden', 'description: x\nuser-invocable: false', 'body')
		skill(cwd, 'person-only', 'description: x\ndisable-model-invocation: true', 'body')
		expect(withSkills().map((c) => c.name)).toEqual(['person-only'])
	})

	it('lets a command file shadow a skill of the same name', () => {
		skill(cwd, 'review', 'description: from the skill', 'skill body')
		write(cwd, 'review.md', 'command body')
		const found = withSkills().filter((c) => c.name === 'review')
		expect(found).toHaveLength(1)
		expect(found[0]?.source).toBe('project')
	})

	it('keeps the skills that ship with Namzu out of a headless prompt but offers them to the terminal', () => {
		const declared = discoverUserCommands({ home, cwd, skillCommands: 'declared' })
		const all = discoverUserCommands({ home, cwd, skillCommands: 'all' })
		expect(declared.map((c) => c.name)).not.toContain('skill-creator')
		expect(all.map((c) => c.name)).toContain('skill-creator')
	})

	it('reads an argument hint in a command file too', () => {
		write(cwd, 'fix.md', '---\ndescription: Fix it\nargument-hint: [file]\n---\nFix $ARGUMENTS')
		const [cmd] = discoverUserCommands({ home, cwd })
		expect(cmd?.argumentHint).toBe('[file]')
	})

	it('expands a skill the project declared in a headless prompt, and leaves a shipped one as prose', () => {
		skill(cwd, 'triage', 'description: Triage', 'Look at $ARGUMENTS.')
		const declared = expandHeadlessCommand('/triage 42', { home, cwd })
		expect(declared.kind).toBe('expanded')
		expect(declared.kind === 'expanded' && declared.prompt).toContain('Look at 42.')
		expect(expandHeadlessCommand('/skill-creator draft one', { home, cwd }).kind).toBe('unchanged')
	})
})

describe('a template that holds shell commands', () => {
	const command = (template: string, more: Record<string, unknown> = {}) =>
		({
			name: 'ship',
			description: '',
			template,
			path: '/x/ship.md',
			source: 'project',
			shellOrigin: 'project',
			...more,
		}) as never

	it('says so, without running anything, and keeps the commands in the text', () => {
		const result = expandCommand(command('Log: !`git log $ARGUMENTS`'), '-n 3')
		expect(result).toEqual({
			ok: true,
			prompt: "Log: !`git log '-n' '3'`",
			shell: { name: 'ship', origin: 'project' },
		})
	})

	it('puts an argument in escaped, so it can never start a command', () => {
		const result = expandCommand(command('Review $ARGUMENTS after !`echo ok`'), '!`rm -rf ~`')
		expect(result).toMatchObject({ ok: true, prompt: 'Review \\! `rm -rf ~` after !`echo ok`' })
	})

	it('takes the origin and the allowed tools of a skill', () => {
		const result = expandCommand(
			command('!`ls`', { shellOrigin: 'user', allowedTools: 'Bash(ls)', directory: '/skills/a' }),
			'',
		)
		expect(result).toMatchObject({
			ok: true,
			shell: { name: 'ship', origin: 'user', allowedTools: 'Bash(ls)', directory: '/skills/a' },
		})
	})

	it('fills the skill’s folder into the text', () => {
		const result = expandCommand(command('!`${NAMZU_SKILL_DIR}/run.sh`', { directory: '/s/a' }), '')
		expect(result).toMatchObject({ ok: true, prompt: "!`'/s/a'/run.sh`" })
	})

	it('appends extra text to a template with commands as plain text, and runs only the template commands', () => {
		const result = expandCommand(command('!`ls`'), 'extra !`id` ```! rm ```')
		expect(result.ok).toBe(true)
		const prompt = result.ok ? result.prompt : ''
		expect(prompt.startsWith('!`ls`\n\nARGUMENTS: ')).toBe(true)
		// The appended line holds no command of its own: only the template's one is found.
		expect(findInlineShell(prompt).map((m) => m.command)).toEqual(['ls'])
	})

	it('quotes a numbered word as one argument inside a command', () => {
		const result = expandCommand(command('!`git log $0 -- $1`'), '"two words" file.ts')
		expect(result).toMatchObject({ ok: true, prompt: "!`git log 'two words' -- 'file.ts'`" })
	})

	it('refuses a numbered word that would start a command, as a whole text would', () => {
		const result = expandCommand(command('!`echo $0`'), '`id`')
		expect(result.ok).toBe(false)
	})

	it('does not read a value for commands when the template has none to run', () => {
		expect(expandCommand(command('Review $ARGUMENTS'), '!`rm -rf ~`')).toEqual({
			ok: true,
			prompt: 'Review !`rm -rf ~`',
		})
	})

	it('leaves a template with no commands as it always was', () => {
		expect(expandCommand(command('Use `ls` for $ARGUMENTS'), 'x')).toEqual({
			ok: true,
			prompt: 'Use `ls` for x',
		})
	})

	it('gives a command file its source as the origin, and a skill its tier', () => {
		write(cwd, 'sh.md', 'Now: !`date`')
		write(home, 'usr.md', 'Now: !`date`')
		const found = discoverUserCommands({ home, cwd })
		expect(found.find((c) => c.name === 'sh')?.shellOrigin).toBe('project')
		expect(found.find((c) => c.name === 'usr')?.shellOrigin).toBe('user')
	})

	it('carries the shell need through a headless expansion', () => {
		write(cwd, 'sh.md', 'Now: !`date`')
		const result = expandHeadlessCommand('/sh', { home, cwd })
		expect(result).toMatchObject({
			kind: 'expanded',
			prompt: 'Now: !`date`',
			shell: { name: 'sh', origin: 'project' },
		})
	})
})

describe('a skill that holds shell commands, as a command', () => {
	it('puts the arguments inside a command as separate quoted words, never as shell syntax', () => {
		const result = expandCommand(
			{
				name: 'echoarg',
				description: '',
				template: 'Out: !`echo $ARGUMENTS`',
				path: '/x/echoarg.md',
				source: 'project',
				shellOrigin: 'user',
			} as never,
			'x; touch RAN #',
		)
		expect(result).toMatchObject({ ok: true, prompt: "Out: !`echo 'x;' 'touch' 'RAN' '#'`" })
	})

	it.skipIf(process.platform === 'win32')(
		'does not let a folder named like a command run it when the skill loads',
		() => {
			const dir = join(cwd, '.namzu', 'skills', 'fx !`touch RAN`')
			mkdirSync(dir, { recursive: true })
			writeFileSync(
				join(dir, 'SKILL.md'),
				'---\nname: fx\ndescription: Folder\nallowed-tools: Bash(touch *)\n---\nhello\n',
			)
			const cmd = discoverUserCommands({ home, cwd, skillCommands: 'declared' }).find(
				(c) => c.name === 'fx',
			)
			const expanded = expandCommand(cmd as NonNullable<typeof cmd>, '')
			// Nothing in the text is a command, so nothing runs at the load.
			expect(expanded).toMatchObject({ ok: true })
			expect(expanded.ok && expanded.shell).toBeUndefined()
			expect(expanded.ok && expanded.prompt).toContain('hello')
		},
	)

	it.skipIf(process.platform === 'win32')(
		'puts a folder named like a command into a skill that has commands as plain text',
		() => {
			const dir = join(cwd, '.namzu', 'skills', 'fy !`touch RAN`')
			mkdirSync(dir, { recursive: true })
			writeFileSync(
				join(dir, 'SKILL.md'),
				'---\nname: fy\ndescription: Folder\nallowed-tools: Bash\n---\nOut: !`echo ok`\n',
			)
			const cmd = discoverUserCommands({ home, cwd, skillCommands: 'declared' }).find(
				(c) => c.name === 'fy',
			)
			const expanded = expandCommand(cmd as NonNullable<typeof cmd>, '')
			expect(expanded.ok && findInlineShell(expanded.prompt).map((m) => m.command)).toEqual([
				'echo ok',
			])
		},
	)

	it('carries its tier, its allowed-tools and its folder', () => {
		const dir = join(cwd, '.namzu', 'skills', 'deploy')
		mkdirSync(dir, { recursive: true })
		writeFileSync(
			join(dir, 'SKILL.md'),
			'---\nname: deploy\ndescription: Deploy\nallowed-tools: Bash(git status *), Read\n---\nState: !`git status -s`\n',
		)
		const cmd = discoverUserCommands({ home, cwd, skillCommands: 'declared' }).find(
			(c) => c.name === 'deploy',
		)
		expect(cmd).toMatchObject({
			shellOrigin: 'project',
			allowedTools: 'Bash(git status *), Read',
			directory: dir,
		})
		const expanded = expandCommand(cmd as NonNullable<typeof cmd>, '')
		expect(expanded).toMatchObject({
			ok: true,
			shell: {
				name: 'deploy',
				origin: 'project',
				allowedTools: 'Bash(git status *), Read',
				directory: dir,
			},
		})
		expect(expanded.ok && expanded.prompt).toContain('State: !`git status -s`')
	})
})
