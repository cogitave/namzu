import { expect, it } from 'vitest'
import { ShellOutputWindow } from './shell-output-window.js'

it('keeps 200 recent lines per stream and counts discarded lines', () => {
	const window = new ShellOutputWindow()
	const first = window.append(
		'stdout',
		Array.from({ length: 205 }, (_, i) => `line ${i}\n`).join(''),
	)
	const second = window.append('stderr', '\u001b[31merror\u001b[0m\r\n')
	expect(second.sequence).toBe(first.sequence + 1)
	expect(second.stdout).toEqual(first.stdout)
	expect(second.stdout.omitted).toBe(5)
	expect(second.stdout.lines).toHaveLength(200)
	expect(second.stdout.lines[0]).toBe('line 5')
	expect(second.stderr).toEqual({ lines: ['error'], omitted: 0 })
})

it('counts UTF-8 bytes and keeps completed Unicode characters across writes', () => {
	const window = new ShellOutputWindow()
	const line = 'ğ界😀'.repeat(1000)
	window.append('stdout', `${line}\n`.repeat(4))
	window.append('stdout', '\ud83d')
	const output = window.append('stdout', '\ude00\n').stdout
	expect(output.omitted).toBe(1)
	expect(output.lines).toEqual([line, line, line, '😀'])
	expect(Buffer.byteLength(output.lines.join('\n'))).toBeLessThanOrEqual(32 * 1024)
})
