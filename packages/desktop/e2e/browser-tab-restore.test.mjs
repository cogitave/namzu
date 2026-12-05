import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createWorld, dispose, expect, launch, openProject, relaunch, send } from './harness.mjs'

test('person Browser tabs restore without requesting their pages until activated', { timeout: 120_000 }, async () => {
	const requests = { '/first': 0, '/second': 0 }
	const server = createServer((request, response) => {
		if (request.url === '/first' || request.url === '/second') {
			requests[request.url] += 1
			const title = request.url === '/first' ? 'First fixture' : 'Second fixture'
			response.setHeader('Content-Type', 'text/html')
			response.setHeader('Cache-Control', 'no-store')
			response.end(`<title>${title}</title><p>${title}</p>`)
		} else {
			response.writeHead(404).end()
		}
	})
	await once(server.listen(0, '127.0.0.1'), 'listening')
	const origin = `http://127.0.0.1:${server.address().port}`
	const world = await createWorld({
		rules: [{
			match: /show fixture pages/i,
			steps: [{ text: `[First page](${origin}/first) · [Second page](${origin}/second)` }],
		}],
	})
	try {
		await launch(world)
		await openProject(world)
		await send(world, 'show fixture pages')
		const browserTabs = () => world.page.getByRole('tablist', { name: 'Browser' })
		const tab = (name) => browserTabs().getByRole('tab', { name })
		await world.page.getByRole('link', { name: 'First page' }).click()
		await expect(tab('First fixture')).toBeVisible()
		await world.page.getByRole('link', { name: 'Second page' }).click()
		await expect(tab('Second fixture')).toHaveAttribute('aria-selected', 'true')
		expect(requests).toEqual({ '/first': 1, '/second': 1 })

		await relaunch(world)
		await expect(tab('First fixture')).toBeVisible()
		await expect(tab('Second fixture')).toHaveAttribute('aria-selected', 'true')
		await expect(world.page.getByRole('textbox', { name: 'Address' })).toHaveValue(`${origin}/second`)
		const load = world.page.getByRole('button', { name: 'Load page' })
		await expect(load).toBeVisible()
		expect(requests).toEqual({ '/first': 1, '/second': 1 })

		await load.click()
		await expect.poll(() => requests['/second']).toBe(2)
		expect(requests['/first']).toBe(1)
		await tab('First fixture').click()
		await expect.poll(() => requests['/first']).toBe(2)
	} finally {
		await dispose(world)
		server.close()
	}
})
