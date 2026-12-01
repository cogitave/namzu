import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { relative, resolve } from 'node:path'
import { expect, it } from 'vitest'

import { resolveNamzuHome } from '../session/home.js'

it('resolves the default Namzu home inside the owned test root, never the real one', () => {
	const root = realpathSync(process.env.NAMZU_SDK_TEST_ROOT as string)
	const home = resolveNamzuHome()
	expect(relative(root, home).startsWith('..')).toBe(false)
	expect(resolve(home)).not.toBe(resolve(homedir(), '.namzu'))
})
