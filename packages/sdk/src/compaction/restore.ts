import { resolve as resolvePath } from 'node:path'

import { CHARS_PER_TOKEN } from '../constants/limits.js'
import { LOG_SECRET_PATTERNS } from '../constants/secret-patterns.js'
import type { Message } from '../types/message/index.js'
import {
	CARRY_MAX_SKILLS,
	CARRY_SKILLS_TOTAL_TOKENS,
	CARRY_SKILLS_WINDOW_SHARE,
	CARRY_SKILL_TOKENS,
	type RenderedSkills,
	isForkedSkillReport,
	renderLoadedSkills,
	skillResultBody,
} from './loaded-skills.js'
import type { WorkingStateManager } from './manager.js'
import { isCompactionMessage } from './summary.js'
import { isClearedToolResult } from './tool-result-editing.js'
import type { WorkingState } from './types.js'

/**
 * What a compaction puts back after the summary.
 *
 * A summary says a skill was loaded and a file was read; it cannot give the
 * model the skill's steps or the file's lines, so the next step either guesses
 * from a paraphrase or loads and reads the same things again. This puts the
 * most recent of each back, verbatim, inside fixed caps — and inside a share
 * of the window, so a small window is not refilled by the thing that was meant
 * to free it.
 */

/** Skills restored per pass, most recent first. */
export const RESTORE_MAX_SKILLS = CARRY_MAX_SKILLS
/** Tokens of one restored skill. */
export const RESTORE_SKILL_TOKENS = CARRY_SKILL_TOKENS
/** Tokens of all restored skills together. */
export const RESTORE_SKILLS_TOTAL_TOKENS = CARRY_SKILLS_TOTAL_TOKENS
/** Files restored per pass, most recent first. */
export const RESTORE_MAX_FILES = 5
/** Tokens of one restored file. */
export const RESTORE_FILE_TOKENS = 5_000
/** Tokens of all restored files together. */
export const RESTORE_FILES_TOTAL_TOKENS = 50_000
/** The share of the window all restored files may take. */
export const RESTORE_FILES_WINDOW_SHARE = 0.1
/** The share of the window all restored skills may take. */
export const RESTORE_SKILLS_WINDOW_SHARE = CARRY_SKILLS_WINDOW_SHARE

const CUT_MARKER = '\n… [cut to fit the restore budget]'

function isInstructionPath(path: string): boolean {
	const normal = path.replace(/\\/g, '/')
	const name = normal.slice(normal.lastIndexOf('/') + 1)
	return name === 'AGENTS.md' || name === 'AGENTS.local.md' || normal.includes('/.namzu/rules/')
}

function resolveAgainst(path: string, workingDirectory: string | undefined): string {
	return workingDirectory ? resolvePath(workingDirectory, path) : path
}

function isPlanPath(path: string): boolean {
	return /(^|\/)plans\/plan\.md$/.test(path.replace(/\\/g, '/'))
}

/**
 * Note a finished tool call, if it is one whose result a compaction restores.
 * Called with the call's input and the text the model was shown.
 */
export function recordRestorable(
	manager: WorkingStateManager,
	call: {
		readonly toolName: string
		readonly input: unknown
		readonly output: string
		readonly success: boolean
		/** The read was answered as unchanged: the body is already stored from the earlier read. */
		readonly unchanged?: boolean
		/** Resolves a relative path, so one file is one entry however the model spelled it. */
		readonly workingDirectory?: string
	},
): void {
	const input =
		typeof call.input === 'object' && call.input !== null
			? (call.input as Record<string, unknown>)
			: undefined
	if (!input) return
	if (call.toolName === 'skill') {
		if (!call.success || typeof input.name !== 'string') return
		// A cleared result is a placeholder, not the instructions.
		if (isClearedToolResult(call.output)) return
		// A delegated agent's report is not the skill's instructions.
		if (isForkedSkillReport(call.output)) return
		manager.recordSkillBody(
			input.name,
			skillResultBody(call.output),
			typeof input.cursor === 'string' && input.cursor.length > 0,
		)
		return
	}
	if (call.toolName === 'bash') {
		const command = typeof input.command === 'string' ? input.command : undefined
		if (command && call.success && isRunnerCommand(command)) manager.recordWorkingCommand(command)
		return
	}
	if (call.toolName === 'read') {
		const path = typeof input.path === 'string' ? input.path : undefined
		if (!path || !call.success || call.unchanged) return
		manager.recordFileText(resolveAgainst(path, call.workingDirectory), call.output)
		return
	}
	if (call.toolName === 'write' || call.toolName === 'edit' || call.toolName === 'notebook_edit') {
		const named = call.toolName === 'notebook_edit' ? input.notebook_path : input.path
		const path = typeof named === 'string' ? named : undefined
		// The body a read showed is behind the file now.
		if (path && call.success) manager.forgetFileText(resolveAgainst(path, call.workingDirectory))
	}
}

/** Heading of the section that names the tools used so far. */
export const TOOLS_USED_HEADING = '### Tools used earlier'
/** Heading of the section that says where the available agents are listed. */
export const AGENTS_HEADING = '### Agents available'
const TOOLS_USED_PREFIX = 'Tools used so far in this conversation:'
/** Most tool names the line spells out; the rest are counted. */
export const MAX_TOOLS_USED_NAMES = 60

/**
 * The tools a history called, oldest first: the calls in `messages` and what
 * the compaction summaries among them already listed, so the list is
 * cumulative across passes.
 */
export function collectToolsUsed(messages: readonly Message[]): string[] {
	const seen = new Set<string>()
	for (const message of messages) {
		if (message.role === 'system' && typeof message.content === 'string') {
			if (isCompactionMessage(message.content)) {
				for (const name of carriedToolsUsed(message.content)) seen.add(name)
			}
			continue
		}
		if (message.role !== 'assistant') continue
		for (const call of message.toolCalls ?? []) seen.add(call.function.name)
	}
	return [...seen]
}

/** Heading that opens the restored section of a summary. */
export const RESTORED_HEADING = '## Restored after compaction'
const TOOLS_USED_CLOSING = 'They are still available; call them directly.'

/** The tools section exactly as {@link renderRestoredContext} writes it: heading, the list line, the closing line. */
const TOOLS_USED_SECTION = new RegExp(
	`(?:^|\\n)${TOOLS_USED_HEADING}\\n\\n${TOOLS_USED_PREFIX} ([^\\n]*)\\n${TOOLS_USED_CLOSING.replace(/[.]/g, '\\.')}(?=\\n|$)`,
	'g',
)

/**
 * The tool names an earlier summary listed in its restored section. Only the
 * last restored section is read, and only a tools section written the way the
 * renderer writes it: a summary body that quotes the same words is not a list.
 */
export function carriedToolsUsed(summary: string): string[] {
	const restoredAt = summary.lastIndexOf(`\n${RESTORED_HEADING}\n`)
	if (restoredAt < 0) return []
	let line: string | undefined
	for (const match of summary.slice(restoredAt).matchAll(TOOLS_USED_SECTION)) line = match[1]
	if (line === undefined) return []
	return line
		.replace(/\.\s*$/, '')
		.replace(/\s+and \d+ more$/, '')
		.split(',')
		.map((name) => name.trim())
		.filter((name) => /^[\w.:-]+$/.test(name))
}

/** The project instruction files whose text is still whole in `messages`, de-duplicated. */
export function keptInstructionFiles(messages: readonly Message[]): string[] {
	const files = new Set<string>()
	for (const message of messages) {
		if (message.role !== 'user' || message.source?.type !== 'project-instructions') continue
		for (const file of message.source.files) files.add(file)
	}
	return [...files]
}

/** Heading of the section that carries the commands that worked. */
export const WORKING_COMMANDS_HEADING = '### Working commands'

/** The first word of a command segment says how code is run, built or tested here, or how a path is converted for a Windows program. */
const RUNNER_WORD =
	/^(?:node(?:\.exe)?|npm|npx|pnpm|yarn|bun|deno|python3?|pytest|cargo|rustc|go|make|dotnet|mvn|gradle|wslpath|powershell\.exe|cmd\.exe)$/

/** Shapes that put a credential on a command line, beyond the known token prefixes. */
const COMMAND_SECRET_SHAPES: readonly RegExp[] = [
	// An inline VAR=value assignment at the start of a segment.
	/(?:^|[;&|(]\s*)[A-Za-z_][A-Za-z0-9_]*=/,
	// Header, auth and credential flags.
	/(?:^|\s)(?:-H|--header|-u|--user|--proxy-user)(?:\s|=|$)/,
	/(?:^|\s)--?(?:[\w-]*(?:token|password|passwd|secret|api-?key|auth|credential)[\w-]*)(?:\s|=|$)/i,
	/\b(?:authorization|bearer|x-api-key)\b/i,
	// A URL with userinfo, or a token in its query string.
	/:\/\/[^\s/:@]+:[^\s/@]+@/,
	/[?&](?:[\w-]*(?:token|key|secret|password|sig|signature)[\w-]*)=/i,
]

/** True when a command line may carry a credential and so must not be kept. */
export function commandMayCarrySecret(command: string): boolean {
	if (COMMAND_SECRET_SHAPES.some((shape) => shape.test(command))) return true
	return LOG_SECRET_PATTERNS.some(([, pattern]) => {
		pattern.lastIndex = 0
		const hit = pattern.test(command)
		pattern.lastIndex = 0
		return hit
	})
}

/** True for a shell command worth keeping the form of, and safe to carry in a summary. */
export function isRunnerCommand(command: string): boolean {
	if (commandMayCarrySecret(command)) return false
	return command.split(/&&|\|\||[;|\n]/).some((segment) => {
		const first = segment.trim().replace(/^\(+/, '').split(/\s+/)[0] ?? ''
		return RUNNER_WORD.test(first)
	})
}

/** The commands an earlier summary carried, read back from its restored section. */
export function carriedWorkingCommands(summary: string): string[] {
	const start = summary.indexOf(WORKING_COMMANDS_HEADING)
	if (start < 0) return []
	const commands: string[] = []
	for (const line of summary
		.slice(start + WORKING_COMMANDS_HEADING.length)
		.split('\n')
		.slice(1)) {
		const match = /^- `(.+)`$/.exec(line)
		if (match?.[1]) commands.push(match[1])
		else if (line.startsWith('#') || (commands.length > 0 && line.trim() === '')) break
	}
	return commands
}

function fit(text: string, tokens: number): string {
	const room = tokens * CHARS_PER_TOKEN
	return text.length <= room
		? text
		: `${text.slice(0, Math.max(0, room - CUT_MARKER.length))}${CUT_MARKER}`
}

export interface RestoreRenderOptions {
	/** The window the pass is working against; caps scale down on a small one. */
	readonly contextWindowTokens?: number
	/** A host's own line to carry across, such as where its plan file is. */
	readonly hostNote?: string
	/** Skills whose instructions are already whole in the messages that follow the summary; not shown again. */
	readonly wholeSkills?: ReadonlySet<string>
	/** Tools the conversation called before the summary, oldest first; named so the surface is not forgotten. */
	readonly toolsUsed?: readonly string[]
	/** Project instruction files whose text stays whole after the summary; pointed to, not repeated. */
	readonly instructionFiles?: readonly string[]
	/** The tool whose description lists the agents work can be handed to; the summary says where to look. */
	readonly agentsTool?: string
	/** Told which skills were put back, which were cut and which were left out. */
	readonly onSkills?: (rendered: RenderedSkills) => void
}

/** The section to append after a summary, or `undefined` when there is nothing to put back. */
export function renderRestoredContext(
	state: WorkingState,
	options: RestoreRenderOptions = {},
): string | undefined {
	const window = options.contextWindowTokens
	const filesTotal =
		window === undefined
			? RESTORE_FILES_TOTAL_TOKENS
			: Math.min(RESTORE_FILES_TOTAL_TOKENS, Math.floor(window * RESTORE_FILES_WINDOW_SHARE))

	const sections: string[] = []

	const toShow = (state.restorable?.skills ?? []).filter(
		(skill) => !options.wholeSkills?.has(skill.name),
	)
	const skills = renderLoadedSkills(
		toShow,
		window === undefined ? {} : { contextWindowTokens: window },
	)
	options.onSkills?.(skills)
	if (skills.text) sections.push(`### Skills loaded earlier\n\n${skills.text}`)

	let fileBudget = filesTotal
	let files = 0
	const candidates = [...(state.restorable?.files ?? [])].reverse()
	for (const file of candidates) {
		if (files >= RESTORE_MAX_FILES || fileBudget <= 0) break
		if (isInstructionPath(file.path) || isPlanPath(file.path)) continue
		const text = fit(file.text, Math.min(RESTORE_FILE_TOKENS, fileBudget))
		fileBudget -= Math.ceil(text.length / CHARS_PER_TOKEN)
		files += 1
		sections.push(`### File: ${file.path}\n\n${text}`)
	}

	const commands = state.restorable?.commands ?? []
	if (commands.length > 0) {
		sections.push(
			`${WORKING_COMMANDS_HEADING}\n\nThese commands ran successfully in this conversation. Run work the same way instead of searching the machine again.\n\n${commands.map((command) => `- \`${command}\``).join('\n')}`,
		)
	}

	const standing = (options.instructionFiles ?? []).slice(0, 20)
	if (standing.length > 0) {
		sections.push(
			`### Standing instructions\n\nThe project instructions (${standing.join(', ')}) stay in this conversation in full and keep applying; they are not repeated here.`,
		)
	}

	const tools = options.toolsUsed ?? []
	if (tools.length > 0) {
		const shown = tools.slice(0, MAX_TOOLS_USED_NAMES)
		const more = tools.length - shown.length
		sections.push(
			`${TOOLS_USED_HEADING}\n\n${TOOLS_USED_PREFIX} ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.\n${TOOLS_USED_CLOSING}`,
		)
	}

	if (options.agentsTool) {
		sections.push(
			`${AGENTS_HEADING}\n\nThe agents you can hand work to are listed in the description of the ${options.agentsTool} tool, and that list is unchanged.`,
		)
	}

	const note = options.hostNote?.trim()
	if (note) sections.push(note)
	if (sections.length === 0) return undefined

	return [
		RESTORED_HEADING,
		'',
		'These were loaded or read earlier in this conversation and are put back here so you can keep using them. A file below may have changed on disk since it was read; read it again before you rely on it for an edit.',
		'',
		sections.join('\n\n'),
	].join('\n')
}
