/** The system can end the process as soon as the event handler returns. */
export function createSessionEndFlush(options: {
	flushSidebar(): void
	flushViewState(): void
	saveWindowBounds(): void
	markCleanShutdown(): void
	onError(error: unknown): void
}): () => void {
	let started = false
	return function flushForSessionEnd() {
		if (started) return
		started = true
		let failed = false
		for (const flush of [options.flushSidebar, options.flushViewState, options.saveWindowBounds]) {
			try {
				flush()
			} catch (error) {
				failed = true
				options.onError(error)
			}
		}
		if (failed) return
		try {
			options.markCleanShutdown()
		} catch (error) {
			options.onError(error)
		}
	}
}
