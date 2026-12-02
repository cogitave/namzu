/** In-process cancellation from an explicit owned transport close, never a wire failure. */
export class ExpectedRuntimeCloseError extends Error {
	override readonly name = 'ExpectedRuntimeCloseError'
	constructor() {
		super('The Namzu connection was closed.')
	}
}

/**
 * A request that was still in flight when the app began to quit is refused by the runtime layer
 * (its transport is closed, or the operator says it is closing). Nobody is left to read the refusal.
 */
export function isQuitRefusal(error: unknown): boolean {
	return (
		error instanceof ExpectedRuntimeCloseError ||
		(error instanceof Error && error.message === 'Namzu is closing.')
	)
}
