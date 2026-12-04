import { defineTool, mcpJsonSchemaToZod } from '@namzu/sdk'
import type { SemanticIndex } from './index.js'

interface SearchInput {
	readonly query: string
	readonly path?: string
	readonly limit?: number
	readonly min_score?: number
}

export function createSemanticSearchTool(index: SemanticIndex) {
	return defineTool({
		name: 'semantic_search',
		description:
			'Find project code by meaning. Returns matching code blocks with paths, similarity scores and inclusive line ranges.',
		discoveryHint:
			'Find code by meaning when you cannot name an exact string or symbol to grep for.',
		inputSchema: mcpJsonSchemaToZod({
			type: 'object',
			properties: {
				query: {
					type: 'string',
					minLength: 1,
					description: 'Natural-language description of the code to find',
				},
				path: { type: 'string', description: 'Limit to this project-relative file or directory' },
				limit: {
					type: 'integer',
					minimum: 1,
					maximum: 200,
					description: 'Maximum results (default 50)',
				},
				min_score: {
					type: 'number',
					minimum: 0,
					maximum: 1,
					description: 'Minimum cosine similarity (default 0.4)',
				},
			},
			required: ['query'],
		}),
		category: 'analysis',
		permissions: index.target.local ? ['file_read'] : ['file_read', 'network_access'],
		readOnly: true,
		destructive: false,
		concurrencySafe: true,
		selfLimitingOutput: true,
		async execute(raw, context) {
			if (context.sandbox) {
				return {
					success: false,
					output: '',
					error: 'Semantic search requires host file access. Use grep inside the sandbox.',
				}
			}
			const { query, path, limit = 50, min_score = 0.4 } = raw as unknown as SearchInput
			if (
				!query.trim() ||
				!Number.isInteger(limit) ||
				limit < 1 ||
				limit > 200 ||
				!Number.isFinite(min_score) ||
				min_score < 0 ||
				min_score > 1
			) {
				return {
					success: false,
					output: '',
					error: 'Provide a query, a result limit from 1 to 200, and a minimum score from 0 to 1.',
				}
			}
			const hits = await index.search(query, path, limit, min_score, context.abortSignal)
			return {
				success: true,
				output: hits.length
					? hits
							.map(
								(hit) =>
									`${hit.path}:${hit.startLine}-${hit.endLine} (${hit.score.toFixed(3)})\n${hit.code}`,
							)
							.join('\n\n')
					: 'No code blocks matched.',
				data: { hits },
			}
		},
	})
}
