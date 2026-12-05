import { customisationLocked } from '../../config/customisation-lock.js'
import { loadConfig, pendingProjectMcpServers } from '../../config/load.js'
import type { QuestionFn } from '../../tui/agent.js'
import { scriptText } from '../../tui/terminal-display.js'
import { resolveNamzuHome } from '../state/home.js'
import { variablesInHeaders } from './plugin-remote.js'
import {
	approveShownMcpServers,
	declineShownMcpServer,
	fingerprintMcpServer,
	isProjectMcpServerDeclined,
} from './project-approval.js'
import type { McpServerSpec } from './servers.js'

export const PROJECT_MCP_QUESTION_ID = 'project-mcp-approval'

interface ProjectMcpReviewOptions {
	readonly cwd: string
	readonly profile?: string | undefined
	readonly ask: QuestionFn
	readonly canAsk: () => boolean
	readonly isShadowed?: (name: string) => boolean
	readonly start: (name: string, spec: McpServerSpec) => void
	readonly onError?: (error: unknown) => void
}

/** One screen's review queue. Temporarily skipped entries can be asked about in a later session. */
export function projectMcpReview(options: ProjectMcpReviewOptions) {
	const { cwd, profile } = options
	const home = resolveNamzuHome()
	const seen = new Map<string, string>()
	const checked = new Map<string, string>()
	const started = new Set<string>()
	let lastError: string | undefined
	const lifetime = new AbortController()
	let checking = false

	const check = async (): Promise<void> => {
		if (checking || lifetime.signal.aborted || !options.canAsk()) return
		checking = true
		try {
			const { declared, pending } = pendingProjectMcpServers({ cwd })
			const waiting = new Set(pending)
			const entries = Object.entries(declared).flatMap(([name, spec]) => {
				const fingerprint = fingerprintMcpServer(spec)
				if (!waiting.has(name)) {
					return started.has(name) || checked.get(name) === fingerprint
						? []
						: [{ name, spec, fingerprint }]
				}
				checked.delete(name)
				return seen.get(name) === fingerprint ||
					isProjectMcpServerDeclined(home, cwd, name, fingerprint)
					? []
					: [{ name, spec, fingerprint }]
			})
			if (entries.length === 0) return
			const config = loadConfig({ cwd, profile })
			if (customisationLocked('servers')) return
			for (const { name, spec, fingerprint } of entries) {
				if (!options.canAsk() || lifetime.signal.aborted) return
				if (!waiting.has(name)) {
					checked.set(name, fingerprint)
					if (
						!started.has(name) &&
						fingerprintMcpServer(config.mcpServers?.[name]) === fingerprint
					) {
						started.add(name)
						options.start(name, spec)
					}
					continue
				}
				if (Object.hasOwn(config.mcpServers ?? {}, name) || options.isShadowed?.(name)) continue
				const command = spec.command
					? [spec.command, ...(Array.isArray(spec.args) ? spec.args : [])]
							.map((arg) => JSON.stringify(arg))
							.join(' ')
					: (spec.url ?? '')
				const sends = [
					...new Set([
						...variablesInHeaders(spec.env),
						...variablesInHeaders(spec.headers),
						...(Array.isArray(spec.inheritEnv) ? spec.inheritEnv : []),
					]),
				]
				const preview = [
					scriptText(command),
					spec.cwd ? `Working directory: ${scriptText(spec.cwd)}` : '',
					sends.length ? `Reads environment variables ${scriptText(sends.join(', '))}.` : '',
				]
					.filter(Boolean)
					.join('\n')
				// Desktop's question card can show up to 4,000 characters of preview.
				// Offer approval there only when the person can inspect the full command.
				const needsTerminal = Buffer.byteLength(preview) > 4_000
				const question = needsTerminal
					? `Review ${scriptText(name, { maxCells: 64 })} from .mcp.json with namzu mcp approve in your own terminal to see the full command.`
					: `Start ${scriptText(name, { maxCells: 64 })} from this project’s .mcp.json?`
				const answer = await options.ask(
					{
						questionId: PROJECT_MCP_QUESTION_ID,
						header: 'Tool server approval',
						question,
						options: [
							...(needsTerminal
								? []
								: [
										{
											id: 'approve',
											label: 'Approve',
											description: 'Save your approval and connect this server.',
											preview,
										},
									]),
							{ id: 'later', label: 'Not now', description: 'Leave it waiting for approval.' },
							{
								id: 'never',
								label: 'Never',
								description: 'Keep this configuration from prompting again.',
							},
						],
						multiSelect: false,
						allowFreeText: false,
					},
					lifetime.signal,
				)
				if (lifetime.signal.aborted || answer.kind === 'abort') return
				seen.set(name, fingerprint)
				if (answer.kind !== 'answer' || answer.selectedOptionIds.length !== 1) continue
				const [choice] = answer.selectedOptionIds
				if ((choice !== 'approve' || needsTerminal) && choice !== 'never') return
				// Re-read before recording the answer so a stale card cannot replace a newer approval.
				const now = pendingProjectMcpServers({ cwd })
				if (!now.pending.includes(name) || fingerprintMcpServer(now.declared[name]) !== fingerprint)
					return
				if (choice === 'approve') approveShownMcpServers(home, cwd, [{ name, fingerprint }])
				if (choice === 'never') declineShownMcpServer(home, cwd, name, fingerprint)
				if (choice === 'approve') {
					const current = pendingProjectMcpServers({ cwd })
					const effective = loadConfig({ cwd, profile }).mcpServers?.[name]
					if (
						!customisationLocked('servers') &&
						!started.has(name) &&
						!current.pending.includes(name) &&
						fingerprintMcpServer(current.declared[name]) === fingerprint &&
						fingerprintMcpServer(effective) === fingerprint
					) {
						started.add(name)
						options.start(name, spec)
					}
				}
				return
			}
		} catch (error) {
			const message = String(error)
			if (lastError !== message) options.onError?.(error)
			lastError = message
		} finally {
			checking = false
		}
	}

	return { check, close: () => lifetime.abort() }
}

export function watchProjectMcpApprovals(options: ProjectMcpReviewOptions): () => void {
	const review = projectMcpReview(options)
	const timer = setInterval(() => void review.check(), 1_000)
	timer.unref()
	return () => {
		clearInterval(timer)
		review.close()
	}
}
