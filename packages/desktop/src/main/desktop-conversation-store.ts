import { createHash, randomUUID } from 'node:crypto'
import {
	closeSync,
	fstatSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { ImageAttachment } from '@namzu/sdk'
import { MAX_ATTACHMENT_BYTES } from '../shared/attachment-limits.js'
import type { AttachmentView, ConversationView, DraftSettings } from '../shared/protocol.js'
import { isReviewModeId } from '../shared/review-modes.js'
import {
	type SidebarFilter,
	type SidebarSectionId,
	collapsedSectionsFrom,
	sidebarFilterFrom,
} from '../shared/sidebar-sections.js'
import { type AdmittedAttachment, admitAttachment, validateAttachmentBatch } from './attachments.js'
import { projectDraftOwner } from './project-draft-owner.js'

export interface SavedDesktopConversation {
	view: ConversationView
	runtimeSessionId: string
	hasPrompted: boolean
	draft: string
	draftSettings?: DraftSettings
	providerSelection?: { provider: string; model?: string }
}
export interface SavedDesktopProjectDraft {
	ownerId: string
	draft: string
	draftSettings?: DraftSettings
}
export interface SavedDesktopAttachment extends AdmittedAttachment {
	ownerId: string
	draft: true
}
export interface SavedArchivedDraft {
	sessionId: string
	projectId: string
	draft: string
	draftSettings?: DraftSettings
}
export interface DesktopConversationSnapshot {
	version: 1
	projects: { id: string; path: string }[]
	conversations: SavedDesktopConversation[]
	projectDrafts: SavedDesktopProjectDraft[]
	archivedDrafts?: SavedArchivedDraft[]
	conversationTitles?: Record<string, string>
	attachments: SavedDesktopAttachment[]
	/** The model last picked per engine, so a new conversation continues from it. */
	lastModels?: Record<string, SavedLastModel>
	/** Pals the person has messaged and not opened since; the sidebar's "New message" marker. */
	unreadPals?: string[]
	/** Sidebar sections the person folded away; absent means every section is open. */
	collapsedSections?: SidebarSectionId[]
	sidebarFilter?: SidebarFilter
}
export interface SavedLastModel {
	provider: string
	model: string
	label?: string
}

const MAX_FILE_BYTES = 48 * 1024 * 1024
const MAX_SAVED_ATTACHMENT_BYTES = 24 * 1024 * 1024
const MAX_DRAFT_CHARACTERS = 1_000_000
const METADATA_FILE = 'desktop-conversations.json'
const ATTACHMENT_FILE = /^desktop-draft-attachments\.[a-f0-9]{64}\.json$/
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
	if (
		!value ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		(Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) ||
		Object.keys(value).some((key) => !keys.includes(key))
	)
		throw new Error('Invalid saved desktop conversation data.')
	return value as Record<string, unknown>
}
function string(value: unknown, maximum: number, nonempty = true): string {
	if (typeof value !== 'string' || value.length > maximum || (nonempty && !value.trim()))
		throw new Error('Invalid saved desktop conversation string.')
	return value
}
function preset(value: unknown): 'default' {
	if (value !== 'default') throw new Error('Invalid saved model preset.')
	return value
}
function id(value: unknown): string {
	const result = string(value, 1024)
	if (
		Array.from(result).some(
			(character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
		)
	)
		throw new Error('Invalid saved desktop identity.')
	return result
}
function array(value: unknown, maximum: number): unknown[] {
	if (!Array.isArray(value) || value.length > maximum)
		throw new Error('Invalid saved desktop conversation list.')
	return value
}
function settings(input: unknown): DraftSettings {
	const value = record(input, ['choice', 'options', 'autoRouting', 'modelPending'])
	const result: DraftSettings = {}
	if (value.modelPending !== undefined) {
		if (value.modelPending !== true) throw new Error('Invalid saved pending model choice.')
		result.modelPending = true
	}
	if (value.autoRouting !== undefined) {
		if (typeof value.autoRouting !== 'boolean') throw new Error('Invalid saved Auto choice.')
		result.autoRouting = value.autoRouting
	}
	if (value.choice !== undefined) {
		const choice = record(value.choice, ['provider', 'model', 'label', 'preset'])
		result.choice = {
			provider: string(choice.provider, 400),
			model: string(choice.model, 400),
			...(choice.label === undefined ? {} : { label: string(choice.label, 400, false) }),
			...(choice.preset === undefined ? {} : { preset: preset(choice.preset) }),
		}
	}
	if (value.options !== undefined) {
		const options = record(value.options, ['effort', 'permissionMode', 'hypermode', 'speed'])
		if (options.effort !== undefined && !EFFORTS.includes(string(options.effort, 20)))
			throw new Error('Invalid saved reasoning effort.')
		if (options.permissionMode !== undefined && !isReviewModeId(string(options.permissionMode, 20)))
			throw new Error('Invalid saved permission mode.')
		if (options.hypermode !== undefined && typeof options.hypermode !== 'boolean')
			throw new Error('Invalid saved hypermode choice.')
		const { speed } = options
		if (speed !== undefined && speed !== 'fast' && speed !== 'ultrafast')
			throw new Error('Invalid saved speed choice.')
		result.options = {
			...(speed !== undefined ? { speed } : {}),
			...(options.hypermode === undefined ? {} : { hypermode: options.hypermode }),
			...(options.effort === undefined
				? {}
				: {
						effort: options.effort as NonNullable<DraftSettings['options']>['effort'],
					}),
			...(options.permissionMode === undefined
				? {}
				: {
						permissionMode: options.permissionMode as NonNullable<
							DraftSettings['options']
						>['permissionMode'],
					}),
		}
	}
	return result
}
function conversation(input: unknown): SavedDesktopConversation {
	const value = record(input, [
		'view',
		'runtimeSessionId',
		'hasPrompted',
		'draft',
		'draftSettings',
		'providerSelection',
	])
	const view = record(value.view, [
		'id',
		'projectId',
		'title',
		'updatedAt',
		'palId',
		'harness',
		'palGreeting',
		'pinned',
		'closedWhileRunning',
		'replied',
	])
	const greeting =
		view.palGreeting === undefined ? undefined : record(view.palGreeting, ['id', 'text'])
	if (greeting && view.palId === undefined) throw new Error('A greeting must belong to a Pal.')
	const updatedAt = string(view.updatedAt, 100)
	if (!Number.isFinite(Date.parse(updatedAt))) throw new Error('Invalid saved conversation date.')
	if (
		view.harness !== undefined &&
		!['namzu', 'codex-cli', 'claude-code'].includes(string(view.harness, 30))
	)
		throw new Error('Invalid saved conversation harness.')
	if (view.pinned !== undefined && (view.pinned !== true || view.palId !== undefined))
		throw new Error('Invalid saved conversation pin.')
	if (typeof value.hasPrompted !== 'boolean') throw new Error('Invalid saved conversation state.')
	const result: SavedDesktopConversation = {
		view: {
			id: id(view.id),
			projectId: id(view.projectId),
			title: string(view.title, 4000, false),
			updatedAt,
			...(view.palId === undefined ? {} : { palId: id(view.palId) }),
			...(greeting
				? { palGreeting: { id: id(greeting.id), text: string(greeting.text, 4000) } }
				: {}),
			...(view.harness === undefined
				? {}
				: { harness: view.harness as ConversationView['harness'] }),
			...(view.pinned === true ? { pinned: true as const } : {}),
			...(view.closedWhileRunning === true ? { closedWhileRunning: true as const } : {}),
			...(view.replied === true ? { replied: true as const } : {}),
		},
		runtimeSessionId: id(value.runtimeSessionId),
		hasPrompted: value.hasPrompted,
		draft: string(value.draft, 50_000, false),
		...(value.draftSettings === undefined ? {} : { draftSettings: settings(value.draftSettings) }),
	}
	if (result.view.id.startsWith('project:')) throw new Error('Invalid saved conversation identity.')
	if (value.providerSelection !== undefined) {
		const selection = record(value.providerSelection, ['provider', 'model'])
		result.providerSelection = {
			provider: string(selection.provider, 400),
			...(selection.model === undefined ? {} : { model: string(selection.model, 400) }),
		}
	}
	return result
}
function lastModels(input: unknown): Record<string, SavedLastModel> {
	if (!input || typeof input !== 'object' || Array.isArray(input))
		throw new Error('Invalid saved last models.')
	const entries = Object.entries(input)
	if (entries.length > 32) throw new Error('Invalid saved last models.')
	return Object.fromEntries(
		entries.map(([engine, value]) => {
			const item = record(value, ['provider', 'model', 'label'])
			return [
				string(engine, 64),
				{
					provider: string(item.provider, 400),
					model: string(item.model, 400),
					...(item.label === undefined ? {} : { label: string(item.label, 400, false) }),
				},
			]
		}),
	)
}
function unreadPals(input: unknown): string[] {
	const ids = array(input, 1024).map(id)
	if (new Set(ids).size !== ids.length) throw new Error('Duplicate saved unread Pal.')
	return ids
}
function archivedDrafts(
	input: unknown,
	projectIds: ReadonlySet<string>,
	activeIds: ReadonlySet<string>,
): SavedArchivedDraft[] {
	if (!Array.isArray(input) || input.length > 16_384) return []
	const drafts = new Map<string, SavedArchivedDraft>()
	for (const entry of input) {
		try {
			const item = record(entry, ['sessionId', 'projectId', 'draft', 'draftSettings'])
			const sessionId = id(item.sessionId)
			const projectId = id(item.projectId)
			if (
				sessionId.startsWith('project:') ||
				activeIds.has(sessionId) ||
				!projectIds.has(projectId)
			)
				continue
			drafts.set(sessionId, {
				sessionId,
				projectId,
				draft: string(item.draft, 50_000, false),
				...(item.draftSettings === undefined
					? {}
					: { draftSettings: settings(item.draftSettings) }),
			})
		} catch {
			// An unrecognized archived draft does not prevent active drafts from loading.
		}
	}
	return [...drafts.values()]
}
function conversationTitles(input: unknown): Record<string, string> {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) return {}
	const titles = new Map<string, string>()
	for (const [key, value] of Object.entries(input).slice(0, 16_384)) {
		try {
			if (typeof value === 'string' && value.trim()) titles.set(id(key), string(value, 200))
		} catch {
			// A malformed title must not prevent the rest of the conversation state from loading.
		}
	}
	return Object.fromEntries(titles)
}
function metadata(input: unknown): Omit<DesktopConversationSnapshot, 'attachments'> {
	const value = record(input, [
		'version',
		'projects',
		'conversations',
		'projectDrafts',
		'archivedDrafts',
		'conversationTitles',
		'lastModels',
		'unreadPals',
		'collapsedSections',
		'sidebarFilter',
		'attachments',
	])
	if (value.version !== 1) throw new Error('Unsupported saved desktop conversation version.')
	const projects = array(value.projects, 256).map((input) => {
		const item = record(input, ['id', 'path'])
		const path = string(item.path, 8192)
		if (path.includes('\u0000')) throw new Error('Invalid saved project path.')
		return { id: id(item.id), path }
	})
	const projectIds = new Set(projects.map((item) => item.id))
	if (
		projectIds.size !== projects.length ||
		new Set(projects.map((item) => item.path)).size !== projects.length
	)
		throw new Error('Duplicate saved project.')
	const conversations = array(value.conversations, 16_384).map(conversation)
	if (new Set(conversations.map((item) => item.view.id)).size !== conversations.length)
		throw new Error('Duplicate saved conversation.')
	for (const item of conversations)
		if (!projectIds.has(item.view.projectId)) throw new Error('Unknown saved conversation project.')
	const projectDrafts = array(value.projectDrafts, 32_768).map((input) => {
		const item = record(input, ['ownerId', 'draft', 'draftSettings'])
		const ownerId = id(item.ownerId)
		const owner = projectDraftOwner(ownerId)
		if (!owner || !projectIds.has(owner.projectId))
			throw new Error('Unknown saved project draft owner.')
		return {
			ownerId,
			draft: string(item.draft, 50_000, false),
			...(item.draftSettings === undefined ? {} : { draftSettings: settings(item.draftSettings) }),
		}
	})
	if (new Set(projectDrafts.map((item) => item.ownerId)).size !== projectDrafts.length)
		throw new Error('Duplicate saved project draft.')
	if (
		[...conversations, ...projectDrafts].reduce((sum, item) => sum + item.draft.length, 0) >
		MAX_DRAFT_CHARACTERS
	)
		throw new Error('Saved desktop drafts are too large.')
	const archived = archivedDrafts(
		value.archivedDrafts,
		projectIds,
		new Set(conversations.map((item) => item.view.id)),
	)
	const collapsed = collapsedSectionsFrom(value.collapsedSections)
	const filter = sidebarFilterFrom(value.sidebarFilter)
	const titles = conversationTitles(value.conversationTitles)
	return {
		version: 1,
		projects,
		conversations,
		projectDrafts,
		...(archived.length ? { archivedDrafts: archived } : {}),
		...(Object.keys(titles).length ? { conversationTitles: titles } : {}),
		...(value.lastModels === undefined ? {} : { lastModels: lastModels(value.lastModels) }),
		...(value.unreadPals === undefined ? {} : { unreadPals: unreadPals(value.unreadPals) }),
		...(filter === 'all' ? {} : { sidebarFilter: filter }),
		...(collapsed.length ? { collapsedSections: collapsed } : {}),
	}
}
function attachment(input: unknown): SavedDesktopAttachment {
	const value = record(input, ['ownerId', 'view', 'draft', 'image', 'text'])
	const view = record(value.view, ['id', 'name', 'kind', 'size', 'mediaType', 'preview'])
	if (value.draft !== true || (view.kind !== 'image' && view.kind !== 'text'))
		throw new Error('Invalid saved draft attachment.')
	if (
		!Number.isSafeInteger(view.size) ||
		(view.size as number) < 1 ||
		(view.size as number) > MAX_ATTACHMENT_BYTES
	)
		throw new Error('Invalid saved attachment size.')
	let bytes: Buffer
	if (view.kind === 'image') {
		if (value.text !== undefined) throw new Error('Invalid saved image attachment.')
		const image = record(value.image, ['type', 'data', 'mediaType'])
		if (image.type !== undefined && image.type !== 'image')
			throw new Error('Invalid saved image type.')
		const data = string(image.data, 4 * 1024 * 1024)
		bytes = Buffer.from(data, 'base64')
		if (bytes.toString('base64') !== data || image.mediaType !== view.mediaType)
			throw new Error('Invalid saved attachment encoding.')
	} else {
		if (value.image !== undefined || view.preview !== undefined)
			throw new Error('Invalid saved text attachment.')
		bytes = Buffer.from(string(value.text, 128 * 1024, false), 'utf8')
		// TextDecoder removes an initial UTF-8 BOM at admission; retain the original byte count.
		if (view.size === bytes.length + 3) bytes = Buffer.concat([Buffer.from([239, 187, 191]), bytes])
	}
	const admitted = admitAttachment({ name: string(view.name, 180), bytes })
	if (
		admitted.view.name !== view.name ||
		admitted.view.kind !== view.kind ||
		admitted.view.size !== view.size ||
		admitted.view.mediaType !== view.mediaType ||
		(view.preview !== undefined && admitted.view.preview !== view.preview) ||
		(view.kind === 'text' && admitted.text !== value.text)
	)
		throw new Error('Saved attachment does not match its content.')
	return {
		...admitted,
		ownerId: id(value.ownerId),
		draft: true,
		view: { ...admitted.view, id: id(view.id) },
	}
}
function validateOwners(snapshot: DesktopConversationSnapshot): void {
	const sessions = new Set([
		...snapshot.conversations.map((item) => item.view.id),
		...(snapshot.archivedDrafts ?? []).map((item) => item.sessionId),
	])
	const projects = new Set(snapshot.projects.map((item) => item.id))
	const ids = new Set<string>()
	const batches = new Map<string, SavedDesktopAttachment[]>()
	let bytes = 0
	for (const file of snapshot.attachments) {
		const owner = projectDraftOwner(file.ownerId)
		if (owner ? !projects.has(owner.projectId) : !sessions.has(file.ownerId))
			throw new Error('Unknown saved attachment owner.')
		if (ids.has(file.view.id)) throw new Error('Duplicate saved attachment.')
		ids.add(file.view.id)
		bytes += file.view.size
		if (bytes > MAX_SAVED_ATTACHMENT_BYTES) throw new Error('Saved attachments are too large.')
		const batch = batches.get(file.ownerId) ?? []
		batch.push(file)
		batches.set(file.ownerId, batch)
	}
	for (const batch of batches.values()) validateAttachmentBatch(batch)
}
function parsed(input: unknown): DesktopConversationSnapshot {
	const value = record(input, [
		'version',
		'projects',
		'conversations',
		'projectDrafts',
		'archivedDrafts',
		'conversationTitles',
		'lastModels',
		'unreadPals',
		'collapsedSections',
		'sidebarFilter',
		'attachments',
	])
	const result = {
		...metadata(value),
		attachments: array(value.attachments, 131_072).map(attachment),
	}
	validateOwners(result)
	return result
}
/** Strictly validates durable drafts, never queued prompts, approval state or runtime authority. */
export function parseDesktopConversationSnapshot(
	input: unknown,
): DesktopConversationSnapshot | null {
	try {
		return parsed(input)
	} catch {
		return null
	}
}

function sameAttachments(input: unknown[], previous: SavedDesktopAttachment[]): boolean {
	if (input.length !== previous.length) return false
	return input.every((input, at) => {
		try {
			const value = record(input, ['ownerId', 'view', 'draft', 'image', 'text'])
			const view = record(value.view, ['id', 'name', 'kind', 'size', 'mediaType', 'preview'])
			const before = previous[at] as SavedDesktopAttachment
			if (
				value.ownerId !== before.ownerId ||
				value.draft !== true ||
				value.text !== before.text ||
				['id', 'name', 'kind', 'size', 'mediaType', 'preview'].some(
					(key) => view[key] !== before.view[key as keyof AttachmentView],
				)
			)
				return false
			if (value.image === undefined) return before.image === undefined
			const image = record(value.image, ['type', 'data', 'mediaType'])
			return (
				before.image !== undefined &&
				['type', 'data', 'mediaType'].every(
					(key) => image[key] === before.image?.[key as keyof ImageAttachment],
				)
			)
		} catch {
			return false
		}
	})
}
function cloneAttachments(files: SavedDesktopAttachment[]): SavedDesktopAttachment[] {
	return files.map((file) => ({
		...file,
		view: { ...file.view },
		...(file.image ? { image: { ...file.image } } : {}),
	}))
}
function readJson(path: string): unknown {
	const descriptor = openSync(path, 'r')
	try {
		const info = fstatSync(descriptor)
		if (!info.isFile() || info.size > MAX_FILE_BYTES)
			throw new Error('Saved desktop file is too large.')
		const buffer = Buffer.alloc(Math.min(info.size + 1, MAX_FILE_BYTES + 1))
		let size = 0
		while (size < buffer.length) {
			const read = readSync(descriptor, buffer, size, buffer.length - size, null)
			if (!read) break
			size += read
		}
		if (size > info.size) throw new Error('Saved desktop file changed while reading.')
		return JSON.parse(buffer.subarray(0, size).toString('utf8'))
	} finally {
		closeSync(descriptor)
	}
}
function atomicWrite(path: string, data: string): void {
	if (Buffer.byteLength(data) > MAX_FILE_BYTES) throw new Error('Saved desktop file is too large.')
	const temporary = `${path}.${randomUUID()}.tmp`
	let descriptor: number | undefined
	try {
		descriptor = openSync(temporary, 'wx', 0o600)
		writeFileSync(descriptor, data, 'utf8')
		fsyncSync(descriptor)
		closeSync(descriptor)
		descriptor = undefined
		renameSync(temporary, path)
	} finally {
		if (descriptor !== undefined) closeSync(descriptor)
		try {
			unlinkSync(temporary)
		} catch {}
	}
}

/** Main-owned local persistence. Image bytes are encoded only when draft attachments change. */
export class DesktopConversationStore {
	private cachedAttachments: SavedDesktopAttachment[] = []
	private cachedAttachmentFile?: string
	private committedMetadata?: string
	constructor(private readonly directory: string) {}
	read(): DesktopConversationSnapshot | undefined {
		// Any explicit read retires the last commit assumption, even if the
		// current file is missing or invalid and needs to be repaired.
		this.committedMetadata = undefined
		let input: unknown
		try {
			input = readJson(join(this.directory, METADATA_FILE))
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
			throw error
		}
		const value = record(input, [
			'version',
			'projects',
			'conversations',
			'projectDrafts',
			'archivedDrafts',
			'conversationTitles',
			'lastModels',
			'unreadPals',
			'collapsedSections',
			'sidebarFilter',
			'attachmentFile',
		])
		if (
			(value.version === 1 && 'archivedDrafts' in value) ||
			(value.version !== 3 && 'conversationTitles' in value) ||
			(value.version !== 1 && value.version !== 2 && value.version !== 3)
		)
			throw new Error('Unsupported saved desktop conversation version.')
		let attachments: unknown[] = []
		let attachmentFile: string | undefined
		if (value.attachmentFile !== undefined) {
			attachmentFile = string(value.attachmentFile, 120)
			if (!ATTACHMENT_FILE.test(attachmentFile)) throw new Error('Invalid saved attachment file.')
			const blob = record(readJson(join(this.directory, attachmentFile)), [
				'version',
				'attachments',
			])
			if (blob.version !== 1) throw new Error('Unsupported saved attachment version.')
			attachments = array(blob.attachments, 131_072)
		}
		const saved = metadata({
			version: 1,
			projects: value.projects,
			conversations: value.conversations,
			projectDrafts: value.projectDrafts,
			lastModels: value.lastModels,
			unreadPals: value.unreadPals,
			collapsedSections: value.collapsedSections,
			sidebarFilter: value.sidebarFilter,
			archivedDrafts: value.version !== 1 ? value.archivedDrafts : undefined,
			conversationTitles: value.conversationTitles,
		})
		const sessionIds = new Set([
			...saved.conversations.map((item) => item.view.id),
			...(saved.archivedDrafts ?? []).map((item) => item.sessionId),
		])
		const storedFiles = attachments.map(attachment)
		const files = storedFiles.filter(
			(file) =>
				value.version === 1 || projectDraftOwner(file.ownerId) || sessionIds.has(file.ownerId),
		)
		const snapshot = { ...saved, attachments: files }
		validateOwners(snapshot)
		this.cachedAttachments = cloneAttachments(storedFiles)
		this.cachedAttachmentFile = attachmentFile
		return snapshot
	}
	write(input: DesktopConversationSnapshot): void {
		const value = record(input, [
			'version',
			'projects',
			'conversations',
			'projectDrafts',
			'archivedDrafts',
			'conversationTitles',
			'lastModels',
			'unreadPals',
			'collapsedSections',
			'sidebarFilter',
			'attachments',
		])
		const incoming = array(value.attachments, 131_072)
		const attachmentsChanged = !sameAttachments(incoming, this.cachedAttachments)
		const attachments = attachmentsChanged
			? incoming.map(attachment)
			: cloneAttachments(this.cachedAttachments)
		const snapshot = { ...metadata(input), attachments }
		validateOwners(snapshot)
		mkdirSync(this.directory, { recursive: true, mode: 0o700 })
		let attachmentFile = this.cachedAttachmentFile
		if (attachmentsChanged || attachments.length > 0 !== Boolean(attachmentFile)) {
			if (attachments.length) {
				const data = `${JSON.stringify({
					version: 1,
					attachments: attachments.map((file) => {
						const { preview: _preview, ...view } = file.view
						return { ...file, view }
					}),
				})}\n`
				attachmentFile = `desktop-draft-attachments.${createHash('sha256').update(data).digest('hex')}.json`
				atomicWrite(join(this.directory, attachmentFile), data)
			} else attachmentFile = undefined
		}
		const { attachments: _attachments, ...saved } = snapshot
		const content = `${JSON.stringify({ ...saved, version: saved.conversationTitles ? 3 : saved.archivedDrafts ? 2 : 1, ...(attachmentFile ? { attachmentFile } : {}) })}\n`
		if (content !== this.committedMetadata) {
			atomicWrite(join(this.directory, METADATA_FILE), content)
			// Only a completed atomic commit can authorize skipping an identical write.
			this.committedMetadata = content
		}
		const previousFile = this.cachedAttachmentFile
		this.cachedAttachments = cloneAttachments(attachments)
		this.cachedAttachmentFile = attachmentFile
		if (previousFile && previousFile !== attachmentFile) {
			// Metadata already committed. A failed cleanup leaves an unreferenced private blob.
			try {
				unlinkSync(join(this.directory, previousFile))
			} catch {}
		}
	}
}
