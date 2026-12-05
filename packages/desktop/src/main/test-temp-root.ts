import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Fixtures use the same path spelling the host reports, even under a linked temp directory.
export function tmpRoot(prefix: string): string {
	return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}
