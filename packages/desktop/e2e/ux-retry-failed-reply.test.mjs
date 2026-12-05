import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { createWorld, dispose, expect, historySeenBy, launch, openProject, relaunch, send } from './harness.mjs'

test('Try again sends the saved message and attachment once', { timeout: 120000 }, async () => {
	const message = 'Retry İstanbul 🐈 東京'
	const attachment = 'Saved attachment contents'
	const world = await createWorld({
		files: { 'notes.txt': attachment },
		rules: [{ match: /Retry İstanbul/, steps: [{ status: 403, body: '{"error":{"message":"Synthetic moderation failure"}}' }] }],
	})
	let failed = true
	try {
		await launch(world)
		await openProject(world)
		await world.app.evaluate((_electron, path) => {
			globalThis.__e2eDialog.open = [path]
		}, join(world.project, 'notes.txt'))
		await world.page.getByRole('button', { name: 'Add', exact: true }).click()
		await world.page.getByRole('menuitem', { name: /Add files or photos/ }).click()
		await expect(world.page.getByText('notes.txt', { exact: true })).toBeVisible()
		await send(world, message)

		const error = world.page.locator('.turn-recovery')
		const retry = error.getByRole('button', { name: 'Try again', exact: true })
		await expect(error).toContainText('this reply could not finish', { timeout: 30000 })
		await expect(retry).toBeEnabled()
		const assertAligned = async (width) => {
			await world.app.evaluate(({ BrowserWindow }, next) => {
				BrowserWindow.getAllWindows()[0].setSize(next, 820)
			}, width)
			await expect.poll(() => world.page.evaluate(() => window.outerWidth)).toBe(width)
			const [retryBox, copyBox, detailsBox] = await Promise.all([
				retry.boundingBox(),
				error.getByRole('button', { name: 'Copy', exact: true }).boundingBox(),
				error.getByRole('button', { name: 'Details', exact: true }).boundingBox(),
			])
			assert.ok(retryBox && copyBox && detailsBox)
			const center = ({ y, height }) => y + height / 2
			assert.ok(Math.abs(center(retryBox) - center(copyBox)) <= 1)
			assert.ok(Math.abs(center(copyBox) - center(detailsBox)) <= 1)
			// The actions abut by design (no gap), so one box's right edge equals the next one's left edge;
			// a measured sub-pixel difference is not an overlap, only a real one is.
			assert.ok(retryBox.x + retryBox.width <= copyBox.x + 0.5, 'Try again ends before Copy')
			assert.ok(copyBox.x + copyBox.width <= detailsBox.x + 0.5, 'Copy ends before Details')
		}
		await assertAligned(700)
		await assertAligned(1280)
		const box = world.page.getByRole('textbox', { name: 'Message Namzu' })
		await box.fill('Unsent draft')
		world.model.rules[0].steps = [{ text: 'The retry finished.' }]
		await retry.click()
		await expect(world.page.getByText('The retry finished.')).toBeVisible({ timeout: 30000 })
		await expect(box).toHaveValue('Unsent draft')
		const bubbles = () => world.page.locator('[data-message-role="user"]').filter({ hasText: message })
		await expect(bubbles()).toHaveCount(1)
		const request = world.model.requests.at(-1)
		assert.equal(historySeenBy(request, message).copies, 1)
		assert.ok(JSON.stringify(request.messages).includes(attachment))
		await relaunch(world)
		await expect(world.page.getByText('The retry finished.')).toBeVisible({ timeout: 30000 })
		await expect(bubbles()).toHaveCount(1)
		failed = false
	} finally {
		await dispose(world, { failed })
	}
})
