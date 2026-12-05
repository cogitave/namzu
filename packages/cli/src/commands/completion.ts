import type { Command } from 'commander'
import { flagNames } from './action-help.js'
import { resolveCommandDefinition } from './registry.js'

const SHELLS = ['bash', 'zsh', 'fish', 'powershell'] as const
export type CompletionShell = (typeof SHELLS)[number]

const INSTALL = [
	'Bash:       eval "$(namzu completion bash)"',
	'Zsh:        autoload -Uz compinit && compinit && source <(namzu completion zsh)',
	'Fish:       mkdir -p ~/.config/fish/completions && namzu completion fish > ~/.config/fish/completions/namzu.fish',
	'PowerShell: namzu completion powershell | Out-String | Invoke-Expression',
	'',
	'For future sessions, put the Bash, Zsh or PowerShell line in your shell profile.',
	'For faster Bash startup, save the script once and source the saved file.',
	'Fish loads the saved file automatically.',
].join('\n')

interface CompletionNode {
	readonly words: Set<string>
	readonly flags: Set<string>
	readonly required: Set<string>
}

function isShell(value: string): value is CompletionShell {
	return SHELLS.some((shell) => shell === value)
}

function defaultShell(value: string | undefined): CompletionShell {
	const name = value
		?.split(/[/\\]/)
		.at(-1)
		?.toLowerCase()
		.replace(/\.exe$/, '')
	if (name === 'pwsh') return 'powershell'
	return name && isShell(name) ? name : 'bash'
}

export function registerCompletion(program: Command): Command {
	return program
		.command('completion')
		.description('Print a shell completion script')
		.argument('[shell]', `${SHELLS.join(', ')} (defaults to SHELL or bash)`)
		.addHelpText('after', `\nInstall in your shell\n\n${INSTALL}`)
		.action(async (requested: string | undefined, _options, command: Command) => {
			const shell = requested ?? defaultShell(process.env.SHELL)
			if (!isShell(shell)) {
				command.error(`Unknown shell '${shell}'. Choose ${SHELLS.join(', ')}.`, {
					exitCode: 64,
					code: 'commander.invalidArgument',
				})
			}
			command.configureOutput().writeOut?.(await completionScript(program, shell))
		})
}

/** Read flags from the option rows and usage lines of free-form command help. */
function legacyFlagSpecs(help: string, command: string, hasActions: boolean): string[] {
	const specs: string[] = []
	const usage = `namzu ${command} `
	for (const line of help.split('\n')) {
		const entry = line.trimStart()
		if (line !== entry && /^--?\w/.test(entry)) {
			specs.push(entry.split(/ {2,}/, 1)[0] ?? '')
		} else if (!hasActions) {
			const synopsis = entry.replace(/^Usage:\s+/, '')
			if (synopsis.startsWith(usage)) {
				const operands = synopsis.slice(usage.length).split(' -- ', 1)[0] ?? ''
				specs.push(operands.replaceAll('[', ' '))
			}
		}
	}
	return specs
}

async function completionScript(program: Command, shell: CompletionShell): Promise<string> {
	const nodes = new Map<string, CompletionNode>()
	const node = (path: string): CompletionNode => {
		const existing = nodes.get(path)
		if (existing) return existing
		const created = {
			words: new Set<string>(),
			flags: new Set<string>(),
			required: new Set<string>(),
		}
		nodes.set(path, created)
		return created
	}
	const addFlags = (at: CompletionNode, specs: readonly string[]) => {
		for (const spec of specs) {
			for (const name of flagNames(spec)) at.flags.add(name)
			// A help row can group aliases. A usage line can contain several options.
			for (const [, flags] of spec.matchAll(
				/(--?[A-Za-z][\w-]*(?:\s*[,|]\s*--?[A-Za-z][\w-]*)*)\s+<[^>]+>/g,
			)) {
				for (const name of flagNames(flags)) at.required.add(name)
			}
		}
	}
	const visit = async (command: Command, path: string) => {
		const at = node(path)
		const help = command.createHelp()
		addFlags(
			at,
			help.visibleOptions(command).map((option) => option.flags),
		)
		const def = await resolveCommandDefinition(command)
		if (def?.passThrough) addFlags(at, ['-h, --help'])
		if (def?.help !== undefined) {
			addFlags(at, legacyFlagSpecs(def.help, def.name, def.actions !== undefined))
		}
		for (const action of def?.actions ?? []) {
			let prefix = path
			for (const word of action.path) {
				node(prefix).words.add(word)
				prefix = `${prefix} ${word}`
				addFlags(node(prefix), ['-h, --help'])
			}
			addFlags(node(prefix), action.flags?.map((flag) => flag.flag) ?? [])
		}
		for (const child of help.visibleCommands(command)) {
			const name = child.name()
			at.words.add(name)
			await visit(child, path === '' ? name : `${path} ${name}`)
		}
	}
	await visit(program, '')
	for (const shellName of SHELLS) node('completion').words.add(shellName)
	const required = program.options
		.filter((option) => option.required)
		.flatMap((option) => flagNames(option.flags))
	const { renderCompletion } = await import('./completion-shells.js')
	return renderCompletion(shell, nodes, required)
}
