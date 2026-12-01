import { describe, expect, it, vi } from 'vitest'
import {
	AGENTS_HELP,
	type WorkspacesDeps,
	agentsCommand,
	runWorkspaces,
	workspacesCommand,
} from '../workspaces.js'

function deps(over: Partial<WorkspacesDeps> = {}) {
	const errors: string[] = []
	const runPlain = vi.fn(async () => 7)
	const value: WorkspacesDeps = {
		stdin: { isTTY: true } as NodeJS.ReadStream,
		stdout: { isTTY: true } as NodeJS.WriteStream,
		stderr: { write: (text: string) => void errors.push(text) },
		env: {},
		cwd: '/work',
		entry: '/dist/bin.js',
		loadPty: async () => {
			throw new Error('the terminal component failed to load\nmore detail')
		},
		runPlain,
		...over,
	}
	return { value, errors, runPlain }
}

describe('namzu workspaces', () => {
	it('needs an interactive terminal', async () => {
		const d = deps({ stdout: { isTTY: false } as NodeJS.WriteStream })
		expect(await runWorkspaces([], undefined, d.value)).toBe(1)
		expect(d.errors.join('')).toContain('interactive terminal')
		expect(d.runPlain).not.toHaveBeenCalled()
	})

	it('falls back to one plain session with a one-line reason when no pseudo-terminal is available', async () => {
		const d = deps()
		expect(await runWorkspaces(['--model', 'x'], undefined, d.value)).toBe(7)
		expect(d.errors.join('')).toBe(
			'Workspaces needs a terminal component that is not available here (the terminal component failed to load). Starting a single session instead. Run "namzu doctor" to see how to get it.\n',
		)
		expect(d.runPlain).toHaveBeenCalledWith(process.execPath, ['/dist/bin.js', '--model', 'x'])
	})
})

describe('namzu agents', () => {
	it('is its own command with its own help, and namzu workspaces stays beside it', () => {
		expect(agentsCommand.name).toBe('agents')
		expect(workspacesCommand.name).toBe('workspaces')
		expect(agentsCommand.help).toBe(AGENTS_HELP)
		expect(AGENTS_HELP).toContain('ctrl+b p')
		expect(AGENTS_HELP).toContain('tui.workspacesScreen')
		expect(workspacesCommand.help).toContain('namzu agents --help')
	})
})
