import { describe, expect, it } from 'vitest'

import { PluginRegistry } from '../../registry/plugin/index.js'
import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import { PluginLifecycleManager } from '../lifecycle.js'

const make = () =>
	new PluginLifecycleManager({
		pluginRegistry: new PluginRegistry(),
		scopeRoots: { project: '/tmp/none', user: '/tmp/none' },
		log: NOOP_LOGGER,
	})

describe('what session_start said after a compaction', () => {
	it('is kept per session: a sub-agent sharing the manager does not hand its text to the parent', () => {
		const manager = make()
		manager.noteCompactionContext('parent', 'parent text')
		manager.noteCompactionContext('child', 'child text')
		expect(manager.takeCompactionContext('parent')).toBe('parent text')
		expect(manager.takeCompactionContext('parent')).toBeUndefined()
		expect(manager.takeCompactionContext('child')).toBe('child text')
	})

	it('keeps a bounded number of sessions, so untaken child sessions do not pile up', () => {
		const manager = make()
		for (let i = 0; i < 100; i++) manager.noteCompactionContext(`child-${i}`, 'x')
		expect(manager.takeCompactionContext('child-0')).toBeUndefined()
		expect(manager.takeCompactionContext('child-99')).toBe('x')
	})

	it('is replaced by the next pass of the same session and dropped when its conversation ends', () => {
		const manager = make()
		manager.noteCompactionContext('a', 'first')
		manager.noteCompactionContext('a', 'second')
		expect(manager.takeCompactionContext('a')).toBe('second')
		manager.noteCompactionContext('a', 'stale')
		manager.dropCompactionContext('a')
		expect(manager.takeCompactionContext('a')).toBeUndefined()
	})
})
