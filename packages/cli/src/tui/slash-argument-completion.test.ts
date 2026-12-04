import { describe, expect, it } from 'vitest'
import { PERMISSION_MODE_NAMES } from '../permissions/mode-names.js'
import { matchSlashArguments } from './slash-argument-completion.js'
import { CLI_LOCAL_COMMANDS } from './slashCommands.js'

function choices(draft: string) {
	return matchSlashArguments(draft, draft.length, CLI_LOCAL_COMMANDS, {
		models: ['small', 'small-fast', 'large'],
		servers: ['local'],
		efforts: ['low', 'high'],
	})?.choices
}

describe('registered slash argument specs', () => {
	it('declares a spec for each local command whose help accepts arguments', () => {
		for (const command of CLI_LOCAL_COMMANDS) {
			const acceptsArguments = command.help?.usage.some((line) =>
				line.startsWith(`/${command.name} `),
			)
			if (acceptsArguments) expect(command.argumentSpec, command.name).toBeDefined()
		}
	})

	it('completes keywords and uses live model, server, and effort choices', () => {
		expect(choices('/mcp ')).toEqual([
			'tools',
			'details',
			'prompts',
			'prompt',
			'resources',
			'resource',
		])
		expect(choices('/mcp prompt ')).toEqual(['local'])
		expect(choices('/model small')).toEqual(['small', 'small-fast'])
		expect(choices('/permissions ')).toEqual(expect.arrayContaining([...PERMISSION_MODE_NAMES]))
		expect(choices('/permissions rules ')).toEqual(['allow', 'ask', 'deny'])
		expect(choices('/effort hi')).toEqual(['high'])
		expect(choices('/effort high hypermode o')).toEqual(['on', 'off'])
		expect(choices('/release n')).toEqual(['notes'])
		expect(choices('/release notes ')).toEqual([])
	})

	it('separates option names, values and free text', () => {
		expect(choices('/memory add --t')).toEqual(['--type'])
		expect(choices('/memory add --type p')).toEqual(['project'])
		expect(choices('/memory add --type project ')).toEqual([])
		expect(choices('/memory add --type=p')).toEqual([])
		expect(choices('/memory --user ')).toEqual(['add'])
		expect(choices('/goal set --confirmed-by=')).toEqual([
			'--confirmed-by=record',
			'--confirmed-by=model',
		])
		expect(choices('/goal set --confirmed-by model --')).toEqual(['--token-budget', '--max-rounds'])
		expect(choices('/goal set --token-budget ')).toEqual([])
		expect(choices('/schedule run nightly --s')).toEqual(['--service'])
	})
})

describe('slash argument matching', () => {
	it('identifies the whole token under the cursor and leaves surrounding whitespace and text alone', () => {
		const draft = '/inspect  --value=redwood   tail'
		const commands = [
			{
				name: 'inspect',
				argumentSpec: { options: { '--value': { values: ['red'], equals: true } } },
			},
		]
		expect(matchSlashArguments(draft, '/inspect  --value=r'.length, commands)).toEqual({
			start: '/inspect  '.length,
			end: '/inspect  --value=redwood'.length,
			choices: ['--value=red'],
		})
	})

	it('leaves unknown input unmatched and keeps command names and multiline drafts out of argument completion', () => {
		expect(choices('/mcp unknown')).toEqual([])
		expect(choices('/mcp unknown ')).toEqual([])
		expect(choices('/model custom/id')).toEqual([])
		expect(choices('/model')).toBeUndefined()
		expect(choices('/unknown ')).toBeUndefined()
		expect(choices('/mcp \n')).toBeUndefined()
		expect(choices('ask about /mcp ')).toBeUndefined()
	})
})
