import { spawnSync } from 'node:child_process'
import test from 'node:test'

test('print the error-level sdk lint diagnostics', () => {
	const run = spawnSync('./node_modules/.bin/biome', ['check', '--diagnostic-level=error', 'src/'], {
		cwd: 'packages/sdk',
		encoding: 'utf8',
	})
	console.log('STATUS', run.status)
	console.log(run.stdout)
	console.log(run.stderr)
})
