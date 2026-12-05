import { watch } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { ProjectFilesChanged } from '../shared/protocol.js'
import { confineProjectPath, isHiddenName } from './project-files.js'

const QUIET_MS = 250
const MAX_PATHS = 1024

function watchPath(path: string): boolean {
	const segments = path.split('/')
	const gitEntry = segments[1]?.toLowerCase()
	if (segments[0]?.toLowerCase() === '.git')
		return (
			segments.length === 1 ||
			(segments.length === 2 && (gitEntry === 'head' || gitEntry === 'index'))
		)
	return !segments.some(isHiddenName)
}

type WatchDirectory = (
	path: string,
	options: { recursive: boolean; persistent: false },
	listener: (event: string, filename: string | null) => void,
) => { on(event: 'error' | 'close', listener: () => void): void; close(): void }

/** One visible project per window. The renderer selects folders within the host's trusted root. */
export class ProjectWatch {
	private projectId?: string
	private root?: string
	private generation = 0
	private available = false
	private folders: readonly unknown[] = []
	private watchers = new Map<string, ReturnType<WatchDirectory>>()
	private timer?: ReturnType<typeof setTimeout>
	private paths = new Set<string>()
	private allPaths = false

	constructor(
		private readonly resolveRoot: (projectId: string) => Promise<string | undefined>,
		private readonly emit: (event: ProjectFilesChanged, root?: string) => void,
		private readonly platform = process.platform,
		private readonly watchDirectory: WatchDirectory = watch,
	) {}

	async setScope(projectId?: string, folders: readonly unknown[] = []): Promise<void> {
		if (this.projectId !== projectId) this.close()
		this.projectId = projectId
		this.folders = folders
		const generation = ++this.generation
		if (!projectId) return
		const root = await this.resolveRoot(projectId)
		if (generation !== this.generation) return
		if (root !== this.root) this.clearWatches()
		this.root = root
		if (!root) return

		const recursive = this.platform === 'darwin' || this.platform === 'win32'
		const directories = new Map([['', root]])
		let complete = true
		if (!recursive) {
			await Promise.all(
				folders.map(async (folder) => {
					if (typeof folder !== 'string' || folder.split('/').some(isHiddenName)) return
					const confined = await confineProjectPath(root, folder).catch(() => undefined)
					if (!confined) {
						complete = false
						return
					}
					if (relative(root, confined.absolute).split(sep).some(isHiddenName)) return
					const info = await lstat(confined.absolute).catch(() => undefined)
					if (info?.isDirectory()) directories.set(confined.relative, confined.absolute)
					else complete = false
				}),
			)
			// A shallow root watch cannot see writes to HEAD or the index.
			const git = join(root, '.git')
			if ((await lstat(git).catch(() => undefined))?.isDirectory()) directories.set('.git', git)
		}
		if (generation !== this.generation) return
		this.available = complete
		for (const [folder, watcher] of this.watchers) {
			if (directories.has(folder)) continue
			this.watchers.delete(folder)
			watcher.close()
		}
		for (const [folder, absolute] of directories) {
			if (this.watchers.has(folder)) continue
			try {
				const watcher = this.watchDirectory(
					absolute,
					{ recursive, persistent: false },
					(event, name) => {
						if (this.watchers.get(folder) !== watcher) return
						const relative = this.platform === 'win32' ? name?.replaceAll('\\', '/') : name
						const path = relative && (folder ? `${folder}/${relative}` : relative)
						if (path && !watchPath(path)) return
						if (!recursive && event === 'rename' && path && this.dropRenamedFolders(path))
							void this.setScope(projectId, this.folders)
						this.queue(path || undefined)
					},
				)
				this.watchers.set(folder, watcher)
				watcher.on('error', () => this.drop(folder, watcher))
				watcher.on('close', () => this.drop(folder, watcher))
			} catch {
				this.available = false
			}
		}
	}

	private drop(folder: string, watcher: ReturnType<WatchDirectory>): void {
		if (this.watchers.get(folder) !== watcher) return
		this.watchers.delete(folder)
		this.available = false
		watcher.close()
	}

	private dropRenamedFolders(path: string): boolean {
		let dropped = false
		for (const [folder, watcher] of this.watchers) {
			if (folder !== path && !folder.startsWith(`${path}/`)) continue
			this.drop(folder, watcher)
			dropped = true
		}
		return dropped || path === '.git'
	}

	private queue(path?: string): void {
		if (path && this.paths.size < MAX_PATHS) this.paths.add(path)
		else this.allPaths = true
		clearTimeout(this.timer)
		this.timer = setTimeout(() => {
			this.publish(this.allPaths ? [] : [...this.paths])
			this.paths.clear()
			this.allPaths = false
		}, QUIET_MS)
		this.timer.unref()
	}

	private publish(paths: string[]): void {
		if (this.projectId)
			this.emit({ kind: 'project-files-changed', projectId: this.projectId, paths }, this.root)
	}

	focused(): void {
		if (!this.projectId || this.available) return
		this.publish([])
		void this.setScope(this.projectId, this.folders)
	}

	stopProject(projectId: string): void {
		if (this.projectId === projectId) this.close()
	}

	private clearWatches(): void {
		this.available = false
		clearTimeout(this.timer)
		this.paths.clear()
		this.allPaths = false
		const watchers = [...this.watchers.values()]
		this.watchers.clear()
		for (const watcher of watchers) watcher.close()
	}

	close(): void {
		++this.generation
		this.projectId = undefined
		this.root = undefined
		this.folders = []
		this.clearWatches()
	}
}
