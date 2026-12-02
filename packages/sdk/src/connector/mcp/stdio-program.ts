import { join } from 'node:path'

/**
 * The folder of an installed Desktop's own tools (`<resources>/toolchain`), named by the app when it
 * starts the engine. Absent means the engine runs on whatever the machine has.
 */
export const TOOLCHAIN_DIR_ENV = 'NAMZU_TOOLCHAIN_DIR'
/** `bundled` when tool servers must run on the app's own Node, `system` when the machine's Node is used. */
export const TOOLCHAIN_NODE_ENV = 'NAMZU_TOOLCHAIN_NODE'

export interface StdioProgram {
	command: string
	args: string[]
	/** Variables the program needs beyond the server's own environment. */
	env: Record<string, string>
}

export interface StdioProgramContext {
	platform?: NodeJS.Platform
	/** Where the toolchain variables are read from; the engine's own environment by default. */
	source?: NodeJS.ProcessEnv
	/** The program running the engine, which is the app's own executable under Desktop. */
	execPath?: string
	/** True when `execPath` is an Electron executable that needs ELECTRON_RUN_AS_NODE to behave as Node. */
	electron?: boolean
}

const WINDOWS_SPELLING = /\.(exe|cmd|bat)$/i

/** `node`, `npx` or `npm` out of a command as written (`npx`, `NPX.CMD`), or undefined for any other program. */
function toolName(command: string): 'node' | 'npx' | 'npm' | undefined {
	if (/[\\/]/.test(command)) return undefined
	const name = command.replace(WINDOWS_SPELLING, '').toLowerCase()
	return name === 'node' || name === 'npx' || name === 'npm' ? name : undefined
}

/**
 * What to start for a tool server's command.
 *
 * A server is usually written as `npx -y some-server` or `node server.js`. On a machine with no Node
 * that fails to start, and on Windows `npx` and `npm` are `.cmd` files that `spawn` cannot start
 * without a shell even when Node is installed. When the app declares a toolchain, those three names
 * are started as the app's own Node running its pinned npm; every other command is returned as given.
 * The machine's own Node is kept for `node` when the app says it chose it, and on Windows `npx` and
 * `npm` still run the pinned npm, on that Node.
 */
export function resolveStdioProgram(
	command: string,
	args: readonly string[],
	context: StdioProgramContext = {},
): StdioProgram {
	const source = context.source ?? process.env
	const platform = context.platform ?? process.platform
	const dir = source[TOOLCHAIN_DIR_ENV]
	const unchanged: StdioProgram = { command, args: [...args], env: {} }
	const name = toolName(command)
	if (!dir || !name) return unchanged
	const bundled = source[TOOLCHAIN_NODE_ENV] === 'bundled'
	const cli = (file: string) => join(dir, 'npm', 'bin', file)
	if (!bundled && !(platform === 'win32' && name !== 'node')) return unchanged
	const node = bundled ? (context.execPath ?? process.execPath) : 'node'
	const env: Record<string, string> =
		bundled && (context.electron ?? Boolean(process.versions.electron))
			? { ELECTRON_RUN_AS_NODE: '1' }
			: {}
	if (name === 'node') return { command: node, args: [...args], env }
	return { command: node, args: [cli(name === 'npx' ? 'npx-cli.js' : 'npm-cli.js'), ...args], env }
}
