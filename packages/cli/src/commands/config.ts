import { createInterface } from 'node:readline'
import { commandConfigOptions } from '../config/command-config-options.js'
import { loadConfigWithProvenance } from '../config/load.js'

import { stringify as yamlStringify } from 'yaml'

import {
	SETTING_SECTIONS,
	findSetting,
	isSettingSection,
	listSettings,
	planSettingChange,
	readSettingRow,
	renderSetting,
	renderSettingList,
	rowData,
	unknownSettingMessage,
} from '../config/setting-cli.js'
import { userConfigPath } from '../config/user-config.js'
import { EXIT_FAIL, EXIT_USAGE } from '../exit-codes.js'
import type { FormatName } from '../output/formatter.js'
import { CONFIG_ACTIONS } from './actions/small.js'
import type { CommandDef } from './types.js'

/** A usage mistake exits 64 as in the other commands; a refused or failed change exits 1. */
const EXIT_REFUSED = EXIT_FAIL
const EXIT_USAGE_CONFIG = EXIT_USAGE

const HELP = [
	'Usage:',
	'  namzu config list [--section <name>] [--json]',
	'  namzu config get <key> [--json]',
	'  namzu config set <key> <value> [--yes]',
	'  namzu config unset <key> [--yes]',
	'',
	'Read and change the settings Desktop shows, in your user config file. Desktop and this',
	'command use one description of each setting, so the same value is accepted or refused',
	'with the same words in both. Only the user file is written, never a project file.',
	'',
	'A value is read by what the setting is: on/off, a number (a time takes 5m or 90s, a size',
	'takes 200k or 1m), one of its choices by value or plain name, a comma list, text, or JSON.',
	'A setting that widens what runs asks first; without a terminal it is refused unless you',
	'pass --yes.',
	'',
	`Sections: ${SETTING_SECTIONS.join(', ')}`,
	'',
	'Options:',
	'  --section <name>  List one section only',
	'  --json            Print data instead of text',
	'  --yes, -y         Answer the question a risky change asks',
	'',
	'Exit codes: 0 done, 1 refused or failed, 2 usage.',
].join('\n')

interface Parsed {
	readonly positional: string[]
	readonly json: boolean
	readonly yes: boolean
	readonly section?: string
	readonly error?: string
}

export function parseConfigArgs(rawArgs: readonly string[]): Parsed {
	const positional: string[] = []
	let json = false
	let yes = false
	let section: string | undefined
	for (let index = 0; index < rawArgs.length; index++) {
		const arg = rawArgs[index] as string
		if (arg === '--') {
			positional.push(...rawArgs.slice(index + 1))
			break
		}
		if (arg === '--json') json = true
		else if (arg === '--yes' || arg === '-y') yes = true
		else if (arg === '--section') {
			const next = rawArgs[index + 1]
			if (next === undefined || next.startsWith('--'))
				return { positional, json, yes, error: '--section needs a section name' }
			section = next
			index++
		} else if (arg.startsWith('--section=')) section = arg.slice('--section='.length)
		else if (arg.startsWith('--')) return { positional, json, yes, error: `unknown option: ${arg}` }
		else positional.push(arg)
	}
	return { positional, json, yes, ...(section !== undefined ? { section } : {}) }
}

function say(text: string): void {
	process.stdout.write(`${text}\n`)
}

/**
 * One result in the shape the person asked for: the global `--format json` or
 * `yaml`, or this command's own `--json`, print `data`; text prints `text`.
 */
function emit(format: FormatName, asJson: boolean, data: unknown, text: string): void {
	if (asJson || format === 'json') say(JSON.stringify(data))
	else if (format === 'yaml') say(yamlStringify(data).trimEnd())
	else say(text)
}

function complain(text: string): void {
	process.stderr.write(`${text}\n`)
}

function askYesNo(question: string): Promise<boolean> {
	return new Promise((resolve) => {
		const rl = createInterface({ input: process.stdin, output: process.stderr })
		rl.question(`${question} [y/N] `, (answer) => {
			rl.close()
			resolve(/^y(es)?$/i.test(answer.trim()))
		})
	})
}

/** A value that a shell would split or expand is single-quoted, so the hint can be pasted. */
export function shellWord(text: string): string {
	return /^[A-Za-z0-9._-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`
}

async function change(
	key: string,
	text: string | undefined,
	yes: boolean,
	format: FormatName,
): Promise<number> {
	const plan = planSettingChange(key, text)
	if (!plan.ok) {
		complain(plan.error)
		return EXIT_REFUSED
	}
	if (plan.confirm && !yes) {
		if (process.stdin.isTTY && process.stderr.isTTY) {
			if (!(await askYesNo(plan.confirm))) {
				complain('Not changed.')
				return EXIT_REFUSED
			}
		} else {
			complain(plan.confirm)
			complain(
				`Not changed. There is no terminal to ask on; to make this change, run it again with --yes: namzu config ${text === undefined ? 'unset' : 'set'} ${key}${text === undefined ? '' : ` ${shellWord(text)}`} --yes`,
			)
			return EXIT_REFUSED
		}
	}
	try {
		const message = plan.apply()
		emit(format, false, { message }, message)
	} catch (error) {
		complain((error as Error).message)
		return EXIT_REFUSED
	}
	return 0
}

export const configCommand: CommandDef = {
	name: 'config',
	description: 'List, read and change the settings Desktop shows, in your user config file',
	passThrough: true,
	help: HELP,
	actions: CONFIG_ACTIONS,
	handler: async ({ rawArgs, ctx }) => {
		const format: FormatName = ctx.formatter?.name ?? 'text'
		const flags = parseConfigArgs(rawArgs)
		const usage = (message: string): number => {
			complain(`${message}\nRun namzu config --help for usage.`)
			return EXIT_USAGE_CONFIG
		}
		if (flags.error) return usage(flags.error)
		const [action, ...rest] = flags.positional
		if (ctx.selectedProfile !== undefined && (action === 'set' || action === 'unset'))
			return usage(
				'Config writes do not accept --profile. Edit profiles.<name> in the file that declares it.',
			)
		const readOptions = () =>
			ctx.selectedProfile === undefined
				? {}
				: {
						resolvedProfile: loadConfigWithProvenance(commandConfigOptions(ctx)),
					}
		try {
			switch (action) {
				case 'list': {
					if (rest.length > 0) return usage('namzu config list takes no arguments')
					if (flags.section !== undefined && !isSettingSection(flags.section))
						return usage(`unknown section ${flags.section}; one of ${SETTING_SECTIONS.join(', ')}`)
					const { file, rows } = listSettings(
						readOptions(),
						flags.section as (typeof SETTING_SECTIONS)[number] | undefined,
					)
					emit(
						format,
						flags.json,
						{ file, settings: rows.map(rowData) },
						renderSettingList(rows, file, { effective: ctx.selectedProfile !== undefined }),
					)
					return 0
				}
				case 'get': {
					if (rest.length !== 1) return usage('namzu config get takes one key')
					const key = rest[0] as string
					if (!findSetting(key)) {
						complain(unknownSettingMessage(key))
						return EXIT_REFUSED
					}
					const row = readSettingRow(key, readOptions())
					emit(
						format,
						flags.json,
						{ file: userConfigPath(), ...rowData(row) },
						renderSetting(row, userConfigPath()),
					)
					return 0
				}
				case 'set': {
					if (rest.length < 2) return usage('namzu config set takes a key and a value')
					const [key, ...words] = rest as [string, ...string[]]
					return await change(key, words.join(' '), flags.yes, format)
				}
				case 'unset': {
					if (rest.length !== 1) return usage('namzu config unset takes one key')
					return await change(rest[0] as string, undefined, flags.yes, format)
				}
				default:
					return usage(
						action === undefined
							? 'namzu config needs list, get, set or unset'
							: `unknown config command: ${action}`,
					)
			}
		} catch (error) {
			complain((error as Error).message)
			return EXIT_REFUSED
		}
	},
}
