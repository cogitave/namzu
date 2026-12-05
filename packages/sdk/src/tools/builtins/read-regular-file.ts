import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'

/** Read a canonical mutation target without blocking on special files. */
export async function readRegularFile(path: string, operation: 'Edit' | 'Write'): Promise<string> {
	const regularFileError = () => new Error(`${operation} requires a regular file.`)
	if (!(await lstat(path)).isFile()) throw regularFileError()

	// If the target changes after lstat, a FIFO still cannot block the open.
	const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
	try {
		if (!(await file.stat()).isFile()) throw regularFileError()
		return await file.readFile('utf-8')
	} finally {
		await file.close()
	}
}
