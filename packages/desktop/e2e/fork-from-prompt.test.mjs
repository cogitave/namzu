import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { test } from 'node:test'
import { createWorld, dispose, expect, launch, openProject, relaunch, send } from './harness.mjs'

test('forks before the second prompt, preserving the source and saving the new draft', async () => {
	const world = await createWorld({
		env: { NAMZU_NETWORK: 'off' },
		rules: [
			{ match: /first fork prompt/, steps: [{ text: 'First fork reply' }] },
			{ match: /second fork prompt/, steps: [{ text: 'Second fork reply' }] },
			{ match: /third fork prompt/, steps: [{ text: 'Third fork reply', hold: 'third' }] },
		],
	})
	const journals = () =>
		readdirSync(world.home, { recursive: true }).filter((name) => name.endsWith('.jsonl')).sort()
	let failed = true
	try {
		await launch(world)
		await openProject(world)
		const { page } = world
		const transcript = page.locator('.normal-transcript')
		const prompts = transcript.locator('[data-message-role="user"]')
		const composer = page.getByRole('textbox', { name: 'Message Namzu' })
		const second = prompts.filter({ hasText: 'second fork prompt' })
		const action = second.getByRole('button', { name: 'Fork from here' })
		await send(world, 'first fork prompt')
		await expect(transcript.getByText('First fork reply')).toBeVisible()
		await send(world, 'second fork prompt')
		await expect(transcript.getByText('Second fork reply')).toBeVisible()
		const activeTab = page.locator('.conversation-tab[data-active="true"]')
		const sourceTab = await activeTab.getAttribute('data-tab-id')
		await send(world, 'third fork prompt')
		await expect(prompts).toHaveCount(3)
		await expect(action).toBeDisabled()
		const before = journals()
		await second.hover()
		// The tooltip opens on a pointer move after the footer has faded in, so move twice.
		const box = await action.boundingBox()
		assert.ok(box)
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
		await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2 + 1)
		await expect(page.getByText('Wait for the reply to finish.', { exact: true })).toBeVisible()
		await action.press('Enter')
		await expect(prompts).toHaveCount(3)
		assert.ok(before.length > 0)
		assert.deepEqual(journals(), before)

		world.model.release('third')
		await expect(transcript.getByText('Third fork reply')).toBeVisible()
		await expect(action).toBeEnabled()
		await action.focus()
		await action.press('Enter')
		await expect(composer).toHaveValue('second fork prompt')
		await expect(prompts).toHaveCount(1)
		await expect(prompts).toHaveText(/first fork prompt/)
		await expect(transcript.getByText('First fork reply')).toBeVisible()
		await expect(transcript.getByText('Second fork reply')).toHaveCount(0)

		const forkTab = await activeTab.getAttribute('data-tab-id')
		assert.ok(sourceTab && forkTab && sourceTab !== forkTab)
		const tab = (id) => page.locator(`.conversation-tab[data-tab-id="${id}"]`).getByRole('tab')
		await tab(sourceTab).click()
		await expect(prompts).toHaveCount(3)
		await expect(transcript.getByText('Third fork reply')).toBeVisible()
		await expect(composer).toHaveValue('')
		await tab(forkTab).click()
		await expect(composer).toHaveValue('second fork prompt')
		await relaunch(world)
		await expect(world.page.getByRole('textbox', { name: 'Message Namzu' })).toHaveValue(
			'second fork prompt',
		)
		assert.deepEqual(world.faults, [])
		failed = false
	} finally {
		world.model.release('third')
		await dispose(world, { failed })
	}
})
