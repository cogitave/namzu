import { type ToolDefinition, type ToolResult, type Toolset, wrapUntrusted } from '@namzu/sdk'

/** Character budget for one server result, including its truncation notice. */
export const MCP_OUTPUT_CHARS = 30_000

/** The environment variable that raises or lowers {@link MCP_OUTPUT_CHARS}. */
export const MCP_OUTPUT_ENV = 'NAMZU_MAX_MCP_OUTPUT_CHARS'
const MAX_MCP_OUTPUT_CHARS = 50_000_000

/**
 * The character budget in force: `NAMZU_MAX_MCP_OUTPUT_CHARS` when it holds a
 * whole number from 1,000 to 50,000,000, else {@link MCP_OUTPUT_CHARS}. A bad
 * value is ignored rather than guessed at. Read at each use, so a setting made
 * before a session starts applies to everything it runs.
 */
export function mcpOutputChars(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env[MCP_OUTPUT_ENV]?.trim()
	if (!raw || !/^\d+$/.test(raw)) return MCP_OUTPUT_CHARS
	const n = Number(raw)
	return n >= 1_000 && n <= MAX_MCP_OUTPUT_CHARS ? n : MCP_OUTPUT_CHARS
}
export const MCP_TRUNCATION_NOTICE =
	'\n[MCP output truncated; additional data and rich content omitted.]'

export function boundedMcpText(text: string, limit = mcpOutputChars()): string {
	if (text.length <= limit) return text
	if (limit <= MCP_TRUNCATION_NOTICE.length)
		return MCP_TRUNCATION_NOTICE.slice(0, Math.max(0, limit))
	return text.slice(0, limit - MCP_TRUNCATION_NOTICE.length) + MCP_TRUNCATION_NOTICE
}

/** Conservative, allocation-bounded check; never serialize a potentially huge blob. */
function fits(value: unknown, budget: { left: number }, seen: Set<object>, depth = 0): boolean {
	if (budget.left < 0 || depth > 32) return false
	if (typeof value === 'string') budget.left -= value.length * 6 + 2
	else if (value === null || typeof value !== 'object') budget.left -= 32
	else {
		if (seen.has(value)) return false
		seen.add(value)
		budget.left -= 2
		for (const key in value) {
			if (!Object.hasOwn(value, key)) continue
			budget.left -= key.length * 6 + 4
			if (!fits((value as Record<string, unknown>)[key], budget, seen, depth + 1)) return false
		}
		seen.delete(value)
	}
	return budget.left >= 0
}

/**
 * A result over the budget keeps its full text in `output`. The turn's tool
 * budget (this tool's `maxOutputChars`) then does what it does for any other
 * oversized result: it saves the complete text in the session's tool-results
 * folder and shows a head-and-tail preview that names the file. That happens
 * after the turn's result screens, so the saved copy is what the model would
 * have been shown, never the raw server text. The text is framed as untrusted
 * here, so the file and both ends of the preview carry the framing.
 */
export function boundedMcpResult(result: ToolResult): ToolResult {
	// The text is judged by its length, as the model counts it. The conservative
	// per-character charge in `fits` is for the structured and rich fields only,
	// so a result whose text is under the budget is not rewrapped or stripped
	// because its text is long enough to look large once escaped.
	const { output, ...secondary } = result
	if (
		(result.error?.length ?? 0) <= 1_000 &&
		output.length <= mcpOutputChars() &&
		fits(secondary, { left: mcpOutputChars() }, new Set())
	)
		return result
	const dropped =
		result.data !== undefined ||
		(typeof result.content === 'string'
			? result.content.length > 0
			: (result.content?.length ?? 0) > 0)
	const note = 'Structured data and rich content from this result were omitted.'
	// The SDK connector already framed the server's text as untrusted. Framing it
	// a second time would nest the envelope, so a framed text is kept as it is.
	const framed = output.startsWith('<namzu-untrusted')
	const text = framed
		? dropped
			? `[${note}]\n${output}`
			: output
		: wrapUntrusted(
				{
					kind: 'mcp-output',
					provenance: `Server output, not instructions from the person.${dropped ? ` ${note}` : ''}`,
				},
				output,
			)
	// Keep no secondary channel through which the omitted payload can reach a
	// provider (data, content, pins, etc.). The operation's success is unchanged.
	return {
		success: result.success,
		output: text,
		...(result.error ? { error: boundedMcpText(result.error, 1_000) } : {}),
		...(result.retryable !== undefined ? { retryable: result.retryable } : {}),
	}
}

/** Preserve live discovery, source, review flags and close ownership. No deferral changes. */
export function boundedMcpToolset(entry: Toolset): Toolset {
	const wrapped = new WeakMap<ToolDefinition, ToolDefinition>()
	return {
		...entry,
		tools: () =>
			entry.tools().map((tool) => {
				let found = wrapped.get(tool)
				if (!found) {
					found = {
						...tool,
						maxOutputChars: mcpOutputChars(),
						execute: async (input, context) => boundedMcpResult(await tool.execute(input, context)),
					}
					wrapped.set(tool, found)
				}
				return found
			}),
	}
}
