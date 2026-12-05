import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('the suite chooses the platform launcher and reports a missing virtual display launcher', (t) => {
	const script = fileURLToPath(new URL('../../e2e/run-suite.mjs', import.meta.url))
	const logs = mkdtempSync(join(tmpdir(), 'namzu-e2e-runner-'))
	t.after(() => rmSync(logs, { recursive: true, force: true }))
	const output = join(logs, 'output')
	const fd = openSync(output, 'w')
	let result
	try {
		result = spawnSync(process.execPath, [script, '--help'], {
			env: { ...process.env, PATH: '' },
			stdio: ['ignore', fd, fd],
		})
	} finally {
		closeSync(fd)
	}
	assert.ifError(result.error)
	const log = readFileSync(output, 'utf8')
	if (process.platform === 'linux') {
		assert.equal(result.status, 1, log)
		assert.match(log, /xvfb-run.*ENOENT/)
	} else {
		assert.equal(result.status, 0, log)
		assert.match(log, /Usage: node/)
	}
})
