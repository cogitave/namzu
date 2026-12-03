/**
 * Lets an action wait until the conversation catalogue has been listed.
 * A project row is drawn as soon as the projects are known, a little before their conversations are
 * listed; a click in that gap would see no empty conversation to reuse and make another one.
 */
export function createCatalogueWait() {
	let ready = false
	let waiters: Array<() => void> = []
	return {
		set(next: boolean) {
			ready = next
			if (!ready) return
			const release = waiters
			waiters = []
			for (const resolve of release) resolve()
		},
		whenReady(): Promise<void> {
			if (ready) return Promise.resolve()
			return new Promise<void>((resolve) => waiters.push(resolve))
		},
	}
}
