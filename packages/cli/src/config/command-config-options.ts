import type { CommandContext } from '../commands/types.js'
import type { LoadConfigOptions } from './load.js'

const selections = new WeakMap<CommandContext, LoadConfigOptions>()

export function bindCommandConfigOptions<T extends CommandContext>(
	context: T,
	options: LoadConfigOptions,
): T {
	selections.set(context, options)
	return context
}

export function commandConfigOptions(context: CommandContext): LoadConfigOptions {
	return selections.get(context) ?? { profile: context.selectedProfile }
}
