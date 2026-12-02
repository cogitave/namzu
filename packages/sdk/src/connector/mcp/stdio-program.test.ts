import { describe, expect, it } from 'vitest'
import { resolveStdioProgram } from './stdio-program.js'

const dir = '/app/resources/toolchain'
const bundled = { NAMZU_TOOLCHAIN_DIR: dir, NAMZU_TOOLCHAIN_NODE: 'bundled' }
const system = { NAMZU_TOOLCHAIN_DIR: dir, NAMZU_TOOLCHAIN_NODE: 'system' }
const app = { execPath: '/app/Namzu', electron: true }

describe('resolveStdioProgram', () => {
	it('leaves every command alone when no toolchain is declared', () => {
		expect(resolveStdioProgram('npx', ['-y', 'x'], { source: {}, platform: 'win32' })).toEqual({
			command: 'npx',
			args: ['-y', 'x'],
			env: {},
		})
	})

	it('leaves other programs alone, and a path to a program', () => {
		for (const command of ['python', 'uvx', '/usr/bin/node', 'C:\\n\\node.exe'])
			expect(resolveStdioProgram(command, ['a'], { source: bundled, ...app }).command).toBe(command)
	})

	it('runs node, npx and npm on the app when the app chose its own Node', () => {
		expect(resolveStdioProgram('node', ['s.js'], { source: bundled, ...app })).toEqual({
			command: '/app/Namzu',
			args: ['s.js'],
			env: { ELECTRON_RUN_AS_NODE: '1' },
		})
		expect(
			resolveStdioProgram('npx', ['-y', 'x'], { source: bundled, ...app, platform: 'linux' }),
		).toEqual({
			command: '/app/Namzu',
			args: [`${dir}/npm/bin/npx-cli.js`, '-y', 'x'],
			env: { ELECTRON_RUN_AS_NODE: '1' },
		})
		expect(resolveStdioProgram('npm', ['view'], { source: bundled, ...app }).args[0]).toMatch(
			/npm-cli\.js$/,
		)
	})

	it('does not set ELECTRON_RUN_AS_NODE when the engine runs on a plain Node', () => {
		expect(
			resolveStdioProgram('node', [], { source: bundled, execPath: '/n/node', electron: false })
				.env,
		).toEqual({})
	})

	it('reads the Windows spellings', () => {
		expect(resolveStdioProgram('NPX.CMD', ['x'], { source: bundled, ...app }).args[0]).toMatch(
			/npx-cli\.js$/,
		)
		expect(resolveStdioProgram('node.exe', [], { source: bundled, ...app }).command).toBe(
			'/app/Namzu',
		)
	})

	it('keeps the machine Node, and on Windows runs the pinned npm on it', () => {
		expect(resolveStdioProgram('node', ['s.js'], { source: system, platform: 'win32' })).toEqual({
			command: 'node',
			args: ['s.js'],
			env: {},
		})
		expect(resolveStdioProgram('npx', ['x'], { source: system, platform: 'linux' }).command).toBe(
			'npx',
		)
		expect(resolveStdioProgram('npx', ['x'], { source: system, platform: 'win32' })).toEqual({
			command: 'node',
			args: [`${dir}/npm/bin/npx-cli.js`, 'x'],
			env: {},
		})
	})
})
