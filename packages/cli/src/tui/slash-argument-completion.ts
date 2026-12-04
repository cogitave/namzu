export interface SlashArgumentContext {
	readonly models?: readonly string[]
	readonly efforts?: readonly string[]
	readonly skills?: readonly string[]
	readonly servers?: readonly string[]
	readonly commands?: readonly string[]
}

type Choices = 'models' | readonly string[] | ((context: SlashArgumentContext) => readonly string[])

interface OptionSpec {
	/** An empty array accepts a value without offering completions. */
	readonly values?: readonly string[]
	readonly equals?: boolean
}

export interface SlashArgumentSpec {
	readonly choices?: Choices
	readonly after?: Readonly<Record<string, SlashArgumentSpec>>
	readonly options?: Readonly<Record<string, OptionSpec>>
	/** The next argument after a word without a dedicated branch. */
	readonly next?: SlashArgumentSpec
}

interface CommandSpec {
	readonly name: string
	readonly argumentSpec?: SlashArgumentSpec
	readonly discoverable?: false
}

interface ChoiceMatches {
	readonly choices: readonly string[]
	readonly source?: 'models'
}

export interface ArgumentMatches extends ChoiceMatches {
	readonly start: number
	readonly end: number
}

function positionalChoices(
	spec: SlashArgumentSpec | undefined,
	context: SlashArgumentContext,
): readonly string[] | undefined {
	const choices = spec?.choices
	if (choices === 'models') return context.models ?? []
	return typeof choices === 'function' ? choices(context) : choices
}

function choicesFor(
	initialSpec: SlashArgumentSpec | undefined,
	words: readonly string[],
	prefix: string,
	context: SlashArgumentContext,
): ChoiceMatches {
	let spec = initialSpec
	let pending: OptionSpec | undefined
	const used = new Set<string>()
	for (const word of words) {
		if (pending) {
			pending = undefined
			continue
		}
		const [name = '', inline] = word.split('=', 2)
		const option = Object.hasOwn(spec?.options ?? {}, name) ? spec?.options?.[name] : undefined
		if (option && (inline === undefined || option.equals)) {
			used.add(name)
			if (inline === undefined && option.values) pending = option
			continue
		}
		const choices = positionalChoices(spec, context)
		const next = Object.hasOwn(spec?.after ?? {}, word)
			? spec?.after?.[word]
			: !choices || choices.includes(word)
				? spec?.next
				: undefined
		if (next?.options !== spec?.options) used.clear()
		spec = next
	}

	if (pending) return { choices: pending.values ?? [] }
	const options = Object.entries(spec?.options ?? {}).filter(([name]) => !used.has(name))
	const equalsAt = prefix.indexOf('=')
	if (equalsAt >= 0) {
		const option = options.find(([name]) => name === prefix.slice(0, equalsAt))?.[1]
		if (option?.equals) {
			return {
				choices: (option.values ?? []).map((value) => prefix.slice(0, equalsAt + 1) + value),
			}
		}
	}
	const choices = positionalChoices(spec, context)
	return {
		choices: [...(choices ?? []), ...options.map(([name]) => name)],
		...(spec?.choices === 'models' ? { source: 'models' } : {}),
	}
}

/** Find the token at the cursor, including the suffix to replace. Offsets are UTF-16 indices. */
export function matchSlashArguments(
	draft: string,
	cursor: number,
	commands: readonly CommandSpec[],
	context: SlashArgumentContext = {},
): ArgumentMatches | undefined {
	if (/[\r\n]/u.test(draft)) return
	const head = /^\/([^\s]+)\s/u.exec(draft)
	if (!head || cursor < head[0].length) return
	const name = head[1] ?? ''
	const words = draft.slice(head[0].length, cursor)
	const prefix = /\S*$/u.exec(words)?.[0] ?? ''
	const start = cursor - prefix.length
	const end = cursor + (/^\S*/u.exec(draft.slice(cursor))?.[0].length ?? 0)
	const completed = words.slice(0, words.length - prefix.length).match(/\S+/gu) ?? []
	const command = commands.find((item) => item.name === name)
	const keywordCommands = commands.filter(
		(item) => item.discoverable !== false && item.name.startsWith(`${name} `),
	)
	const keyword = keywordCommands.find((item) => item.name === `${name} ${completed[0]}`)
	const spec = keyword ? keyword.argumentSpec : command?.argumentSpec
	if (!command && keywordCommands.length === 0) return
	const keywords =
		completed.length === 0 ? keywordCommands.map((item) => item.name.slice(name.length + 1)) : []
	const matches = choicesFor(spec, keyword ? completed.slice(1) : completed, prefix, context)
	const needle = prefix.toLowerCase()
	return {
		...matches,
		start,
		end,
		choices: [...new Set([...keywords, ...matches.choices])].filter((choice) =>
			choice.toLowerCase().startsWith(needle),
		),
	}
}
