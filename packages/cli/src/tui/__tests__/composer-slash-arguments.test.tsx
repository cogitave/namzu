import { expect, it, vi } from 'vitest'

import { Composer } from '../Composer.js'
import { ComposerFrame } from '../ComposerFrame.js'
import type { SlashCommand } from '../slashCommands.js'
import { choiceDisplayWidth } from '../terminal-choice-text.js'
import { type Screen, renderToScreen } from './support/screen.js'

async function press(screen: Screen, key: string) {
	screen.press(key)
	await screen.waitForRender()
}

it('completes, cycles both ways and submits the chosen argument only on Enter', async () => {
	const submit = vi.fn()
	const cycleMode = vi.fn()
	const screen = await renderToScreen(
		<Composer history={[]} onSubmit={submit} onCycleMode={cycleMode} />,
	)
	try {
		await press(screen, '/mcp ')
		await press(screen, '\x1b[Z')
		expect(cycleMode).toHaveBeenCalledOnce()
		expect(screen.viewport().join('\n')).not.toContain('Tab next')
		cycleMode.mockClear()
		await press(screen, '\t')
		expect(screen.viewport().join('\n')).toContain('/mcp tools')
		await press(screen, '\t')
		expect(screen.viewport().join('\n')).toContain('/mcp details')
		await press(screen, '\x1b[Z')
		expect(screen.viewport().join('\n')).toContain('/mcp tools')
		await press(screen, '\x1b[Z')
		expect(screen.viewport().join('\n')).toContain('/mcp resource ')
		expect(cycleMode).not.toHaveBeenCalled()
		expect(submit).not.toHaveBeenCalled()
		await press(screen, '\r')
		expect(submit.mock.calls[0]?.slice(0, 3)).toEqual(['/mcp resource', undefined, 'submit'])
		await press(screen, '\x1b[Z')
		expect(cycleMode).toHaveBeenCalledOnce()
	} finally {
		await screen.unmount()
	}
})

it('completes an option and its value, and leaves an unknown argument as typed', async () => {
	const submit = vi.fn()
	const screen = await renderToScreen(<Composer history={[]} onSubmit={submit} />)
	try {
		await press(screen, '/memory add --t')
		await press(screen, '\t')
		expect(screen.viewport().join('\n')).toContain('/memory add --type ')
		await press(screen, 'p')
		await press(screen, '\t')
		expect(screen.viewport().join('\n')).toContain('/memory add --type project ')
		await press(screen, '\x1b[27u')
		expect(screen.viewport().join('\n')).not.toContain('Tab next')
		await press(screen, 'custom text')
		await press(screen, '\t')
		// No match: Tab keeps its existing meaning and queues the text exactly as typed.
		expect(submit.mock.calls).toHaveLength(1)
		expect(submit.mock.calls[0]?.slice(0, 3)).toEqual([
			'/memory add --type project custom text',
			undefined,
			'queue',
		])
	} finally {
		await screen.unmount()
	}
})

it('uses model IDs supplied by the active provider and drops a result after the draft changes', async () => {
	let resolveModels!: (models: readonly string[]) => void
	const pending = new Promise<readonly string[]>((resolve) => {
		resolveModels = resolve
	})
	const load = vi.fn().mockResolvedValueOnce(['small', 'large']).mockReturnValueOnce(pending)
	const screen = await renderToScreen(
		<Composer history={[]} onSubmit={() => {}} loadModelArguments={load} />,
	)
	try {
		await press(screen, '/model ')
		await press(screen, '\t')
		expect(screen.viewport().join('\n')).toContain('/model small')
		await press(screen, '\t')
		expect(screen.viewport().join('\n')).toContain('/model large')
		await press(screen, '\x15')
		await press(screen, '/model l')
		await press(screen, '\t')
		await press(screen, 'ocal')
		expect(load.mock.calls[1]?.[0].aborted).toBe(true)
		resolveModels(['large'])
		await screen.waitForRender()
		expect(screen.viewport().join('\n')).toContain('/model local')
	} finally {
		resolveModels([])
		await screen.unmount()
	}
})

it.each([40, 112])('aligns command and argument rows at %i cells', async (cols) => {
	const values = ['İzmir', '🌟星界', `東京-${'界🌟'.repeat(32)}`]
	const commands: SlashCommand[] = values.slice(0, 2).map((name) => ({
		name: `choose ${name}`,
		description: 'description',
		action: () => ({ kind: 'none' }),
	}))
	commands.push({
		name: 'select',
		description: 'Pick an item.',
		argumentSpec: { choices: values },
		action: () => ({ kind: 'none' }),
	})
	const screen = await renderToScreen(
		<ComposerFrame focus columns={cols}>
			<Composer history={[]} onSubmit={() => {}} builtins={commands} />
		</ComposerFrame>,
		{ cols, rows: 24 },
	)
	try {
		await press(screen, '/choose ')
		const descriptions = screen.viewport().filter((line) => line.includes('description'))
		expect(descriptions).toHaveLength(2)
		const column = (line: string, field: string) =>
			choiceDisplayWidth(line.slice(0, line.indexOf(field)))
		const [first, second] = descriptions
		if (first === undefined || second === undefined) throw new Error('Missing command rows')
		expect(column(first, 'description')).toBe(column(second, 'description'))
		expect(column(second, 'description') - column(second, '/choose')).toBe(
			choiceDisplayWidth('/choose 🌟星界') + 1,
		)
		await press(screen, '\x15')
		await press(screen, '/select ')
		await press(screen, '\t')
		const rows = screen.viewport()
		const selected = rows.find((line) => line.includes('› İzmir'))
		const emoji = rows.find((line) => line.trimStart().startsWith('🌟星界'))
		const wide = rows.find((line) => line.trimStart().startsWith('東京-'))
		expect(selected).toBeDefined()
		expect(emoji).toBeDefined()
		expect(wide).toBeDefined()
		expect(column(selected ?? '', 'İzmir')).toBe(column(emoji ?? '', '🌟星界'))
		expect(column(emoji ?? '', '🌟星界')).toBe(column(wide ?? '', '東京-'))
		expect(choiceDisplayWidth(wide ?? '')).toBeLessThanOrEqual(cols)
		expect(wide).toContain('…')
	} finally {
		await screen.unmount()
	}
})
