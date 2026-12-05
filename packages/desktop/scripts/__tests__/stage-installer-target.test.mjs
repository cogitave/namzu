import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('installer staging rejects targets without a matching bundled runtime', () => {
	const script = fileURLToPath(new URL('../stage-installer.mjs', import.meta.url))
	const checkout = fileURLToPath(new URL('../../../../', import.meta.url))
	const result = spawnSync(process.execPath, [script, checkout, '--target', 'darwin-arm64'], {
		encoding: 'utf8',
	})
	assert.equal(result.status, 1)
	assert.match(result.stderr, /Unsupported installer target.*darwin-arm64.*win32-x64/)
})
