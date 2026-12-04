import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	DESKTOP_CHAT_MARKER,
	chatConversationScope,
	isDesktopChatFolder,
} from './desktop-chat-workspace.js'

let root: string
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-chat-scope-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const input = (id: string, hasLog = false) => ({
	sessionDir: join(root, id),
	sessionMemoryDir: join(root, id, 'memory'),
	hasLog,
})

describe('isDesktopChatFolder', () => {
	it('accepts only a folder with the app marker', () => {
		const chats = join(root, 'chats')
		mkdirSync(chats)
		expect(isDesktopChatFolder(chats)).toBe(false)
		writeFileSync(join(chats, '.desktop-chat.json'), '{}')
		expect(isDesktopChatFolder(chats)).toBe(false)
		writeFileSync(join(chats, '.desktop-chat.json'), DESKTOP_CHAT_MARKER)
		expect(isDesktopChatFolder(chats)).toBe(true)
		expect(isDesktopChatFolder(join(root, 'missing'))).toBe(false)
	})
})

describe('chatConversationScope', () => {
	it('gives a new conversation its own empty folder and memory', () => {
		const scope = chatConversationScope({ ...input('a'), today: new Date('2026-12-04T10:00:00Z') })
		expect(scope?.workspace).toMatch(/scratch-2026-12-04-[0-9a-f]{6}$/)
		expect(readdirSync(scope?.workspace ?? '')).toEqual([])
		expect(existsSync(join(root, 'a', 'memory'))).toBe(true)
	})
	it('finds the same folder again on resume, and two conversations never share', () => {
		const first = chatConversationScope(input('a'))
		const again = chatConversationScope(input('a', true))
		const other = chatConversationScope(input('b'))
		expect(again?.workspace).toBe(first?.workspace)
		expect(other?.workspace).not.toBe(first?.workspace)
		expect(other?.memoryDirectory).not.toBe(first?.memoryDirectory)
	})
	it('leaves a conversation that began before scoping on the shared folder', () => {
		expect(chatConversationScope(input('old', true))).toBeUndefined()
		expect(existsSync(join(root, 'old'))).toBe(false)
	})
})
