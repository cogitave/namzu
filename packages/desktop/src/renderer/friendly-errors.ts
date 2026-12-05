/**
 * What a person reads when a reply fails. The runtime's own sentences name internal parts
 * (receipts, accounting, HTTP codes, vendor JSON); this turns them into one plain sentence and a
 * next step, and keeps the original behind a "Details" disclosure. The mapping reads only text, so
 * it can be tested without a window.
 */

import { ENGINE_CODE_SENTENCES, engineCodeFromText, isPlainMessage } from '../shared/plain-error.js'

export type FailureAction =
	| 'try-again'
	| 'settings'
	/** Close the stopped turn, keep working here, and put the message back in the box. */
	| 'continue'

export interface FriendlyFailure {
	kind:
		| 'connection'
		| 'rejected-key'
		| 'missing-key'
		| 'rate-limit'
		| 'out-of-credit'
		| 'model-access'
		/** Zen declined a free-model request that carried no key. */
		| 'free-refused'
		| 'model-missing'
		| 'timeout'
		| 'too-large'
		| 'bad-reply'
		| 'server'
		| 'too-long'
		| 'rejected-request'
		| 'lost-connection'
		| 'cannot-repeat'
		| 'busy'
		| 'other'
	text: string
	/** In the order the buttons are drawn; the first is the one that usually fixes it. */
	actions: FailureAction[]
	/** The original message with markup, long tokens and key-shaped text removed. */
	details?: string
}

const PROVIDER_NAMES = new Map<string, string>([
	['anthropic', 'Anthropic'],
	['openai', 'OpenAI'],
	['codex', 'ChatGPT'],
	['google', 'Google'],
	['openrouter', 'OpenRouter'],
	['zen', 'OpenCode Zen'],
	['zen-go', 'OpenCode Go'],
	['ollama', 'Ollama'],
	['lmstudio', 'LM Studio'],
	['mistral', 'Mistral'],
	['groq', 'Groq'],
	['xai', 'xAI'],
	['deepseek', 'DeepSeek'],
])

/** The name a person knows a provider by; an unknown id is capitalised rather than shown raw. */
export function providerName(id: string | undefined, label?: string): string {
	const known = id ? PROVIDER_NAMES.get(id) : undefined
	if (known) return known
	if (label?.trim()) return label.replace(/\s*\(.*\)\s*$/, '').trim()
	if (!id) return 'the provider'
	return id.charAt(0).toUpperCase() + id.slice(1)
}

/**
 * The message as a support note: markup gone, key-shaped text hidden, one run of text, bounded. A
 * vendor that echoes the start of a key in its error never reaches the screen.
 */
export function sanitizeDetails(raw: string): string {
	const text = raw
		.replace(/<[^>]*>/g, ' ')
		.replace(/\b(?:sk|pk|rk|key|tok|ghp|xox[a-z])[-_][A-Za-z0-9*._-]{4,}/gi, '[hidden]')
		.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[hidden]')
		.replace(/\b(\d{3})(?:\s+\1\b)+/g, '$1')
		.replace(/\s+/g, ' ')
		.trim()
	return text.length > 500 ? `${text.slice(0, 499)}…` : text
}

/** The model a vendor says the account cannot use. */
const MODEL_ACCESS = /(?:access to|use|allowed to use) (?:the )?model[ :`'"]*([\w.:/-]*[\w])/i
/** A quota the account has used up. A free-tier rate limit that merely suggests a payment method is not this. */
const OUT_OF_CREDIT =
	/insufficient[_ ]quota|exceeded your current quota|out of credit|credit balance is too low/i
const CREDITS_REQUIRED = /\bcredits[_ ]required\b|\bcredits are required\b/i
const KEY_PROBLEM = /api key|invalid[_ ]key|unauthori[sz]ed|authentication/i

const PROVIDER_FAILURE = /^([a-z0-9][a-z0-9-]*)(?: \(HTTP (\d{3})\))? — ([^:]+?)(?:: ([\s\S]*))?$/i

/**
 * What Details says when a reply did arrive but its provider never reported what it used. A
 * request that failed before any reply came has nothing to report, so its Details carry no usage line.
 */
export function unknownUsageDetail(): string {
	return 'No usage was reported for the failed attempts.'
}
export const UNKNOWN_USAGE_DETAIL = unknownUsageDetail()

/** Repeated runs of words (an HTML title and its heading) read once. */
function collapseRepeats(text: string): string {
	let previous = ''
	let current = text
	while (current !== previous) {
		previous = current
		current = current.replace(/\b((?:\S+\s+){0,5}\S+)\s+\1\b/gi, '$1')
	}
	return current
}

/** Thousands grouped, so a token count reads as 131,452. Short numbers (statuses, years) stay. */
function groupNumbers(text: string): string {
	return text.replace(/(?<![\d.,])\d{5,}(?![\d.,])/g, (digits) =>
		Number(digits).toLocaleString('en-US'),
	)
}

const REQUEST_ID =
	/,?\s*["']?\b(?:cf[- ]?)?(?:ray id|request[ _-]?id)["']?\s*[:=]?\s*["']?([A-Za-z0-9_-]{8,})["']?/i
const PROJECT_ID = /\bproj_[A-Za-z0-9]{4,}\b/

interface VendorBody {
	message: string
	type?: string
	code?: string
	param?: string
	requestId?: string
}

const asText = (value: unknown): string | undefined =>
	typeof value === 'string' && value.trim()
		? value.trim()
		: typeof value === 'number'
			? String(value)
			: undefined

function findKey(value: unknown, names: string[], depth = 0): string | undefined {
	if (!value || typeof value !== 'object' || depth > 3) return undefined
	for (const [key, item] of Object.entries(value)) {
		if (names.includes(key.toLowerCase())) {
			const text = asText(item)
			if (text) return text
		}
	}
	for (const item of Object.values(value)) {
		const found = findKey(item, names, depth + 1)
		if (found) return found
	}
	return undefined
}

/**
 * A vendor's error body as labelled fields. Read: {type, error: {type, message}},
 * {error: {message, type, code, param}}, {error: {code, message, status}} and a bare JSON string; any other shape gives undefined and the caller falls back to an excerpt.
 */
function vendorBody(body: string): VendorBody | undefined {
	const start = body.indexOf('{')
	const end = body.lastIndexOf('}')
	let parsed: unknown
	try {
		parsed = JSON.parse(start >= 0 && end > start ? body.slice(start, end + 1) : body.trim())
	} catch {
		return undefined
	}
	if (typeof parsed === 'string') return parsed.trim() ? { message: parsed.trim() } : undefined
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
	const root = parsed as Record<string, unknown>
	const inner =
		root.error && typeof root.error === 'object' ? (root.error as Record<string, unknown>) : root
	const message = asText(inner.message) ?? asText(root.message) ?? asText(root.error)
	if (!message) return undefined
	const requestId = findKey(parsed, ['request_id', 'requestid'])
	const type = asText(inner.type) ?? asText(inner.status)
	const code = asText(inner.code)
	const param = asText(inner.param)
	return {
		message,
		...(type && type !== 'error' ? { type } : {}),
		...(code && code !== type ? { code } : {}),
		...(param ? { param } : {}),
		...(requestId ? { requestId } : {}),
	}
}

/** Unknown shapes: the braces and quotes go, what is left is one capped line. */
function plainExcerpt(text: string): string {
	const flat = text
		.replace(/[{}[\]"]/g, ' ')
		.replace(/\s*,\s*/g, ' · ')
		.replace(/\s*:\s*/g, ': ')
		.replace(/\s+/g, ' ')
		.replace(/^[\s·]+|[\s·]+$/g, '')
	return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat
}
/** The runtime's own wording for a kind of failure, as a person reads it in Details. */
const DETAIL_SENTENCE: Record<string, string> = {
	'the provider rejected the request credentials': 'access was refused',
}
const REQUEST_TOKEN = /\breq_[A-Za-z0-9]{8,}\b/

/** A vendor's message as one plain phrase: ids named by their role, no markup, no echoed status. */
function plainSaid(text: string, status: string | undefined): string {
	let said = sanitizeDetails(text.replace(/`/g, ''))
	if (/[{}]/.test(said)) said = plainExcerpt(said)
	said = said
		.replace(/\b(?:project\s+)?proj_[A-Za-z0-9]{4,}\b/gi, (hit) =>
			/^project/i.test(hit) ? 'Your project' : 'your project',
		)
		.replace(REQUEST_ID, ' ')
		.replace(REQUEST_TOKEN, ' ')
		.replace(/\b(?:cloudflare|nginx(?:\/[\d.]+)?)\b/gi, ' ')
		.replace(/\bstatus code\b/gi, ' ')
		.replace(/\(\s*no body\s*\)/gi, ' ')
		.replace(/\(\s*\)/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
	said = groupNumbers(collapseRepeats(said))
	// Some vendor SDKs word their error "403 <message>"; the status already has its own field.
	if (status) said = said.replace(new RegExp(`^${status}(?:\\s+|$)`), '').trim()
	return said.replace(/\.$/, '')
}

/**
 * The provider's own wording as plain lines, the same labelled fields whichever wire answered:
 * who answered and with what, then Status, what the provider said, its type, code and field when
 * it sent them, the project it named and a labelled request ID. One driver hands over the message
 * already parsed and another's arrives as JSON; both end up here. Nothing is said twice
 * and no accounting words appear.
 */
function plainProviderDetails(raw: string): string[] {
	const matched = PROVIDER_FAILURE.exec(raw.trim())
	if (!matched) return [raw]
	const name = providerName(matched[1]?.toLowerCase())
	const body = matched[4] ?? ''
	const vendor = vendorBody(body)
	const sentenceText = (matched[3] ?? '').trim().replace(/\.$/, '')
	const sentence = DETAIL_SENTENCE[sentenceText.toLowerCase()] ?? sentenceText
	const status = matched[2]
	const said = plainSaid(vendor ? vendor.message : body, status)
	const projectId = PROJECT_ID.exec(vendor ? vendor.message : body)?.[0]
	const requestId =
		vendor?.requestId ?? REQUEST_ID.exec(vendor ? '' : body)?.[1] ?? REQUEST_TOKEN.exec(body)?.[0]
	const tail = [
		...(projectId ? [`Project: ${projectId}`] : []),
		...(requestId ? [`Request ID: ${requestId}`] : []),
	]
	const fields = [
		...(status ? [`Status: ${status}`] : []),
		...(said ? [`Provider said: “${said}”`] : []),
		...(vendor?.type ? [`Type: ${sanitizeDetails(vendor.type)}`] : []),
		...(vendor?.code ? [`Code: ${sanitizeDetails(vendor.code)}`] : []),
		...(vendor?.param ? [`Field: ${sanitizeDetails(vendor.param)}`] : []),
	]
	return [`${name}: ${sentence}`, ...(fields.length ? [fields.join(' · ')] : []), ...tail]
}

function withDetails(failure: Omit<FriendlyFailure, 'details'>, raw: string): FriendlyFailure {
	const details = plainProviderDetails(raw)
		.map((line) => sanitizeDetails(line))
		.filter(Boolean)
		.join('\n')
	return details ? { ...failure, details } : failure
}

/** The engine's own coded failures: the same sentence for a current and an older engine. */
const ENGINE_CODE_ACTIONS: Record<
	string,
	{ kind: FriendlyFailure['kind']; actions: FailureAction[] }
> = {
	'no-provider': { kind: 'missing-key', actions: ['settings'] },
	'connection-closed': { kind: 'lost-connection', actions: ['try-again'] },
	'folder-not-trusted': { kind: 'other', actions: [] },
	'conversation-in-other-folder': { kind: 'other', actions: [] },
	'conversation-opening': { kind: 'busy', actions: [] },
	'message-not-sent': { kind: 'other', actions: ['try-again'] },
	'too-many-messages': { kind: 'busy', actions: [] },
	'permission-mode-needed': { kind: 'cannot-repeat', actions: ['continue'] },
}

function describeEngineCode(message: string): FriendlyFailure | undefined {
	const code =
		engineCodeFromText(message) ??
		Object.entries(ENGINE_CODE_SENTENCES).find(([, sentence]) => sentence === message)?.[0]
	const how = code ? ENGINE_CODE_ACTIONS[code] : undefined
	const text = code ? ENGINE_CODE_SENTENCES[code] : undefined
	if (!how || !text) return undefined
	return {
		kind: how.kind,
		text,
		actions: how.actions,
		...(message !== text ? { details: sanitizeDetails(message) } : {}),
	}
}

/** One failed reply, as the runtime worded it. */
export function describeFailure(raw: string, providerLabel?: string): FriendlyFailure {
	const message = raw.trim()
	const engine = describeEngineCode(message)
	if (engine) return engine
	const matched = PROVIDER_FAILURE.exec(message)
	if (matched) {
		const name = providerName(matched[1]?.toLowerCase(), providerLabel)
		const sentence = (matched[3] ?? '').toLowerCase()
		const status = matched[2] ? Number(matched[2]) : undefined
		const body = matched[4] ?? ''
		if (sentence.includes('could not reach')) {
			if (
				status === 408 ||
				/time[ds]? ?out/i.test(body) ||
				/^stream idle for \d+(?:ms|s)\b/.test(body)
			)
				return withDetails(
					{
						kind: 'timeout',
						text: `${name} took too long to answer. Try again.`,
						actions: ['try-again'],
					},
					message,
				)
			return withDetails(
				{
					kind: 'connection',
					text: `Namzu couldn’t reach ${name}. Check your internet connection.`,
					actions: ['try-again'],
				},
				message,
			)
		}
		if (sentence.includes('rejected the request credentials')) {
			// No key was sent for a free model, so there is no key to blame.
			if (matched[1]?.toLowerCase() === 'zen' && status === 403 && /free[- ]?tier/i.test(body))
				return withDetails(
					{
						kind: 'free-refused',
						text: 'Zen didn’t accept the free model right now. Try again in a while, or choose another provider. A Zen API key also works.',
						actions: ['try-again', 'settings'],
					},
					message,
				)
			const model = MODEL_ACCESS.exec(body)
			if (model || (status === 403 && /\bmodel\b/i.test(body) && !KEY_PROBLEM.test(body)))
				return withDetails(
					{
						kind: 'model-access',
						text: `Your ${name} account can’t use ${model?.[1] ?? 'this model'}. Choose another model.`,
						actions: ['settings'],
					},
					message,
				)
			return withDetails(
				{
					kind: 'rejected-key',
					text: `${name} didn’t accept your key. Check it in Settings, then send again.`,
					actions: ['settings'],
				},
				message,
			)
		}
		if (sentence.includes('rate limited')) {
			const creditsRequired = CREDITS_REQUIRED.test(body)
			if (creditsRequired || OUT_OF_CREDIT.test(body))
				return withDetails(
					{
						kind: 'out-of-credit',
						text: creditsRequired
							? 'This model requires usage credits. Add credits or choose another model.'
							: `Your ${name} account is out of credit. Add credit in your ${name} billing page, then send again.`,
						actions: ['settings'],
					},
					message,
				)
			return withDetails(
				{
					kind: 'rate-limit',
					text: `${name} asked Namzu to slow down. Give it a minute.`,
					actions: ['try-again'],
				},
				message,
			)
		}
		if (sentence.includes('failed to complete'))
			return withDetails(
				{
					kind: 'server',
					text: `${name} had a problem on its side. Your message is saved.`,
					actions: ['try-again'],
				},
				message,
			)
		if (sentence.includes('context window'))
			return withDetails(
				{
					kind: 'too-long',
					text: 'This conversation is too long for the model. Try again, or choose a model with more room.',
					actions: ['try-again', 'settings'],
				},
				message,
			)
		if (sentence.includes('rejected the request as invalid')) {
			if (status === 404)
				return withDetails(
					{
						kind: 'model-missing',
						text: `${name} doesn’t offer that model to your account. Choose another model.`,
						actions: ['settings'],
					},
					message,
				)
			if (status === 413)
				return withDetails(
					{
						kind: 'too-large',
						text: `This message is too large for ${name}. Shorten it or remove an attachment, then send again.`,
						actions: [],
					},
					message,
				)
			return withDetails(
				{
					kind: 'rejected-request',
					text: `${name} couldn’t handle this request. Try a different model.`,
					actions: ['settings', 'try-again'],
				},
				message,
			)
		}
	}
	if (/without (?:reporting )?token usage|budget reservation/i.test(message))
		return {
			kind: 'bad-reply',
			text: `${providerLabel ? providerName(undefined, providerLabel) : 'The provider'} sent a reply Namzu couldn’t read. Try again.`,
			actions: ['try-again'],
			details: UNKNOWN_USAGE_DETAIL,
		}
	if (
		/no (?:api )?(?:key|credential)|requires a credential|not configured|set it up in namzu/i.test(
			message,
		)
	)
		return withDetails(
			{
				kind: 'missing-key',
				text: `There is no API key for ${providerName(undefined, providerLabel)}. Add one in Settings, then send again.`,
				actions: ['settings'],
			},
			message,
		)
	if (
		/connection (?:to namzu )?closed|not connected|did not answer|reopen (?:this|the) project/i.test(
			message,
		)
	)
		return withDetails(
			{
				kind: 'lost-connection',
				text: 'Namzu lost its connection and is reconnecting. Your conversation is safe.',
				actions: ['try-again'],
			},
			message,
		)
	// A sentence the product wrote for a person (an engine or Desktop refusal) is shown as written.
	if (isPlainMessage(message)) return { kind: 'other', text: message, actions: ['try-again'] }
	return withDetails(
		{
			kind: 'other',
			text: 'Something went wrong and this reply could not finish. Your message is saved.',
			actions: ['try-again'],
		},
		message,
	)
}

/**
 * The runtime refuses to repeat a stopped reply when it cannot prove what it cost. Those notices
 * speak of receipts, accounting and checkpoints; the person needs to know their message is safe
 * and what to do instead.
 */
export function describeBlockedRetry(notice: string): FriendlyFailure {
	if (/wait for this conversation.s active turn to settle/i.test(notice))
		return {
			kind: 'busy',
			text: 'Namzu is still finishing the last reply. Give it a moment.',
			actions: [],
		}
	if (/recorded human decision|recorded decision/i.test(notice))
		return {
			kind: 'busy',
			text: 'This reply is waiting for a decision before it can go on.',
			actions: [],
		}
	// Every other refusal is about usage Namzu cannot account for; the way on is the same.
	const unknown = /unresolved token usage|actual provider usage receipt/i.test(notice)
	if (/allowance is exhausted/i.test(notice))
		return {
			kind: 'cannot-repeat',
			text: 'This reply used up everything it was allowed, so Namzu can’t repeat it. Continue without this reply to put your message back in the message box and keep working here.',
			actions: ['continue'],
		}
	if (unknown)
		return {
			kind: 'cannot-repeat',
			text: 'Namzu can’t repeat this reply, because this conversation has a limit and it can’t tell how much the provider counted before it stopped. Continue without this reply to put your message back in the message box and keep working here.',
			actions: ['continue'],
		}
	return {
		kind: 'cannot-repeat',
		text: 'Namzu can’t repeat this reply. Continue without this reply to put your message back in the message box and keep working here.',
		actions: ['continue'],
	}
}

/**
 * What a stopped reply shows when it has both a cause and a refusal to repeat it. They are one
 * event, so they are one message: what happened, then the one way on. The cause's own next step
 * ("Try again", "Your message is saved") is dropped because repeating is refused, and its Details
 * stay. A refusal that is only "still finishing" or "waiting" is not a second cause and stays alone.
 */
export function combineStopped(
	cause: FriendlyFailure | undefined,
	blocked: FriendlyFailure | undefined,
): FriendlyFailure[] {
	if (!cause) return blocked ? [blocked] : []
	if (!blocked) return [cause]
	if (blocked.kind !== 'cannot-repeat') return [blocked]
	const what = cause.text
		.replace(/\s*Your message is saved\.?/i, '')
		.replace(/\s*Try again\.?\s*$/i, '')
		.replace(/,?\s*then send again\.?\s*$/i, '.')
		.trim()
	const actions: FailureAction[] = cause.actions.filter((action) => action !== 'try-again')
	for (const action of blocked.actions) if (!actions.includes(action)) actions.push(action)
	return [
		{
			kind: cause.kind,
			text:
				cause.kind === 'connection' || cause.kind === 'timeout'
					? `${what} ${blocked.text}`
					: `${what} Namzu can’t repeat this reply, so continue without it to put your message back in the message box.`,
			actions,
			...(cause.details ? { details: cause.details } : {}),
		},
	]
}

/** Seconds left in a provider's requested wait, rounded up so it never reads 0 while time remains. */
export function waitSeconds(wait: { at: number; delayMs: number }, now: number): number {
	return Math.max(0, Math.ceil((wait.at + wait.delayMs - now) / 1000))
}

/** Which repeat this is, "retry 2 of 3", when the wait carries the count; the first call is not one. */
function retryCount(wait: { attempt?: number; maxRetries?: number }): string | undefined {
	const { attempt, maxRetries } = wait
	if (!attempt || !maxRetries || attempt < 1 || maxRetries < 1) return undefined
	return `retry ${Math.min(attempt, maxRetries)} of ${maxRetries}`
}

/**
 * The line shown while the provider makes Namzu wait, so a long pause never reads as a hang. It
 * names the provider, the time left and which retry is next; the count changes every second, so it
 * is drawn but not announced each time (see `providerWaitAnnouncement`).
 */
export function providerWaitText(
	wait: { at: number; delayMs: number; throttled: boolean; attempt?: number; maxRetries?: number },
	now: number,
	name: string,
): string {
	const seconds = waitSeconds(wait, now)
	const tail = seconds > 0 ? `retrying in ${seconds}s` : 'retrying now'
	const count = retryCount(wait)
	const line = wait.throttled
		? `Waiting for ${name} to accept more requests… ${tail}`
		: `Couldn’t get an answer from ${name}… ${tail}`
	return count ? `${line} · ${count}` : line
}

/** What a screen reader hears about the wait: it never changes with the countdown, so it is said once. */
export function providerWaitAnnouncement(
	wait: { throttled: boolean; attempt?: number; maxRetries?: number },
	name: string,
): string {
	const count = retryCount(wait)
	const head = wait.throttled
		? `Waiting for ${name} to accept more requests.`
		: `Couldn’t get an answer from ${name}.`
	return `${head} Retrying soon${count ? ` (${count})` : ''}.`
}

/** The one line shown when the connection to Namzu dropped, for as long as it is true. */
export function lostConnectionText(project: { reconnecting?: boolean }): string {
	return project.reconnecting
		? 'Namzu lost its connection. Reconnecting…'
		: 'Namzu couldn’t reconnect. Your conversation is safe. Choose Reconnect to try again.'
}

/**
 * An external engine that would not start, in words a person can act on. The engine's
 * own message is about a pipe or a protocol; the cause a person can fix is that it is not
 * installed, not signed in, or not working.
 */
export function describeEngineFailure(raw: string, engineName: string): string | undefined {
	if (
		/engine connection closed|engine (?:process )?(?:exited|stopped)|app-server|spawn .*ENOENT|command not found|not (?:found|installed)|did not answer|connection closed/i.test(
			raw,
		)
	)
		return `${engineName} could not start. Check that it is installed on this computer and that you are signed in to it, then choose Retry setup.`
	return undefined
}
