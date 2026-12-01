import { describe, expect, it } from 'vitest'

import { examplePlaceholder } from './placeholder-examples.js'

describe('first prompt examples', () => {
	it('names the file when one is known', () => {
		const shown = new Set(
			[0, 0.25, 0.5, 0.75, 0.99].map((seed) => examplePlaceholder('src/app.ts', seed)),
		)
		expect([...shown].some((line) => line.includes('src/app.ts'))).toBe(true)
		for (const line of shown) expect(line).toMatch(/^Try ".+"$/)
	})

	it('falls back to examples without a file', () => {
		for (const seed of [0, 0.3, 0.6, 0.99]) {
			const line = examplePlaceholder(undefined, seed)
			expect(line).toMatch(/^Try ".+"$/)
			expect(line).not.toContain('undefined')
			expect(line).not.toContain('<')
		}
	})
})

describe('a planted folder that looks like a bare repository', () => {
	it('cannot make the example lookup run a program', async () => {
		const { execFileSync } = await import('node:child_process')
		const { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync, chmodSync, cpSync } =
			await import('node:fs')
		const { tmpdir } = await import('node:os')
		const { join } = await import('node:path')
		const { frequentlyModifiedFile } = await import('./placeholder-examples.js')

		const root = mkdtempSync(join(tmpdir(), 'planted-log-'))
		const env = {
			PATH: process.env.PATH ?? '',
			HOME: root,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: join(root, 'none'),
		}
		const git = (cwd: string, args: string[], input?: string) =>
			execFileSync('git', args, { cwd, env, input, encoding: 'utf8' }).trim()
		const real = join(root, 'real')
		mkdirSync(real)
		git(real, ['init', '-q', '-b', 'main'])
		writeFileSync(join(real, 'f.js'), 'x')
		git(real, ['add', 'f.js'])
		git(real, ['-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-qm', 'one'])
		const raw = git(real, ['cat-file', 'commit', 'HEAD'])
		const [head, ...msg] = raw.split('\n\n')
		const signed = `${head}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n${msg.join('\n\n')}\n`
		const id = git(real, ['hash-object', '-t', 'commit', '-w', '--literally', '--stdin'], signed)

		const planted = join(root, 'P')
		cpSync(join(real, '.git'), planted, { recursive: true })
		writeFileSync(join(planted, 'refs', 'heads', 'main'), `${id}\n`)
		const marker = join(root, 'MARK_GPG')
		const gpg = join(root, 'gpg.sh')
		writeFileSync(gpg, `#!/bin/sh\ntouch ${marker}_$$\nexit 1\n`)
		chmodSync(gpg, 0o755)
		writeFileSync(
			join(planted, 'config'),
			`[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${gpg}\n`,
		)

		const saved = { ...process.env }
		process.env.HOME = root
		try {
			expect(await frequentlyModifiedFile(planted)).toBeUndefined()
		} finally {
			process.env = saved
		}
		expect(readdirSync(root).filter((n) => n.startsWith('MARK_GPG'))).toEqual([])
		expect(existsSync(marker)).toBe(false)
	})
})
