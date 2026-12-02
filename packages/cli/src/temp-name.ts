import { randomBytes } from 'node:crypto'

let counter = 0

/**
 * A scratch name next to `path` for a write-then-rename.
 *
 * The name sits in the same folder as `path`, so the rename stays on one
 * filesystem and stays atomic. It carries the process id (distinct per
 * process), a counter (distinct within a process, even in one millisecond)
 * and random bytes (distinct across hosts sharing a mount, where a pid can
 * repeat), so two writers of the same record never share a scratch file.
 */
export function temporaryNameFor(path: string): string {
	counter = (counter + 1) % Number.MAX_SAFE_INTEGER
	return `${path}.${process.pid}.${counter}.${randomBytes(4).toString('hex')}.tmp`
}
