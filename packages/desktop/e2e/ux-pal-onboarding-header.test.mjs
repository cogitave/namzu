import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorld, dispose, expect, launch, openProject, send } from './harness.mjs'

test('the Pal onboarding title clears the window navigation at both widths', { timeout: 280000 }, async () => {
	const world = await createWorld({
		rules: [{ match: /hello/, steps: [{ text: 'Hello there.' }] }],
		tabs: 'hidden',
	})
	let failed = true
	try {
		await launch(world)
		await openProject(world)
		const { app, page } = world
		const navigation = page.getByRole('navigation', { name: 'Window navigation' })
		const toggle = navigation.getByRole('button', { name: 'Toggle sidebar' })
		const menu = navigation.getByRole('button', { name: 'Menu', exact: true })
		const back = navigation.getByRole('button', { name: 'Go back' })
		// Give Back a saved conversation to return to while keeping the profile free of Pals.
		await send(world, 'hello')
		await expect(page.getByText('Hello there.', { exact: true }).first()).toBeVisible({
			timeout: 60000,
		})
		await page.getByRole('button', { name: 'New conversation', exact: true }).first().click()
		await expect(page.locator('[data-composer-home]')).toBeVisible()
		await expect(back).toBeEnabled()
		await page.getByRole('button', { name: 'Create your first Pal' }).click()
		const onboarding = page.getByRole('region', { name: 'Meet your Pal' })
		const title = onboarding.getByText('Meet your Pal', { exact: true })
		await expect(title).toBeVisible()

		const frame = page.locator('.app')
		for (const width of [976, 1938]) {
			await app.evaluate(({ BrowserWindow }, width) => {
				BrowserWindow.getAllWindows()[0].setContentSize(width, 900)
			}, width)
			await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)

			for (const collapsed of [false, true]) {
				await expect(frame).toHaveAttribute('data-sidebar-collapsed', String(collapsed))
				await frame.evaluate((element) => Promise.all(element.getAnimations().map((a) => a.finished)))
				const titleBox = await title.boundingBox()
				const navigationBox = await navigation.boundingBox()
				assert.ok(titleBox && navigationBox)
				assert.ok(
					titleBox.x >= navigationBox.x + navigationBox.width,
					`the title clears window navigation at ${width}px with the sidebar ${collapsed ? 'collapsed' : 'expanded'}`,
				)
				if (await menu.count()) {
					await menu.click()
					await expect(page.getByRole('menu', { name: 'Menu', exact: true })).toBeVisible()
					await page.keyboard.press('Escape')
					await expect(page.getByRole('menu', { name: 'Menu', exact: true })).toBeHidden()
				}
				await toggle.click()
			}
		}
		await back.click()
		await expect(onboarding).toBeHidden()
		failed = false
	} finally {
		await dispose(world, { failed })
	}
})
