import { execFile } from 'node:child_process'
import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { hostGitEnv } from '@namzu/sdk'
import { type BlobRef, type SkipReason, hashBytes } from './manifest.js'

const run = promisify(execFile)
const MAX_PATHS = 6_000
const SCAN_BATCH_SIZE = 32
const MAX_LIST_BYTES = 1024 * 1024
export const CHECKPOINT_MAX_BYTES = 8 * 1024 * 1024

export interface WorkspaceBudget {
	readonly bytes: number
	readonly ms: number
}

export type WorkspaceFile = { ref: BlobRef; data: Buffer } | SkipReason | null

export interface WorkspaceSnapshot {
	readonly files: Map<string, WorkspaceFile>
	readonly ignored: ReadonlySet<string>
}

function limit(value: string | undefined, fallback: number, max: number): number {
	const number = Number(value)
	return Number.isSafeInteger(number) && number > 0 ? Math.min(number, max) : fallback
}

export function workspaceBudget(): WorkspaceBudget | undefined {
	if (process.env.NAMZU_CHECKPOINT_WORKSPACE === '0') return undefined
	return {
		bytes: limit(process.env.NAMZU_CHECKPOINT_WORKSPACE_BYTES, 64 * 1024 * 1024, 128 * 1024 * 1024),
		ms: limit(process.env.NAMZU_CHECKPOINT_WORKSPACE_MS, 2_000, 10_000),
	}
}

export function workspaceFileRef(file: WorkspaceFile): BlobRef | null {
	return file === null || typeof file === 'string' ? null : file.ref
}

export function sameWorkspaceState(a: BlobRef | null, b: BlobRef | null): boolean {
	return a === null || b === null ? a === b : a.sha256 === b.sha256 && a.mode === b.mode
}

export function wasIgnored(paths: ReadonlySet<string>, path: string): boolean {
	let prefix = ''
	for (const part of path.split('/')) {
		if (paths.has(prefix + part) || paths.has(`${prefix}${part}/`)) return true
		prefix += `${part}/`
	}
	return false
}

export async function scanWorkspace(
	cwd: string,
	historyRoot: string,
	budget: WorkspaceBudget,
	before?: WorkspaceSnapshot,
): Promise<WorkspaceSnapshot> {
	const deadline = performance.now() + budget.ms
	const remaining = () => {
		const ms = Math.ceil(deadline - performance.now())
		if (ms <= 0) throw new Error('Workspace snapshot time limit reached.')
		return ms
	}
	const list = async (...args: string[]) => {
		const { stdout } = await run('git', ['ls-files', '-z', ...args, '--', '.'], {
			cwd,
			env: hostGitEnv(),
			timeout: remaining(),
			maxBuffer: MAX_LIST_BYTES,
			encoding: 'buffer',
			windowsHide: true,
		})
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
			.decode(stdout)
			.split('\0')
			.filter(Boolean)
	}
	const visible = new Set(await list('--cached', '--others', '--exclude-standard'))
	// A file that becomes visible after changing ignore rules is only a creation
	// if it did not already exist in an ignored path.
	const ignored = before
		? before.ignored
		: new Set(await list('--others', '--ignored', '--exclude-standard', '--directory'))
	const paths = new Set([...(before?.files.keys() ?? []), ...visible])
	if (paths.size + ignored.size > MAX_PATHS)
		throw new Error('Workspace snapshot path limit reached.')

	const files = new Map<string, WorkspaceFile>()
	let bytes = 0
	const pathsInOrder = [...paths]
	for (let offset = 0; offset < pathsInOrder.length; offset += SCAN_BATCH_SIZE) {
		remaining()
		const batch = pathsInOrder.slice(offset, offset + SCAN_BATCH_SIZE)
		const candidates = await Promise.all(
			batch.map(async (rel) => {
				const path = resolve(cwd, rel)
				const inside = relative(cwd, path)
				if (
					!inside ||
					inside === '..' ||
					inside.startsWith(`..${sep}`) ||
					isAbsolute(inside) ||
					path === historyRoot ||
					path.startsWith(historyRoot + sep) ||
					inside.split(sep).includes('.git')
				)
					return 'outside-cwd' as const
				return inspectWorkspaceFile(path)
			}),
		)
		remaining()
		const read = candidates.map(async (candidate): Promise<WorkspaceFile> => {
			if (!candidate || typeof candidate === 'string') return candidate
			const { path, st } = candidate
			if (st.size > budget.bytes - bytes) return 'snapshot-failed'
			bytes += st.size
			return readWorkspaceFile(path, st)
		})
		const contents = await Promise.all(read)
		for (const [index, rel] of batch.entries()) files.set(rel, contents[index] ?? null)
	}
	remaining()
	return { files, ignored }
}

async function inspectWorkspaceFile(
	path: string,
): Promise<{ path: string; st: Stats } | SkipReason | null> {
	try {
		const st = await lstat(path)
		if (!st.isFile() || (await realpath(path).catch(() => undefined)) !== path)
			return 'snapshot-failed'
		if (st.size > CHECKPOINT_MAX_BYTES) return 'too-large'
		return { path, st }
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'snapshot-failed'
	}
}

async function readWorkspaceFile(path: string, st: Stats): Promise<WorkspaceFile> {
	try {
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
		try {
			const start = await file.stat()
			if (
				!start.isFile() ||
				start.dev !== st.dev ||
				start.ino !== st.ino ||
				start.size !== st.size ||
				(await realpath(path)) !== path
			)
				return 'snapshot-failed'
			const data = Buffer.allocUnsafe(start.size)
			const { bytesRead } = await file.read(data, 0, data.length, 0)
			const end = await file.stat()
			if (
				bytesRead !== start.size ||
				end.size !== start.size ||
				end.mtimeMs !== start.mtimeMs ||
				end.ctimeMs !== start.ctimeMs ||
				(await realpath(path)) !== path
			)
				return 'snapshot-failed'
			return {
				ref: { sha256: hashBytes(data), size: data.byteLength, mode: end.mode & 0o7777 },
				data,
			}
		} finally {
			await file.close()
		}
	} catch {
		return 'snapshot-failed'
	}
}
