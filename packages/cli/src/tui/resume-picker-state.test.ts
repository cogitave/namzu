import { generateSessionId } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import type { RecentConversation } from '../integrations/sessions/store.js'
import {
	editLine,
	filterConversations,
	onlyLinkedToPullRequest,
	openingLines,
} from './resume-picker-state.js'

const row = (over: Partial<RecentConversation>): RecentConversation => ({
	id: generateSessionId(),
	title: 'Untitled',
	named: false,
	updatedAt: '2026-10-27T00:00:00Z',
	count: 1,
	...over,
})

describe('filtering the resume list', () => {
	const list = [
		row({ title: 'Build fails', firstPrompt: 'why does the build fail on CI' }),
		row({ title: 'Release notes', firstPrompt: 'draft notes', preview: 'ship it' }),
	]
	it('keeps everything for an empty search', () => {
		expect(filterConversations(list, '  ')).toHaveLength(2)
	})
	it('finds a word in the title, the first message or the last message, any case', () => {
		expect(filterConversations(list, 'RELEASE').map((r) => r.title)).toEqual(['Release notes'])
		expect(filterConversations(list, 'on ci').map((r) => r.title)).toEqual(['Build fails'])
		expect(filterConversations(list, 'ship').map((r) => r.title)).toEqual(['Release notes'])
	})
	it('finds a conversation by the start of its session id', () => {
		const target = list[1] as RecentConversation
		expect(filterConversations(list, target.id).map((r) => r.title)).toEqual(['Release notes'])
		expect(filterConversations(list, target.id.toUpperCase()).map((r) => r.title)).toEqual([
			'Release notes',
		])
	})
	it('does not match a short word inside the session id', () => {
		const ids = [
			row({ id: 'ses_0190fade-0000-7000-8000-000000000001' as never, title: 'Release notes' }),
			row({ id: 'ses_0190beef-0000-7000-8000-000000000002' as never, title: 'Fix login' }),
		]
		expect(filterConversations(ids, 'ses')).toEqual([])
		expect(filterConversations(ids, 'fade')).toEqual([])
		expect(filterConversations(ids, '42')).toEqual([])
		expect(filterConversations(ids, 'ses_0190beef').map((r) => r.title)).toEqual(['Fix login'])
	})
	it('needs every word to match', () => {
		expect(filterConversations(list, 'build ship')).toEqual([])
	})
})

describe('the opening lines', () => {
	it('keeps the first non-empty lines and cuts long ones', () => {
		expect(openingLines('one\n\n two \nthree\nfour', 3)).toEqual(['one', 'two', 'three'])
		expect(openingLines('x'.repeat(10), 3, 5)).toEqual(['xxxx…'])
		expect(openingLines(undefined)).toEqual([])
	})
})

describe('editing a line', () => {
	it('appends printable text and removes the last character on backspace', () => {
		expect(editLine('ab', { input: 'c' })).toBe('abc')
		expect(editLine('ab', { input: '', backspace: true })).toBe('a')
	})
	it('ignores navigation, chords and control bytes', () => {
		expect(editLine('ab', { input: 'a', ctrl: true })).toBeNull()
		expect(editLine('ab', { input: '', upArrow: true })).toBeNull()
		expect(editLine('ab', { input: '\u0007' })).toBeNull()
	})
})

describe('the pull request filter', () => {
	const linked = row({
		title: 'Fix login',
		pr: { number: 42, url: 'https://github.com/acme/widgets/pull/42', repository: 'acme/widgets' },
	})
	const other = row({
		title: 'Tidy docs',
		pr: { number: 7, url: 'https://github.com/acme/widgets/pull/7', repository: 'acme/widgets' },
	})
	const plain = row({ title: 'Chat' })
	const list = [linked, other, plain]

	it('lists every linked conversation and drops the rest', () => {
		expect(onlyLinkedToPullRequest(list, { kind: 'any' }).map((r) => r.title)).toEqual([
			'Fix login',
			'Tidy docs',
		])
	})
	it('narrows to the pull request named', () => {
		expect(
			onlyLinkedToPullRequest(list, { kind: 'number', number: 42 }).map((r) => r.title),
		).toEqual(['Fix login'])
	})
	it('leaves the list alone with no filter', () => {
		expect(onlyLinkedToPullRequest(list, null)).toHaveLength(3)
	})
	it('lets a search find a conversation by its pull request', () => {
		expect(filterConversations(list, 'pr #42').map((r) => r.title)).toEqual(['Fix login'])
		expect(filterConversations(list, 'acme/widgets').map((r) => r.title)).toEqual([
			'Fix login',
			'Tidy docs',
		])
	})
})

it.each(['İKİNCİ', 'ikinci', 'SECOND'])('finds a conversation with %s', (query) => {
	const conversation = row({ title: 'İkinci', firstPrompt: 'Second session' })
	expect(filterConversations([conversation], query)[0]).toBe(conversation)
})
