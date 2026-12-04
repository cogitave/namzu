/**
 * A provider whose live model list is slow never leaves the model picker empty: the saved list (or
 * namzu's pick) is shown at once and marked as refreshing, the live list replaces it when it
 * arrives, and a request that fails says so with a way to ask again. No test here waits on a
 * clock: the fake provider answers when the test says so.
 */
import { afterEach, expect, it, vi } from 'vitest'

import type { DetectedProvider } from '../../integrations/providers/index.js'
import type { CachedModelListing } from '../../integrations/providers/model-listing-cache.js'
import { PROVIDER_REGISTRY } from '../../integrations/providers/registry.js'
import { Picker, type PickerProps } from '../Picker.js'
import type { ModelListing } from '../agent.js'
import { type Screen, renderToScreen } from './support/screen.js'

const detected: DetectedProvider[] = [
	{
		entry: PROVIDER_REGISTRY.ollama,
		source: { kind: 'probe', url: 'http://localhost:11434/api/tags' },
		apiKey: '',
		baseUrl: 'http://localhost:11434',
		alternatives: [],
	},
]
const mounted: Screen[] = []
const NEVER = 3_600_000

afterEach(async () => {
	for (const screen of mounted.splice(0)) await screen.unmount()
})

function deferred<T>() {
	let resolve: (value: T) => void = () => {}
	const promise = new Promise<T>((r) => {
		resolve = r
	})
	return { promise, resolve }
}

const live = (...ids: string[]): ModelListing => ({
	kind: 'ok',
	models: ids.map((id) => ({ id, name: `Live ${id}` })),
})
const saved = (at: number, ...ids: string[]): CachedModelListing => ({
	at,
	models: ids.map((id) => ({ id, name: `Saved ${id}` })),
})

async function open(overrides: Partial<PickerProps>) {
	const screen = await renderToScreen(
		<Picker
			detected={detected}
			currentProvider="ollama"
			initialView="models"
			listingPatienceMs={NEVER}
			readCachedListing={async () => undefined}
			onSubmit={vi.fn()}
			onCancel={vi.fn()}
			{...overrides}
		/>,
		{ cols: 110, rows: 18 },
	)
	mounted.push(screen)
	return screen
}

async function shows(screen: Screen, text: string) {
	await vi.waitFor(async () => {
		await screen.waitForRender()
		expect(screen.viewport().join('\n')).toContain(text)
	})
}

it('opens on the saved list at once, marked as refreshing, then swaps in the live list', async () => {
	const answer = deferred<ModelListing>()
	const screen = await open({
		describeModels: () => answer.promise,
		readCachedListing: async () => saved(Date.now() - 2 * 3_600_000, 'gpt-a', 'gpt-b'),
	})
	await shows(screen, 'Saved gpt-a')
	expect(screen.viewport().join('\n')).toContain(
		'Showing the list saved 2 hours ago. Refreshing it',
	)
	expect(screen.viewport().join('\n')).not.toContain('Live gpt')

	answer.resolve(live('gpt-a', 'gpt-c'))
	await shows(screen, 'Live gpt-c')
	const text = screen.viewport().join('\n')
	expect(text).not.toContain('Saved gpt-a')
	expect(text).not.toContain('Refreshing it')
})

it('keeps the row under the cursor when the live list still has it', async () => {
	const answer = deferred<ModelListing>()
	const screen = await open({
		describeModels: () => answer.promise,
		readCachedListing: async () => saved(Date.now(), 'gpt-a', 'gpt-b', 'gpt-c'),
	})
	await shows(screen, 'Saved gpt-a')
	// namzu's own default sits above the three listed rows.
	for (let i = 0; i < 3; i += 1) screen.press('\x1b[B')
	await screen.waitForRender()
	expect(screen.viewport().find((l) => l.includes('❯'))).toContain('Saved gpt-c')
	answer.resolve(live('gpt-a', 'gpt-b', 'gpt-c'))
	await shows(screen, 'Live gpt-c')
	expect(screen.viewport().find((l) => l.includes('❯'))).toContain('Live gpt-c')
})

it('with nothing saved, opens on namzu’s pick once the patience is spent, still asking', async () => {
	const answer = deferred<ModelListing>()
	const screen = await open({ describeModels: () => answer.promise, listingPatienceMs: 0 })
	await shows(screen, 'Still asking Ollama (local) for its models')
	expect(screen.viewport().join('\n')).toContain(PROVIDER_REGISTRY.ollama.defaultModel)
	answer.resolve(live('gpt-x'))
	await shows(screen, 'Live gpt-x')
	expect(screen.viewport().join('\n')).not.toContain('Still asking')
})

it('keeps asking-screen quiet while the patience lasts', async () => {
	const answer = deferred<ModelListing>()
	const screen = await open({ describeModels: () => answer.promise })
	await shows(screen, 'Asking Ollama (local) what it has')
	expect(screen.viewport().join('\n')).not.toContain('Still asking')
})

it('says a timeout plainly, keeps the saved list usable and retries on Ctrl+R', async () => {
	const first = deferred<ModelListing>()
	const second = deferred<ModelListing>()
	const describe = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
	const onSubmit = vi.fn()
	const screen = await open({
		describeModels: describe,
		onSubmit,
		readCachedListing: async () => saved(Date.now(), 'gpt-a', 'gpt-b'),
	})
	await shows(screen, 'Saved gpt-a')
	// Ctrl+R while the first ask is on its way does nothing.
	screen.press('\x12')
	await screen.waitForRender()
	expect(describe).toHaveBeenCalledTimes(1)

	first.resolve({ kind: 'timeout' })
	await shows(screen, 'Ollama did not answer in time.')
	let text = screen.viewport().join('\n')
	expect(text).toContain('Press Ctrl+R to try again.')
	expect(text).toContain('Saved gpt-b')

	screen.press('\x12')
	await vi.waitFor(() => expect(describe).toHaveBeenCalledTimes(2))
	await shows(screen, 'Refreshing it')
	second.resolve(live('gpt-z'))
	await shows(screen, 'Live gpt-z')
	text = screen.viewport().join('\n')
	expect(text).not.toContain('did not answer')
})

it('with nothing saved, a failed list shows namzu’s pick, the reason and the retry key', async () => {
	const screen = await open({
		describeModels: async () => ({ kind: 'failed', reason: 'boom', cause: 'network' }),
	})
	await shows(screen, 'Press Ctrl+R to try again.')
	const text = screen.viewport().join('\n')
	expect(text).toContain('could not reach Ollama')
	expect(text).toContain(PROVIDER_REGISTRY.ollama.defaultModel)
})
