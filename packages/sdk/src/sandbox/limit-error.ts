export class SandboxLimitError extends Error {
	constructor(
		readonly kind: 'receive-frame' | 'receive-buffer' | 'exec-output' | 'read-file',
		readonly limit: number,
		readonly actual: number,
	) {
		super(`Sandbox ${kind} exceeded the ${limit} byte limit (got ${actual} bytes)`)
		this.name = 'SandboxLimitError'
	}
}
