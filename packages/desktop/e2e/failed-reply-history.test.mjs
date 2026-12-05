import { test } from 'node:test'
import { createWorld, dispose, expect, launch, openProject, relaunch, send } from './harness.mjs'

test('a failed reply stays in place after a later answer, reopening and restarting', { timeout: 180000 }, async () => {
	const world = await createWorld({
		title: 'Reply history',
		rules: [
			{
				match: /^selamlar$/,
				steps: [{ status: 403, body: '{"error":{"message":"Synthetic moderation failure"}}' }],
			},
			{ match: /^test$/, steps: [{ text: 'Test başarılı, mesajınızı aldım.' }] },
		],
	})
	let failed = true
	try {
		await launch(world)
		await openProject(world)
		await send(world, 'selamlar')
		const liveError = world.page.locator('.turn-recovery')
		await expect(liveError).toContainText(/something went wrong and this reply could not finish/i, { timeout: 30000 })
		await expect(liveError.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled()
		const errorText = await liveError.locator('.turn-recovery-text').first().innerText()

		await send(world, 'test')
		const checkTranscript = async () => {
			await expect(world.page.getByText('Test başarılı, mesajınızı aldım.')).toBeVisible()
			const firstTurn = world.page.locator('[data-transcript-turn]').filter({
				has: world.page.getByText('selamlar', { exact: true }),
			})
			const error = firstTurn.locator('.turn-recovery')
			await expect(error.locator('.turn-recovery-text')).toHaveText(errorText)
			await expect(error.getByRole('button', { name: 'Try again', exact: true })).toBeDisabled()
			await expect(error.locator('time')).toHaveCount(1)
			await expect(world.page.locator('.turn-clock')).toHaveCount(0)
			await expect(world.page.locator('[data-transcript-live]')).toHaveCount(0)
		}
		await checkTranscript()

		await world.page.getByRole('button', { name: 'Close tab selamlar', exact: true }).click()
		await expect(world.page.getByText('Test başarılı, mesajınızı aldım.')).toHaveCount(0)
		await world.page
			.locator('nav.conversations')
			.getByRole('button', { name: 'selamlar', exact: true })
			.click()
		await checkTranscript()

		await relaunch(world)
		await checkTranscript()
		failed = false
	} finally {
		await dispose(world, { failed })
	}
})
