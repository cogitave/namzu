import { loadBootstrapConfigWithProvenance } from '../../config/load.js'
import { type EmbeddingTarget, embeddingTarget } from './embedding.js'

export function readSemanticSearchConfig(cwd: string) {
	return loadBootstrapConfigWithProvenance({ cwd }).config.semanticSearch
}

export function checkEmbeddingConsent(cwd: string, target: EmbeddingTarget): () => void {
	return () => {
		const current = embeddingTarget(readSemanticSearchConfig(cwd))
		if (
			!current ||
			current.baseUrl !== target.baseUrl ||
			current.model !== target.model ||
			current.apiKeyEnv !== target.apiKeyEnv
		) {
			throw new Error(
				'Semantic code search is off or its embedding settings have changed. Open a new conversation to use the current settings.',
			)
		}
	}
}
