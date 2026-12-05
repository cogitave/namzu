/** Pick the last focused workspace window that can be shown, or the first eligible window. */
export function pickWindowTarget<T extends { isDestroyed(): boolean }>(
	windows: readonly (readonly [string, T])[],
	focusOrder: ReadonlyMap<string, number>,
	pending: readonly string[],
): T | undefined {
	let target: T | undefined
	let newest = Number.NEGATIVE_INFINITY
	for (const [id, window] of windows) {
		if (window.isDestroyed() || pending.includes(id)) continue
		const order = focusOrder.get(id) ?? Number.NEGATIVE_INFINITY
		if (!target || order > newest) {
			target = window
			newest = order
		}
	}
	return target
}
