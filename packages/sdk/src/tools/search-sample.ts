import type { SearchMatch } from '../types/tool/presentation.js'

export function searchSample() {
	const entries: SearchMatch[] = []
	let bytes = 2
	return {
		add(path: unknown, line?: unknown, text?: unknown) {
			if (
				entries.length >= 20 ||
				typeof path !== 'string' ||
				path.length > 960 ||
				path.trim() !== path ||
				/^[\\/]|[:\\\p{Cc}]/u.test(path) ||
				path.split('/').some((part) => !part || part === '.' || part === '..')
			)
				return
			const entry: SearchMatch = {
				path,
				...(typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? { line } : {}),
				...(typeof text === 'string'
					? { text: Array.from(text.slice(0, 320)).slice(0, 160).join('') }
					: {}),
			}
			const size = Buffer.byteLength(JSON.stringify(entry)) + (entries.length ? 1 : 0)
			if (bytes + size > 2048) return
			entries.push(entry)
			bytes += size
		},
		get entries(): readonly SearchMatch[] {
			return entries
		},
	}
}

export function admitSearchSample(value: unknown): readonly SearchMatch[] | undefined {
	if (!Array.isArray(value)) return undefined
	const sample = searchSample()
	for (const entry of value.slice(0, 20)) {
		if (entry && typeof entry === 'object') sample.add(entry.path, entry.line, entry.text)
	}
	return sample.entries.length ? sample.entries : undefined
}
