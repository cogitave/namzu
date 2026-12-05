import { realpath } from 'node:fs/promises'
import { writeSetting } from '../config/desktop-settings.js'
import { EXIT_FAIL, EXIT_USAGE } from '../exit-codes.js'
import {
	checkEmbeddingConsent,
	readSemanticSearchConfig,
} from '../integrations/semantic-search/consent.js'
import { embeddingTarget } from '../integrations/semantic-search/embedding.js'
import { SemanticIndex, indexStatus } from '../integrations/semantic-search/index.js'
import { openSessionScope } from '../integrations/sessions/store.js'
import { INDEX_ACTIONS } from './actions/small.js'
import type { CommandDef } from './types.js'

const USAGE = 'Usage: namzu index <status|rebuild|off>'

export const indexCommand: CommandDef = {
	name: 'index',
	description: 'Inspect or control the semantic code index',
	passThrough: true,
	help: USAGE,
	actions: INDEX_ACTIONS,
	async handler({ ctx, rawArgs }) {
		const [action] = rawArgs
		if (rawArgs.length !== 1 || (action !== 'status' && action !== 'rebuild' && action !== 'off')) {
			ctx.formatter.error({ message: USAGE })
			return EXIT_USAGE
		}
		try {
			const cwd = await realpath(process.cwd())
			if (action === 'off') {
				writeSetting({ path: 'semanticSearch.mode', value: 'off' })
				if (embeddingTarget(readSemanticSearchConfig(cwd))) {
					throw new Error('Managed settings still enable semantic code search.')
				}
				ctx.formatter.print({ enabled: false, text: 'Semantic code search is off.' })
				return 0
			}
			const target = embeddingTarget(readSemanticSearchConfig(cwd))
			if (!target) {
				const text =
					'Semantic code search is off. Configure an embedding provider and enable remote indexing explicitly if needed.'
				if (action === 'rebuild') {
					ctx.formatter.error({ message: text })
					return EXIT_FAIL
				}
				ctx.formatter.print({ enabled: false, text })
				return 0
			}
			if (action === 'status') {
				let indexed = false
				try {
					const scope = await openSessionScope(cwd, { readOnly: true })
					indexed = await indexStatus(scope.paths.projectDir(), cwd, target)
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
				}
				const text = `Semantic code search is on (${target.local ? 'local' : 'remote'}, ${target.model}). ${indexed ? 'An index exists for this folder.' : 'This folder has no index yet.'}`
				ctx.formatter.print({
					enabled: true,
					local: target.local,
					model: target.model,
					indexed,
					text,
				})
				return 0
			}
			const scope = await openSessionScope(cwd)
			const index = new SemanticIndex(
				cwd,
				scope.paths.projectDir(),
				target,
				checkEmbeddingConsent(cwd, target),
			)
			try {
				await index.refresh(true)
			} finally {
				await index.close()
			}
			ctx.formatter.print({ text: 'Semantic code index rebuilt.' })
			return 0
		} catch (error) {
			ctx.formatter.error({ message: error instanceof Error ? error.message : String(error) })
			return EXIT_FAIL
		}
	},
}
