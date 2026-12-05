import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
	closeSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const root = join(import.meta.dirname, '..', '..')
const cases = [
	{
		script: 'tools/check-docs-okf.mjs',
		args: () => [],
		status: 0,
		message: /OKF v0\.2 gate passed/,
	},
	{
		script: 'scripts/check-log-standard.mjs',
		args: () => [],
		status: 0,
		message: /log standard gate passed/,
	},
	{
		script: 'scripts/generate-zen-models.mjs',
		args: (scratch: string) => ['--check', '--from', scratch],
		status: 2,
		message: /SOURCE UNUSABLE/,
	},
	{
		script: '.github/scripts/check-test-coverage-union.mjs',
		args: (scratch: string) => {
			writeFileSync(join(scratch, 'pnpm-workspace.yaml'), 'packages: []\n')
			return [scratch]
		},
		status: 1,
		message: /no workspace package with a test script was found/,
	},
]

for (const { script, args, status, message } of cases) {
	test(`${script} runs through a symlinked checkout`, (t) => {
		const scratch = mkdtempSync(join(tmpdir(), 'namzu-gate-link-'))
		t.after(() => rmSync(scratch, { recursive: true, force: true }))
		const link = join(scratch, 'checkout')
		symlinkSync(root, link, 'junction')
		// The gates call process.exit directly. Redirect to a file so their diagnostics
		// are written synchronously, as they would be when saving a gate log.
		const log = join(scratch, 'gate.log')
		const fd = openSync(log, 'w')
		try {
			const result = spawnSync(process.execPath, [join(link, script), ...args(scratch)], {
				stdio: ['ignore', fd, fd],
			})
			assert.ifError(result.error)
			const output = readFileSync(log, 'utf8')
			assert.equal(result.status, status, output)
			assert.match(output, message)
		} finally {
			closeSync(fd)
		}
	})
}
