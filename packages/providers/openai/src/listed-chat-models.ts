/**
 * Which ids of OpenAI's `/v1/models` listing can serve a chat turn.
 *
 * The listing carries `id`, `object`, `created`, `owned_by` and `shutdown_date`
 * and nothing that says what a model is for, so the rule is on the id. A model
 * is offered when its id is in a chat family AND names none of the kinds that
 * Chat Completions refuses: speech in or out, realtime and live sessions,
 * images, embeddings, moderation, search-only models and legacy completions.
 *
 * `-pro` and `-codex` ids stay in the list: OpenAI answers them on the
 * Responses endpoint only, and the driver sends them there. `gpt-live-*` is
 * hidden because it is a voice model: its model page
 * (developers.openai.com/api/docs/models/gpt-live-1.1) lists audio in and out
 * and supports only the Live endpoint (`v1/live/sessions`), not Chat
 * Completions, Responses or Realtime.
 *
 * This only shapes the list a person picks from. A model typed by id is never
 * refused here.
 */

/** Families that hold chat models: `gpt-*`, the o-series, `chatgpt-*` and `chat-latest`. */
const CHAT_FAMILY = /^(?:gpt-|o\d|chatgpt-|chat-latest)/

/** Kinds that are not chat, matched anywhere in the id. */
const NOT_CHAT =
	/(?:audio|realtime|gpt-live|transcribe|diarize|whisper|tts|image|sora|dall-e|embed|moderation|search-api|search-preview|computer-use|instruct|babbage|davinci)/

/** `tts-1`, `whisper-1`, `text-embedding-*` and the like never start with a chat family; this keeps the reason explicit. */
export function isOpenAIChatModelId(id: string): boolean {
	const normalized = id.toLowerCase().replace(/^ft:/, '')
	return CHAT_FAMILY.test(normalized) && !NOT_CHAT.test(normalized)
}

/** The rows of a listing that can serve a chat turn, in their order. */
export function chatModelsOnly<T extends { readonly id: string }>(rows: readonly T[]): T[] {
	return rows.filter((row) => isOpenAIChatModelId(row.id))
}
