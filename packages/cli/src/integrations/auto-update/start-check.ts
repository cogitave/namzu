/**
 * Check that an updated copy can load its session code and start a child in a PTY
 * when a terminal binding is installed. `namzu --start-check` runs it.
 */

import {
	type HostPtyLoader,
	buildPtyEnv,
	hostPtyInstalled,
	loadHostPty,
} from '../../terminal/pty.js'

export const START_CHECK_FLAG = '--start-check'

export interface StartCheckDeps {
	/** Load the terminal interface and the runtime it runs on. */
	readonly loadSession: () => Promise<void>
	/** Whether the optional terminal-session module is installed next to this copy. */
	readonly ptyInstalled: () => boolean
	/** Load the same binding that interactive terminals use. */
	readonly loadPty: HostPtyLoader
	readonly write: (text: string) => void
}

const productionDeps: StartCheckDeps = {
	loadSession: async () => {
		await import('../../tui/index.js')
		await import('../../cli-runtime.js')
	},
	ptyInstalled: hostPtyInstalled,
	loadPty: loadHostPty,
	write: (text) => void process.stdout.write(text),
}

/** Exit code: 0 when the session loads and any installed PTY works (and `ok` is printed), 1 otherwise. */
export async function runStartCheck(deps: StartCheckDeps = productionDeps): Promise<number> {
	try {
		await deps.loadSession()
	} catch (error) {
		deps.write(`start check failed: ${error instanceof Error ? error.message : String(error)}\n`)
		return 1
	}
	if (deps.ptyInstalled()) {
		try {
			const binding = await deps.loadPty()
			const child = binding.spawn(process.execPath, ['-e', 'process.exit(0)'], {
				name: 'xterm-256color',
				cols: 80,
				rows: 24,
				cwd: process.cwd(),
				env: buildPtyEnv(process.env, {
					ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? null,
				}),
			})
			const { exitCode, signal } = await new Promise<{ exitCode: number; signal?: number }>(
				(resolve) => child.onExit(resolve),
			)
			if (exitCode !== 0 || signal) {
				throw new Error(
					`test process exited with code ${exitCode}${signal ? ` (signal ${signal})` : ''}`,
				)
			}
		} catch (error) {
			deps.write(
				`start check failed: the terminal-session check failed (${error instanceof Error ? error.message : String(error)})\n`,
			)
			return 1
		}
	}
	deps.write('ok\n')
	return 0
}
