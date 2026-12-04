import { createHash } from 'node:crypto'
import { constants, type FSWatcher, watch } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { cosineSimilarity, walkFilesLocally } from '@namzu/sdk'
import { ensurePrivateStateDirectory } from '../state/private-directory.js'
import { cliProjectRoot } from '../state/project.js'
import { type CodeBlock, MAX_CODE_FILE_BYTES, chunkCode } from './chunk.js'
import { type EmbeddingTarget, openEmbedding } from './embedding.js'

const SKIPPED_DIRECTORIES = new Set([
	'.namzu',
	'.cache',
	'.next',
	'.turbo',
	'.aws',
	'.ssh',
	'.codex',
	'.claude',
	'node_modules',
	'coverage',
	'dist',
	'build',
	'out',
])
const SKIPPED_FILES = new Set([
	'.gitignore',
	'.ignore',
	'.npmrc',
	'.netrc',
	'.pgpass',
	'.git-credentials',
	'credentials.json',
	'id_rsa',
	'id_dsa',
	'id_ecdsa',
	'id_ed25519',
	'namzu.config.local.json',
])
const MAX_WATCHED_DIRECTORIES = 1_000
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

function skipEntry(path: string, directory: boolean): boolean {
	const name = basename(path).toLowerCase()
	return directory
		? SKIPPED_DIRECTORIES.has(name)
		: SKIPPED_FILES.has(name) ||
				name === '.env' ||
				name.startsWith('.env.') ||
				/\.(?:key|pem|p12|pfx|p8|crt|cer|der|jks|keystore|ppk|kdbx)$/u.test(name)
}

async function sourceBytes(root: string, path: string): Promise<Buffer | undefined> {
	try {
		if ((await realpath(path)) !== path) return
		const info = await lstat(path)
		if (!info.isFile() || info.size > MAX_CODE_FILE_BYTES) return
		const handle = await open(
			path,
			constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
		)
		try {
			const opened = await handle.stat()
			if (
				!opened.isFile() ||
				opened.dev !== info.dev ||
				opened.ino !== info.ino ||
				opened.size > MAX_CODE_FILE_BYTES
			)
				return
			const bytes = Buffer.allocUnsafe(opened.size + 1)
			let length = 0
			while (length < bytes.length) {
				const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
				if (bytesRead === 0) break
				length += bytesRead
			}
			if (length !== opened.size || (await realpath(path)) !== path || !within(root, path)) return
			const result = bytes.subarray(0, length)
			return result.includes(0) ? undefined : result
		} finally {
			await handle.close()
		}
	} catch (error) {
		if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return
		throw error
	}
}

interface IndexedBlock extends CodeBlock {
	readonly vector: number[]
}

interface IndexedFile {
	readonly path: string
	readonly hash: string
	readonly blocks: IndexedBlock[]
}

export interface SearchHit extends CodeBlock {
	readonly path: string
	readonly score: number
}

function within(root: string, path: string): boolean {
	const rel = relative(root, path)
	return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

function indexFilename(projectDir: string, root: string, target: EmbeddingTarget): string {
	return join(
		projectDir,
		'semantic-search',
		`${digest(JSON.stringify([1, root, target.baseUrl, target.model]))}.sqlite`,
	)
}

export async function indexStatus(
	projectDir: string,
	root: string,
	target: EmbeddingTarget,
): Promise<boolean> {
	const file = indexFilename(projectDir, root, target)
	if (!(await lstat(file)).isFile()) return false
	const { DatabaseSync } = await import('node:sqlite')
	const db = new DatabaseSync(file, { readOnly: true })
	try {
		const revision = db.prepare('SELECT value FROM revision WHERE id = 1').get()?.value
		return typeof revision === 'number' && revision > 0
	} finally {
		db.close()
	}
}

class IndexUpdatedElsewhere extends Error {}

export class SemanticIndex {
	private readonly lifetime = new AbortController()
	private refreshInProgress: Promise<void> | undefined
	private readonly watchers = new Map<string, FSWatcher>()
	private debounce: ReturnType<typeof setTimeout> | undefined
	private resources: ReturnType<SemanticIndex['open']> | undefined

	constructor(
		private readonly root: string,
		private readonly projectDir: string,
		readonly target: EmbeddingTarget,
		private readonly checkConsent: () => void = () => {},
	) {}

	private async open() {
		const realProjectDir = await realpath(this.projectDir)
		if (within(cliProjectRoot(this.root), realProjectDir)) {
			throw new Error('Semantic index storage must be outside the source folder.')
		}
		const directory = ensurePrivateStateDirectory(realProjectDir, 'semantic-search')
		const file = indexFilename(realProjectDir, this.root, this.target)
		try {
			if (!(await lstat(file)).isFile())
				throw new Error('The semantic index must be a regular file.')
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
		}
		const { DatabaseSync } = await import('node:sqlite')
		const db = new DatabaseSync(join(directory, basename(file)))
		try {
			db.exec(`
				PRAGMA busy_timeout = 2000;
				PRAGMA temp_store = FILE;
				CREATE TABLE IF NOT EXISTS files (
					path TEXT PRIMARY KEY, hash TEXT NOT NULL, blocks TEXT NOT NULL
				) STRICT;
				CREATE TABLE IF NOT EXISTS revision (id INTEGER PRIMARY KEY CHECK(id = 1), value INTEGER NOT NULL);
				INSERT OR IGNORE INTO revision VALUES (1, 0);
				CREATE TEMP TABLE pending_files (path TEXT PRIMARY KEY, hash TEXT NOT NULL, blocks TEXT NOT NULL);
			`)
			const embedding = await openEmbedding(this.target, this.checkConsent)
			return { db, embedding }
		} catch (error) {
			db.close()
			throw error
		}
	}

	private async getResources() {
		this.lifetime.signal.throwIfAborted()
		this.checkConsent()
		this.resources ??= this.open().catch((error) => {
			this.resources = undefined
			throw error
		})
		return this.resources
	}

	refresh(rebuild = false): Promise<void> {
		this.refreshInProgress ??= this.scan(rebuild)
			.catch((error: unknown) => {
				if (error instanceof IndexUpdatedElsewhere) return this.scan(rebuild)
				throw error
			})
			.finally(() => {
				this.refreshInProgress = undefined
			})
		return this.refreshInProgress
	}

	private onRefreshError: ((error: unknown) => void) | undefined

	startWatching(onError: (error: unknown) => void): void {
		this.onRefreshError = onError
		this.scheduleRefresh()
	}

	private scheduleRefresh(): void {
		if (this.lifetime.signal.aborted) return
		clearTimeout(this.debounce)
		this.debounce = setTimeout(() => {
			// A change during a pass needs a new pass even if the first pass saw it.
			const current = this.refreshInProgress ?? Promise.resolve()
			void current
				.catch(() => {})
				.then(() => this.refresh())
				.catch((error: unknown) => {
					if (!this.lifetime.signal.aborted) this.onRefreshError?.(error)
				})
		}, 500)
		this.debounce.unref()
	}

	private watchDirectory(path: string): void {
		if (!this.onRefreshError || this.watchers.has(path)) return
		if (this.watchers.size >= MAX_WATCHED_DIRECTORIES) return
		try {
			const watcher = watch(path, { persistent: false }, (event, filename) => {
				if (event === 'rename' && filename) {
					const child = join(path, filename)
					this.watchers.get(child)?.close()
					this.watchers.delete(child)
				}
				this.scheduleRefresh()
			})
			this.watchers.set(path, watcher)
			watcher.on('error', () => {
				watcher.close()
				this.watchers.delete(path)
			})
		} catch {
			// A later search still scans folders whose watch could not be opened.
		}
	}

	private async scan(rebuild: boolean): Promise<void> {
		const { db, embedding } = await this.getResources()
		const signal = this.lifetime.signal
		const revision = db.prepare('SELECT value FROM revision WHERE id = 1')
		const initialRevision = revision.get()?.value
		const previous = new Map(
			db
				.prepare('SELECT path, hash FROM files')
				.all()
				.map((row) => [String(row.path), String(row.hash)]),
		)
		db.exec('DELETE FROM pending_files')
		const stage = db.prepare('INSERT INTO pending_files VALUES (?, ?, ?)')
		let changed = 0
		const stageFile = ({ path, hash, blocks }: IndexedFile) => {
			stage.run(path, hash, JSON.stringify(blocks))
			changed += 1
		}
		const pending: { file: IndexedFile; blocks: CodeBlock[] }[] = []
		let pendingSize = 0
		const flush = async () => {
			const texts = pending.flatMap(({ blocks }) => blocks.map((block) => block.code))
			const vectors = await embedding.provider.embed(texts, { signal })
			let index = 0
			for (const { file, blocks } of pending) {
				for (const block of blocks) {
					const vector = vectors[index++]
					if (!vector) throw new Error('An embedding is missing.')
					file.blocks.push({ ...block, vector })
				}
				stageFile(file)
			}
			pending.length = 0
			pendingSize = 0
		}
		const directories = new Set<string>()
		for await (const entry of walkFilesLocally(cliProjectRoot(this.root), {
			includeHidden: true,
			gitignoreOutsideRepo: true,
			withoutSizes: true,
			maxEntries: Number.MAX_SAFE_INTEGER,
			failOnLimit: true,
			signal,
			skipEntry: (path, isDirectory) => {
				if (skipEntry(path, isDirectory)) return true
				return !within(this.root, path) && !(isDirectory && within(path, this.root))
			},
			onDirectory: (path) => {
				directories.add(path)
				this.watchDirectory(path)
			},
		})) {
			const bytes = await sourceBytes(this.root, entry.path)
			signal.throwIfAborted()
			if (!bytes) continue
			const path = relative(this.root, entry.path).split(sep).join('/')
			const hash = digest(bytes)
			const oldHash = previous.get(path)
			previous.delete(path)
			if (hash === oldHash && !rebuild) continue
			let source: string
			try {
				source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
			} catch {
				stageFile({ path, hash, blocks: [] })
				continue
			}
			const blocks = await chunkCode(path, source)
			pending.push({ file: { path, hash, blocks: [] }, blocks })
			pendingSize += blocks.length
			if (pendingSize >= 64 || pending.length >= 64) await flush()
		}
		await flush()
		signal.throwIfAborted()
		this.checkConsent()
		for (const [path, watcher] of this.watchers) {
			if (directories.has(path)) continue
			watcher.close()
			this.watchers.delete(path)
		}

		if (
			changed === 0 &&
			previous.size === 0 &&
			initialRevision !== 0 &&
			revision.get()?.value === initialRevision
		)
			return

		// A second session may publish while this one waits for embeddings.
		// Check the revision before applying the scan's deletions and updates.
		db.exec('BEGIN IMMEDIATE')
		try {
			if (revision.get()?.value !== initialRevision) {
				throw new IndexUpdatedElsewhere(
					'The semantic index changed in another session. Retry the refresh.',
				)
			}
			const remove = db.prepare('DELETE FROM files WHERE path = ?')
			for (const path of previous.keys()) remove.run(path)
			db.exec('INSERT OR REPLACE INTO files SELECT * FROM pending_files; DELETE FROM pending_files')
			db.exec('UPDATE revision SET value = value + 1 WHERE id = 1; COMMIT')
		} catch (error) {
			db.exec('ROLLBACK')
			throw error
		}
	}

	async search(
		query: string,
		path: string | undefined,
		limit: number,
		minimum: number,
		caller?: AbortSignal,
	): Promise<SearchHit[]> {
		const directory = resolve(this.root, path ?? '.')
		if ((path && isAbsolute(path)) || !within(this.root, directory)) {
			throw new Error('Use a project-relative search path.')
		}
		const signal = caller ? AbortSignal.any([caller, this.lifetime.signal]) : this.lifetime.signal
		signal.throwIfAborted()
		const { db, embedding } = await this.getResources()
		await this.refresh()
		signal.throwIfAborted()
		const vector = await embedding.provider.embedQuery(query, { signal })
		signal.throwIfAborted()
		const prefix = relative(this.root, directory).split(sep).join('/')
		const hits: SearchHit[] = []
		for (const row of db.prepare('SELECT path, blocks FROM files').iterate()) {
			const path = String(row.path)
			if (prefix && path !== prefix && !path.startsWith(`${prefix}/`)) continue
			const blocks = JSON.parse(String(row.blocks)) as IndexedBlock[]
			for (const { vector: indexed, ...block } of blocks) {
				if (indexed.length !== vector.length)
					throw new Error('The embedding width changed. Run namzu index rebuild.')
				const score = cosineSimilarity(vector, indexed)
				if (score >= minimum) hits.push({ path, score, ...block })
			}
			// Keep only the best results as the scan progresses.
			if (hits.length > limit * 2) {
				hits.sort(compareHits)
				hits.length = limit
			}
		}
		return hits.sort(compareHits).slice(0, limit)
	}

	async close(): Promise<void> {
		this.lifetime.abort()
		clearTimeout(this.debounce)
		for (const watcher of this.watchers.values()) watcher.close()
		this.watchers.clear()
		await this.refreshInProgress?.catch(() => {})
		const resources = await this.resources?.catch(() => undefined)
		if (resources) {
			await resources.embedding.close()
			resources.db.close()
		}
	}
}

function compareHits(a: SearchHit, b: SearchHit): number {
	return b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine
}
