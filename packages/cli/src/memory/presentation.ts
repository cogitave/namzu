import type { RenderedMemoryIndex } from '@namzu/sdk'

import {
	type AppendMemoryResult,
	MEMORY_SECTION_MAX_CHARS,
	type MemoryContent,
	memoryFilePath,
	projectMemoryFilePath,
	userFilePath,
} from './store.js'
import type { TypedNoteResult } from './typed.js'

export const MEMORY_PREVIEW_MAX_CHARS = 2_000
export const MEMORY_PREVIEW_MAX_LINES = 20

export function preview(text: string, path: string): string {
	let end = Math.min(text.length, MEMORY_PREVIEW_MAX_CHARS)
	let position = 0
	for (let line = 0; line < MEMORY_PREVIEW_MAX_LINES; line += 1) {
		const newline = text.indexOf('\n', position)
		if (newline < 0 || newline >= end) break
		if (line === MEMORY_PREVIEW_MAX_LINES - 1) end = newline
		position = newline + 1
	}
	if (end === text.length) return text
	// Do not split a supplementary character at the preview boundary.
	const last = text.charCodeAt(end - 1)
	if (last >= 0xd800 && last <= 0xdbff) end -= 1
	return `${text.slice(0, end)}\n\n[${text.length - end} more characters omitted. Full text: ${path}]`
}

/** Human-facing memory inspection; model prompt instructions belong in composeMemoryPrompt. */
export function renderMemoryReport(
	content: MemoryContent,
	options: { readonly cwd: string; readonly home?: string },
): string {
	const sections: string[] = []
	const add = (label: string, text: string | null, path: string): void => {
		if (text) sections.push(`${label}\n${path}\n\n${preview(text, path)}`)
	}
	if (content.project) add('Project memory', content.project, projectMemoryFilePath(options.cwd))
	add('User memory (all projects)', content.memory, memoryFilePath(options.home))
	add('About you', content.user, userFilePath(options.home))
	sections.push(...formatMemoryDiagnostics(content))
	return sections.length > 0
		? sections.join('\n\n')
		: 'No saved memory. Use /memory add <text> for this project, or /memory --user add <text> for all projects.'
}

/** Operator notices for refused files; these are not model prompt instructions. */
export function formatMemoryDiagnostics(content: MemoryContent): readonly string[] {
	return (content.diagnostics ?? []).map(
		({ path, reason }) => `Memory not loaded: ${path} — ${reason}`,
	)
}

export function renderMemorySaveResult(result: AppendMemoryResult, text: string): string {
	if (!result.appended) return `No memory added (${result.path}). Use /memory add <text>.`
	if (!result.includedInPrompt) {
		return `Saved to ${result.path}, but this note will not be fully included in the next prompt because the section exceeds ${MEMORY_SECTION_MAX_CHARS.toLocaleString('en-US')} characters. Curate that file to include the note.`
	}
	return `Remembered ${result.scope === 'user' ? 'for every project' : 'for this project'} (${result.path}): ${text}`
}

/**
 * What `#note` and `/memory add` say when this folder's stored memory is not
 * open: while the first session is still starting, or when Namzu could not
 * open the folder's saved data. The note is never written into the
 * repository's `.namzu/MEMORY.md` instead; that file is the team's to edit.
 */
export function renderNoteNotSaved(starting: boolean): string {
	return starting
		? 'The note was not saved: this folder’s memory is not open yet. Send it again in a moment.'
		: 'The note was not saved: no stored memory is open for this folder, where notes are kept. To share a note with everyone who works here, add it to .namzu/MEMORY.md yourself.'
}

/** What `#note` and `/memory add` report after writing a typed memory. */
export function renderTypedNoteResult(result: TypedNoteResult, text: string): string {
	if (result.duplicate) {
		return `Already remembered as ${result.name ?? 'an existing memory'}${result.path ? ` (${result.path})` : ''}; nothing new was saved.`
	}
	if (!result.saved) return 'No memory added. Use /memory add <text>.'
	return `Remembered for this project as a ${result.type} memory${result.path ? ` (${result.path})` : ''}: ${text}`
}

/**
 * The stored-memory part of `/memory`, or null when there is none: the index
 * lines every turn carries, then what turns recorded on their own under its
 * own label and count, since those never reach the prompt's index and would
 * otherwise be invisible here.
 */
export function renderStoredMemorySection(
	directory: string,
	index: RenderedMemoryIndex,
	derived?: RenderedMemoryIndex,
): string | null {
	const sections: string[] = []
	if (index.text) {
		sections.push(
			`Stored memories (${index.total}), in every turn's index\n${directory}\n\n${preview(index.text, directory)}`,
		)
	}
	if (derived?.text) {
		sections.push(
			`Recorded by turns (${derived.total}), not in the index; search_memory finds them\n${directory}\n\n${preview(derived.text, directory)}`,
		)
	}
	return sections.length > 0 ? sections.join('\n\n') : null
}

/**
 * The line `/memory` shows while claims wait for a small model: how many, why
 * nothing was written, and how to name one.
 */
export function renderWaitingClaims(count: number, reason: 'no side model' | 'main route'): string {
	const claims = count === 1 ? '1 claim' : `${count} claims`
	const why =
		reason === 'no side model'
			? 'no small model is set'
			: 'the small model route would be the conversation’s own model'
	return `${claims} learned in recent turns ${count === 1 ? 'is' : 'are'} waiting for a small model (${why}). Nothing is written from them until one is named: name one with the smallModel setting (a provider/model, also NAMZU_SMALL_MODEL), and they are curated on the next drain.`
}
