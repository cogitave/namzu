/**
 * OpenAI-specific provider config shapes.
 *
 * `OpenAIConfig` is the constructor input for `OpenAIProvider` (no discriminator).
 * `OpenAIProviderConfig` is the shape the consumer passes to
 * `ProviderRegistry.create({ type: 'openai', ... })` — it extends `OpenAIConfig`
 * with the `type: 'openai'` discriminator for the registry's generic narrowing.
 */

export interface OpenAIConfig {
	apiKey: string
	/** Default model. Can be overridden per-call via ChatCompletionParams.model. */
	model?: string
	/** Override the base URL (e.g. for Azure OpenAI or Enterprise endpoints). */
	baseURL?: string
	/** Organization ID. */
	organization?: string
	/** Project ID. */
	project?: string
	/** Response-start timeout in ms. Use a signal to cancel an open stream. */
	timeout?: number
	/** Custom headers appended to every request. */
	defaultHeaders?: Record<string, string>
	/**
	 * Retries the vendor SDK makes by itself, out of sight, before an error
	 * reaches the caller. Left unset the SDK's own default applies (two). A host
	 * that retries in the kernel, and shows those retries, sets `0` so a failed
	 * request is counted and announced once instead of being tried again
	 * silently first.
	 */
	maxRetries?: number
	/**
	 * Request fields that switch reasoning off on a compatible endpoint, sent
	 * only on a call that asked for `effort: 'none'` or disabled thinking. Many
	 * compatible endpoints ignore `reasoning_effort` and have a switch of their
	 * own (a `thinking` object, a template flag). Pass the fields, or a function
	 * of the model id that returns them or `undefined` for a model with none.
	 */
	thinkingOffFields?:
		| Readonly<Record<string, unknown>>
		| ((model: string) => Readonly<Record<string, unknown>> | undefined)
}

export interface OpenAIProviderConfig extends OpenAIConfig {
	type: 'openai'
}

/** ChatGPT subscription transport used by the Codex Responses backend. */
export interface CodexConfig {
	accessToken: string
	accountId: string
	/** Default model. Can be overridden per call. */
	model?: string
	/** Defaults to the ChatGPT Codex backend. */
	baseURL?: string
	/** Response-start timeout in milliseconds. Use a signal to cancel an open stream. */
	timeout?: number
	defaultHeaders?: Record<string, string>
	/**
	 * Retries the vendor SDK makes by itself, out of sight, before an error
	 * reaches the caller. Left unset the SDK's own default applies (two). A host
	 * that retries in the kernel, and shows those retries, sets `0` so a failed
	 * request is counted and announced once instead of being tried again
	 * silently first.
	 */
	maxRetries?: number
}

export interface CodexProviderConfig extends CodexConfig {
	type: 'codex'
}
