import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProjectFilesChanged } from '../shared/protocol.js'
import { ProjectWatch } from './project-watch.js'

let root: string
let service: ProjectWatch | undefined

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'namzu-project-watch-')))
	for (const folder of ['.git', 'open', 'expanded', 'other', 'node_modules'])
		await mkdir(join(root, folder))
	vi.useFakeTimers()
})

afterEach(async () => {
	service?.close()
	vi.useRealTimers()
	await rm(root, { recursive: true })
})

function setup(platform: NodeJS.Platform) {
	const emit = vi.fn()
	const resolve = vi.fn(async (id: string) => (id === 'project' ? root : undefined))
	const handlers = new Map<string, (event: string, name: string | null) => void>()
	const watch = vi.fn(
		(
			path: string,
			_options: { recursive: boolean; persistent: false },
			listener: (event: string, name: string | null) => void,
		) => {
			handlers.set(relative(root, path), listener)
			return Object.assign(new EventEmitter(), { close: vi.fn() })
		},
	)
	const watcher = new ProjectWatch(resolve, emit, platform, watch)
	service = watcher
	return { emit, resolve, watch, handlers, watcher }
}

it.each(['win32', 'darwin'] as const)(
	'coalesces accepted paths with a trailing window on %s',
	async (platform) => {
		const { emit, watch, handlers, watcher } = setup(platform)
		await watcher.setScope('project', ['open'])
		expect(watch.mock.calls.map(([path, options]) => [path, options.recursive])).toEqual([
			[root, true],
		])
		const notify = (name: string) => handlers.get('')?.('change', name)
		notify('node_modules/dependency/a.txt')
		notify('open/NODE_MODULES/a.txt')
		notify('.git/objects/1')
		notify('.git/index.lock')
		notify('other/.git/HEAD')
		vi.advanceTimersByTime(250)
		expect(emit).not.toHaveBeenCalled()
		notify('open/a.txt')
		vi.advanceTimersByTime(200)
		notify('open/a.txt')
		notify(platform === 'win32' ? 'expanded\\b.txt' : 'expanded/b.txt')
		notify('.git/HEAD')
		notify('.git/index')
		vi.advanceTimersByTime(249)
		expect(emit).not.toHaveBeenCalled()
		vi.advanceTimersByTime(1)
		expect(emit).toHaveBeenCalledExactlyOnceWith(
			{
				kind: 'project-files-changed',
				projectId: 'project',
				paths: ['open/a.txt', 'expanded/b.txt', '.git/HEAD', '.git/index'],
			},
			root,
		)
	},
)

it('uses shallow watches for open and expanded folders on Linux, and drops the old scope', async () => {
	const { emit, watch, handlers, watcher } = setup('linux')
	await watcher.setScope('project', ['open', 'expanded', 'node_modules', '..'])
	expect(watch.mock.calls.map(([path]) => relative(root, path)).sort()).toEqual([
		'',
		'.git',
		'expanded',
		'open',
	])
	expect(watch.mock.calls.every(([, options]) => !options.recursive)).toBe(true)
	handlers.get('open')?.('change', 'a.txt')
	vi.advanceTimersByTime(250)
	expect(emit.mock.calls[0]?.[0].paths).toEqual(['open/a.txt'])
	handlers.get('expanded')?.('change', 'b.txt')
	await watcher.setScope('unavailable', ['other'])
	handlers.get('expanded')?.('change', 'late.txt')
	vi.advanceTimersByTime(250)
	expect(emit).toHaveBeenCalledTimes(1)
	expect(watch).toHaveBeenCalledTimes(4)
})

it('ignores a late root lookup and stops pending events when a project loses access', async () => {
	const { emit, resolve, watch, handlers, watcher } = setup('linux')
	let finish!: (root: string) => void
	resolve.mockImplementationOnce(
		() =>
			new Promise((done) => {
				finish = done
			}),
	)
	const starting = watcher.setScope('project', ['open'])
	watcher.stopProject('project')
	finish(root)
	await starting
	expect(watch).not.toHaveBeenCalled()
	await watcher.setScope('project', [])
	handlers.get('')?.('change', 'a.txt')
	watcher.stopProject('project')
	vi.advanceTimersByTime(250)
	watcher.focused()
	expect(emit).not.toHaveBeenCalled()
})

it('refreshes on focus after a refused or failed watch', async () => {
	const { emit, watch, watcher } = setup('darwin')
	watch.mockImplementationOnce(() => {
		throw new Error('watch unavailable')
	})
	await watcher.setScope('project', [])
	expect(emit).not.toHaveBeenCalled()
	watcher.focused()
	expect(emit).toHaveBeenCalledExactlyOnceWith(
		{ kind: 'project-files-changed', projectId: 'project', paths: [] },
		root,
	)
	await watcher.setScope('project', [])
	watcher.focused()
	expect(emit).toHaveBeenCalledTimes(1)
	watch.mock.results.at(-1)?.value.emit('error', new Error('watch stopped'))
	watcher.focused()
	expect(emit).toHaveBeenCalledTimes(2)
})

it.runIf(process.platform === 'linux')(
	'observes an atomic save in an open folder with the native watcher',
	async () => {
		vi.useRealTimers()
		const file = join(root, 'open', 'a.txt')
		const temp = join(root, 'open', 'a.tmp')
		await writeFile(file, 'before')
		await writeFile(temp, 'after')
		let report!: (event: ProjectFilesChanged) => void
		const changed = new Promise<ProjectFilesChanged>((resolve) => {
			report = resolve
		})
		service = new ProjectWatch(
			async () => root,
			(event) => {
				if (event.paths.includes('open/a.txt')) report(event)
			},
		)
		await service.setScope('project', ['open'])
		await rename(temp, file)
		expect(await changed).toMatchObject({ projectId: 'project' })
	},
)
