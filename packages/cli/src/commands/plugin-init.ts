/**
 * `namzu plugin init <name>`: write a small plugin that `namzu plugin validate`
 * accepts, in a new folder named after it. It never writes into a folder that
 * already exists and runs nothing.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { EXIT_FAIL, EXIT_OK, EXIT_USAGE } from '../exit-codes.js'

export const PLUGIN_INIT_HELP = [
	'Usage: namzu plugin init <name> [--description <text>] [--dir <folder>]',
	'',
	'Write a new plugin folder <name> (inside --dir, default the current folder) with a',
	'plugin.json, one example skill and a README. The name is lowercase letters, digits and',
	'dashes. An existing folder of that name is refused, never written into. Check the',
	'result with `namzu plugin validate <name>`.',
].join('\n')

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/

export interface PluginInitDeps {
	readonly cwd: () => string
	readonly out: (text: string) => void
	readonly err: (text: string) => void
}

export function pluginScaffold(name: string, description: string): Record<string, string> {
	return {
		'plugin.json': `${JSON.stringify(
			{ name, version: '0.1.0', description, skills: ['skills/hello'] },
			null,
			2,
		)}\n`,
		'skills/hello/SKILL.md': [
			'---',
			'name: hello',
			'description: Greet the person and say which plugin this came from.',
			'---',
			`Greet the person and tell them this skill comes from the ${name} plugin.`,
			'',
		].join('\n'),
		'README.md': [
			`# ${name}`,
			'',
			description,
			'',
			'## Check it',
			'',
			'```',
			'namzu plugin validate .',
			'```',
			'',
			'## Parts',
			'',
			'- `plugin.json`: name, version and the parts the plugin carries.',
			'- `skills/hello/SKILL.md`: an example skill; rename or replace it.',
			'',
		].join('\n'),
	}
}

export function runPluginInit(rawArgs: readonly string[], deps: PluginInitDeps): number {
	let description: string | undefined
	let base: string | undefined
	const positional: string[] = []
	for (let i = 0; i < rawArgs.length; i++) {
		const arg = rawArgs[i] as string
		if (arg === '--description' || arg === '--dir') {
			const value = rawArgs[++i]
			if (value === undefined || value === '') {
				deps.err(`${arg} needs a value\n`)
				return EXIT_USAGE
			}
			if (arg === '--dir') base = value
			else description = value
		} else if (arg.startsWith('-')) {
			deps.err(`unknown plugin init option: ${arg}\n`)
			return EXIT_USAGE
		} else positional.push(arg)
	}
	if (positional.length !== 1) {
		deps.err('usage: namzu plugin init <name> [--description <text>] [--dir <folder>]\n')
		return EXIT_USAGE
	}
	const name = positional[0] as string
	if (!NAME_PATTERN.test(name)) {
		deps.err(
			'a plugin name is lowercase letters, digits and dashes, and starts with a letter or digit.\n',
		)
		return EXIT_USAGE
	}
	const target = join(resolve(deps.cwd(), base ?? '.'), name)
	if (existsSync(target)) {
		deps.err(
			`${target} already exists; nothing was written. Pick another name or remove it first.\n`,
		)
		return EXIT_FAIL
	}
	const files = pluginScaffold(name, description ?? `The ${name} plugin.`)
	try {
		for (const [rel, text] of Object.entries(files)) {
			const file = join(target, rel)
			mkdirSync(join(file, '..'), { recursive: true })
			writeFileSync(file, text, { flag: 'wx' })
		}
	} catch (error) {
		deps.err(
			`could not write ${target}: ${error instanceof Error ? error.message : String(error)}\n`,
		)
		return EXIT_FAIL
	}
	deps.out(`Created ${target}\nCheck it with: namzu plugin validate ${target}\n`)
	return EXIT_OK
}
