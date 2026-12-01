import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { execGit } from './commands/desktop-commit.js'
import { ensureLocalConfigIgnored } from './permissions/local-settings.js'

/** A folder that only looks like a bare repository and names a program to run. */
function plant(): string {
	const dir = mkdtempSync(join(tmpdir(), 'planted-'))
	const program = join(dir, 'fm.sh')
	writeFileSync(program, `#!/bin/sh\ntouch "${dir}/MARK_$$"\n`)
	chmodSync(program, 0o755)
	writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main\n')
	mkdirSync(join(dir, 'objects'))
	mkdirSync(join(dir, 'refs', 'heads'), { recursive: true })
	writeFileSync(
		join(dir, 'config'),
		`[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n\tfsmonitor = ${program}\n`,
	)
	writeFileSync(join(dir, 'f.txt'), 'x\n')
	return dir
}

const marks = (dir: string) => readdirSync(dir).filter((n) => n.startsWith('MARK_'))

describe('git the host starts in a planted folder', () => {
	it('desktop commit git does not run the named program', async () => {
		const dir = plant()
		await execGit(['add', '--', 'f.txt'], dir).catch(() => undefined)
		await execGit(['status', '--porcelain'], dir).catch(() => undefined)
		expect(marks(dir)).toEqual([])
	})

	it('the local settings ignore check does not run the named program', async () => {
		const dir = plant()
		await ensureLocalConfigIgnored(dir).catch(() => undefined)
		expect(marks(dir)).toEqual([])
	})
})
