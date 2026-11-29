import { describe, expect, it } from 'vitest'

import type { SessionId, TurnId } from '../../../types/ids/index.js'
import type { SkillRegistryRef, ToolContext } from '../../../types/tool/index.js'
import { SkillTool } from '../skill.js'

/**
 * A skill the model loads takes its arguments the way a command file does: a
 * placeholder in the body is filled in (no shell host is needed for that), and a
 * body with none gets them as the `Arguments:` line the load always carried.
 */

function contextFor(body: string): ToolContext {
	const skills: SkillRegistryRef = {
		names: () => ['pick'],
		async load(name) {
			if (name !== 'pick') return undefined
			return { skill: { metadata: { name: 'pick', description: 'pick one' }, body } }
		},
	}
	return {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as SessionId,
		turnId: '651d7ad7-a79e-4783-85bb-5bcd9da09f20' as TurnId,
		workingDirectory: '/tmp',
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		skills,
	}
}

describe('a skill the model loads takes its arguments', () => {
	it('fills $ARGUMENTS and the numbered words into the body without repeating them', async () => {
		const result = await SkillTool.execute(
			{ name: 'pick', args: '"my file.ts" 3' },
			contextFor('Open $0 at line $1 ($ARGUMENTS).'),
		)
		expect(result.success).toBe(true)
		expect(result.output).toContain('Open my file.ts at line 3 ("my file.ts" 3).')
		expect(result.output).not.toContain('Arguments:')
	})

	it('keeps the Arguments line when the body has no placeholder for them', async () => {
		const result = await SkillTool.execute(
			{ name: 'pick', args: 'the docs' },
			contextFor('Do the thing.'),
		)
		expect(result.output).toContain('Arguments: the docs')
		expect(result.output).toContain('Do the thing.')
	})

	it('leaves a numbered placeholder with no word as written, and still shows the arguments', async () => {
		const result = await SkillTool.execute({ name: 'pick', args: 'one' }, contextFor('Use $2.'))
		expect(result.output).toContain('Use $2.')
		expect(result.output).toContain('Arguments: one')
	})

	it('empties $ARGUMENTS when none were given', async () => {
		const result = await SkillTool.execute({ name: 'pick' }, contextFor('Look at [$ARGUMENTS].'))
		expect(result.output).toContain('Look at [].')
	})
})
