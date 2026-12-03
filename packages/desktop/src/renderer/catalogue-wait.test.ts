import { describe, expect, it } from 'vitest'
import { createCatalogueWait } from './catalogue-wait.js'

describe('createCatalogueWait', () => {
	it('answers at once when the catalogue is ready', async () => {
		const wait = createCatalogueWait()
		wait.set(true)
		await expect(wait.whenReady()).resolves.toBeUndefined()
	})

	it('holds every caller until the catalogue is ready, then releases them together', async () => {
		const wait = createCatalogueWait()
		const order: string[] = []
		const first = wait.whenReady().then(() => order.push('first'))
		const second = wait.whenReady().then(() => order.push('second'))
		await Promise.resolve()
		expect(order).toEqual([])
		wait.set(true)
		await Promise.all([first, second])
		expect(order).toEqual(['first', 'second'])
	})

	it('holds callers again after the catalogue is read anew', async () => {
		const wait = createCatalogueWait()
		wait.set(true)
		wait.set(false)
		let released = false
		const pending = wait.whenReady().then(() => {
			released = true
		})
		await Promise.resolve()
		expect(released).toBe(false)
		wait.set(true)
		await pending
		expect(released).toBe(true)
	})
})
