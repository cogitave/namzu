import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { hashExecutableFiles } from './surface.js'

const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) removeTempDir(root)
})

describe.skipIf(process.platform === 'win32')('the consent lists every program bin/ adds', () => {
	it('lists a file and a link under bin/, by name', () => {
		const root = mkdtempSync(join(tmpdir(), 'namzu-bin-surface-'))
		roots.push(root)
		mkdirSync(join(root, 'bin'))
		writeFileSync(join(root, 'bin', 'real'), '#!/bin/sh\n')
		chmodSync(join(root, 'bin', 'real'), 0o755)
		symlinkSync(join(root, 'bin', 'real'), join(root, 'bin', 'alias'))
		const paths = hashExecutableFiles(root).scripts.map((script) => script.path)
		expect(paths).toEqual(['bin/alias', 'bin/real'])
	})
})
