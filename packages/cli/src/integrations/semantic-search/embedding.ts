import { HttpEmbeddingProvider } from '@namzu/sdk'

import type { SemanticSearchConfig } from '../../config/schema.js'

export interface EmbeddingTarget {
	readonly baseUrl: string
	readonly model: string
	readonly local: boolean
	readonly apiKeyEnv: string | undefined
}

export function embeddingTarget(config?: SemanticSearchConfig): EmbeddingTarget | undefined {
	if (!config?.model || !config.provider || config.mode === 'off') return
	const base =
		config.baseUrl ??
		{
			ollama: 'http://127.0.0.1:11434/v1',
			lmstudio: 'http://127.0.0.1:1234/v1',
			'openai-compatible': 'https://api.openai.com/v1',
		}[config.provider]
	const url = new URL(base)
	// Resolve the conventional local spelling directly, without DNS or proxy inheritance.
	if (url.hostname === 'localhost') url.hostname = '127.0.0.1'
	const local = url.hostname === '127.0.0.1' || url.hostname === '[::1]'
	if (!local && config.mode !== 'on') return
	return {
		baseUrl: url.href.replace(/\/$/u, ''),
		model: config.model,
		local,
		apiKeyEnv:
			config.apiKeyEnv ?? (url.origin === 'https://api.openai.com' ? 'OPENAI_API_KEY' : undefined),
	}
}

export async function openEmbedding(target: EmbeddingTarget, checkConsent: () => void) {
	const apiKey = (target.apiKeyEnv && process.env[target.apiKeyEnv]) || ''
	const imported = target.local ? await import('undici') : undefined
	const direct =
		imported &&
		('Agent' in imported ? imported : (imported as { default: typeof imported }).default)
	const agent = direct ? new direct.Agent() : undefined
	return {
		provider: new HttpEmbeddingProvider({
			baseUrl: target.baseUrl,
			model: target.model,
			apiKey,
			useModelDimensions: true,
			batchSize: 64,
			fetch: (url, init) => {
				checkConsent()
				return direct && agent
					? direct.fetch(url, {
							method: 'POST',
							headers: init.headers as Record<string, string>,
							body: init.body as string,
							signal: init.signal,
							redirect: 'error',
							dispatcher: agent,
						})
					: fetch(url, { ...init, redirect: 'error' })
			},
		}),
		close: () => agent?.destroy(),
	}
}
