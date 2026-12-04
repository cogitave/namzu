import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The marker the desktop app writes in its "chats" folder, the working folder of every conversation
 * that has no project. The app owns the folder; this side only recognises it, byte for byte.
 */
export const DESKTOP_CHAT_MARKER = '{"version":1,"kind":"namzu-desktop-chat"}\n'

const SCRATCH_NAME = /^scratch-\d{4}-\d{2}-\d{2}-[0-9a-f]{6}$/

/** True for the app's own chats folder: a real directory carrying exactly the app's marker file. */
export function isDesktopChatFolder(dir: string): boolean {
	try {
		const entry = lstatSync(dir)
		if (!entry.isDirectory() || entry.isSymbolicLink()) return false
		const marker = join(dir, '.desktop-chat.json')
		const file = lstatSync(marker)
		if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1) return false
		return readFileSync(marker, 'utf8') === DESKTOP_CHAT_MARKER
	} catch {
		return false
	}
}

export interface ChatConversationScope {
	/** The conversation's own empty working folder. */
	readonly workspace: string
	/** The conversation's own stored memory. */
	readonly memoryDirectory: string
}

/**
 * The folder and memory of one no-project conversation, inside its session folder. A conversation
 * that already has a log and no scratch folder began before conversations were scoped: it returns
 * `undefined` and keeps the shared chats folder and its memory untouched.
 */
export function chatConversationScope(input: {
	readonly sessionDir: string
	readonly sessionMemoryDir: string
	readonly hasLog: boolean
	readonly today?: Date
}): ChatConversationScope | undefined {
	let existing: string | undefined
	try {
		existing = readdirSync(input.sessionDir).find((name) => SCRATCH_NAME.test(name))
	} catch {
		existing = undefined
	}
	if (!existing && input.hasLog) return undefined
	let name = existing
	if (!name) {
		const day = (input.today ?? new Date()).toISOString().slice(0, 10)
		name = `scratch-${day}-${randomBytes(3).toString('hex')}`
	}
	const workspace = join(input.sessionDir, name)
	mkdirSync(workspace, { recursive: true, mode: 0o700 })
	mkdirSync(input.sessionMemoryDir, { recursive: true, mode: 0o700 })
	return { workspace: realpathSync(workspace), memoryDirectory: input.sessionMemoryDir }
}
