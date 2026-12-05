export interface CustomEndpoint {
	readonly name: string
	readonly baseUrl: string
	readonly wireKind: 'chat-completions' | 'messages'
	readonly headerNames?: readonly string[]
	readonly models: readonly [string, ...string[]]
}

const endpointKeys = ['name', 'baseUrl', 'wireKind', 'headerNames', 'models']
const forbiddenHeaders =
	/^(?:host|connection|content-length|content-type|transfer-encoding|upgrade|cookie|proxy-.*|sec-.*|[a-z]+-version)$/i

export function parseCustomEndpoints(value: unknown): CustomEndpoint[] {
	if (!Array.isArray(value) || value.length > 100) throw new Error('Enter a list of endpoints.')
	const names = new Set<string>()
	return value.map((item: unknown) => {
		if (!item || typeof item !== 'object' || Array.isArray(item))
			throw new Error('Enter an endpoint with a name, URL, wire format and models.')
		const { name, baseUrl, wireKind, headerNames, models } = item as Record<string, unknown>
		if (Object.keys(item).some((key) => !endpointKeys.includes(key)))
			throw new Error('An endpoint contains an unknown field.')
		if (
			typeof name !== 'string' ||
			!name.trim() ||
			name !== name.trim() ||
			name.length > 100 ||
			/[\p{Cc}\p{Cf}]/u.test(name)
		)
			throw new Error('Enter a valid endpoint name.')
		const nameKey = name.normalize('NFC').toLowerCase()
		if (names.has(nameKey)) throw new Error('Endpoint names must be unique.')
		names.add(nameKey)
		if (wireKind !== 'chat-completions' && wireKind !== 'messages')
			throw new Error('Choose a supported wire format.')
		const url = typeof baseUrl === 'string' && baseUrl.length < 2048 ? URL.parse(baseUrl) : null
		if (
			!url ||
			typeof baseUrl !== 'string' ||
			!/^https?:\/\//i.test(baseUrl) ||
			!['http:', 'https:'].includes(url.protocol) ||
			url.username ||
			url.password ||
			/[?#\\\s\p{Cc}]/u.test(baseUrl) ||
			/^https?:\/\/[^/]*@/i.test(baseUrl)
		)
			throw new Error(
				'Enter an HTTP or HTTPS base URL without credentials, a query, or a fragment.',
			)
		if (
			!Array.isArray(models) ||
			models.length === 0 ||
			models.length > 100 ||
			models.some(
				(model) =>
					typeof model !== 'string' ||
					!model.trim() ||
					model !== model.trim() ||
					model.length > 400 ||
					/[\p{Cc}\p{Cf}]/u.test(model),
			) ||
			new Set(models).size !== models.length
		)
			throw new Error('Enter unique model IDs, one or more per endpoint.')
		if (
			headerNames !== undefined &&
			(!Array.isArray(headerNames) ||
				headerNames.length > 20 ||
				headerNames.some(
					(header) =>
						typeof header !== 'string' ||
						!/^[!#$%&'*+.^_`|~0-9a-z-]{1,100}$/i.test(header) ||
						forbiddenHeaders.test(header),
				) ||
				new Set(headerNames.map((header: string) => header.toLowerCase())).size !==
					headerNames.length)
		)
			throw new Error('Enter unique credential header names without values or reserved headers.')
		return {
			name,
			baseUrl: url.href.replace(/\/+$/, ''),
			wireKind,
			models: [models[0], ...models.slice(1)],
			...(headerNames?.length
				? { headerNames: headerNames.map((name: string) => name.toLowerCase()) }
				: {}),
		}
	})
}
