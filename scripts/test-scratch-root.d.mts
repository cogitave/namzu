export const TEST_ROOT_PREFIX: string

export function testScratchBases(): string[]

export function createTestScratchRoot(bases?: readonly string[]): {
	root: string
	parent: string
	temporaryFiles: string
}
