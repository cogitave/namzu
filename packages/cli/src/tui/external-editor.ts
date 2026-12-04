import { spawn } from 'node:child_process'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDir } from '@namzu/sdk'

import { formatSize } from './person-terms.js'

const MAX_EDITED_DRAFT_BYTES = 4 * 1024 * 1024

export class ExternalEditorError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'ExternalEditorError'
	}
}

/**
 * Split the operator-owned VISUAL/EDITOR value without invoking a shell.
 *
 * Quotes admit executable paths and arguments with spaces. A backslash only
 * escapes syntax that needs escaping, so an ordinary Windows path does not
 * lose every separator when the same configuration is used across shells.
 */
export function parseExternalEditorCommand(raw: string): readonly string[] {
	const result: string[] = []
	let token = ''
	let tokenStarted = false
	let quote: 'single' | 'double' | null = null

	for (let index = 0; index < raw.length; index += 1) {
		const char = raw[index] ?? ''
		if (quote === 'single') {
			if (char === "'") quote = null
			else token += char
			continue
		}
		if (quote === 'double') {
			if (char === '"') {
				quote = null
				continue
			}
			if (char === '\\') {
				const next = raw[index + 1]
				if (next === '"' || next === '\\') {
					token += next
					index += 1
					continue
				}
			}
			token += char
			continue
		}
		if (/\s/u.test(char)) {
			if (tokenStarted) {
				result.push(token)
				token = ''
				tokenStarted = false
			}
			continue
		}
		if (char === "'") {
			quote = 'single'
			tokenStarted = true
			continue
		}
		if (char === '"') {
			quote = 'double'
			tokenStarted = true
			continue
		}
		if (char === '\\') {
			const next = raw[index + 1]
			if (
				next !== undefined &&
				(/\s/u.test(next) || next === '"' || next === "'" || next === '\\')
			) {
				token += next
				tokenStarted = true
				index += 1
				continue
			}
		}
		token += char
		tokenStarted = true
	}

	if (quote) throw new ExternalEditorError('the editor command contains an unclosed quote')
	if (tokenStarted) result.push(token)
	if (!result[0]) throw new ExternalEditorError('neither VISUAL nor EDITOR names an executable')
	return result
}

export function resolveExternalEditorCommand(
	env: Readonly<NodeJS.ProcessEnv> = process.env,
	/** The key the person pressed, as `keyLabel` words it; the refusal names it. */
	pressed = 'the editor key',
): readonly string[] {
	const visual = env.VISUAL?.trim()
	const editor = env.EDITOR?.trim()
	const raw = visual || editor
	if (!raw) throw new ExternalEditorError(`set VISUAL or EDITOR before pressing ${pressed}`)
	return parseExternalEditorCommand(raw)
}

export interface ExternalEditorOptions {
	readonly cwd: string
	readonly env?: Readonly<NodeJS.ProcessEnv>
	/** The key that opened the editor, for a refusal that names it. */
	readonly pressed?: string
	readonly signal?: AbortSignal
	readonly temporaryRoot?: string
}

/**
 * Run the operator's configured editor against a private temporary Markdown
 * file and return the edited text. This is a direct host action explicitly
 * requested by the operator; it is never exposed to the model as a tool.
 */
export async function editDraftInExternalEditor(
	seed: string,
	options: ExternalEditorOptions,
): Promise<string> {
	options.signal?.throwIfAborted()
	const command = resolveExternalEditorCommand(options.env, options.pressed)
	const directory =
		options.temporaryRoot === undefined
			? await createTempDir('editor-')
			: await mkdtemp(join(options.temporaryRoot, 'namzu-editor-'))
	const draftPath = join(directory, 'draft.md')
	let edited: string | undefined
	let failure: unknown
	try {
		await writeFile(draftPath, seed, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
		await runEditorProcess(command, draftPath, options)
		const metadata = await lstat(draftPath)
		if (!metadata.isFile()) {
			throw new ExternalEditorError('the editor replaced the draft with a non-file')
		}
		const size = metadata.size
		if (size > MAX_EDITED_DRAFT_BYTES) {
			throw new ExternalEditorError(
				`the edited draft is ${formatSize(size)}; the limit is ${formatSize(MAX_EDITED_DRAFT_BYTES)}`,
			)
		}
		edited = await readFile(draftPath, 'utf8')
	} catch (error) {
		failure = error
	}
	try {
		await rm(directory, {
			force: true,
			recursive: true,
			maxRetries: 5,
			retryDelay: 50,
		})
	} catch {
		throw new ExternalEditorError('could not remove the private temporary editor buffer')
	}
	if (failure !== undefined) throw failure
	return edited ?? ''
}

async function runEditorProcess(
	command: readonly string[],
	draftPath: string,
	options: ExternalEditorOptions,
): Promise<void> {
	const executable = command[0]
	if (!executable) throw new ExternalEditorError('the editor command is empty')
	await new Promise<void>((resolve, reject) => {
		let settled = false
		const settle = (action: () => void) => {
			if (settled) return
			settled = true
			action()
		}
		const child = spawn(executable, [...command.slice(1), draftPath], {
			cwd: options.cwd,
			env: options.env ? { ...options.env } : process.env,
			signal: options.signal,
			stdio: 'inherit',
			windowsHide: false,
		})
		child.once('error', () =>
			settle(() =>
				reject(
					new ExternalEditorError(
						'could not start the editor; check that VISUAL or EDITOR names an installed program',
					),
				),
			),
		)
		child.once('exit', (code, signal) =>
			settle(() => {
				if (code === 0) resolve()
				else if (signal) reject(new ExternalEditorError(`the editor stopped on signal ${signal}`))
				else reject(new ExternalEditorError(`the editor exited with status ${code ?? 'unknown'}`))
			}),
		)
	})
}

/**
 * Open a file the person owns in their editor and wait until it closes. The
 * file is edited in place; nothing is read back. A direct host action the
 * person asked for with a command, never a tool the model can call.
 */
export async function openFileInExternalEditor(
	file: string,
	options: ExternalEditorOptions,
): Promise<void> {
	options.signal?.throwIfAborted()
	const command = resolveExternalEditorCommand(options.env, options.pressed ?? 'the command')
	await runEditorProcess(command, file, options)
}
