import { extname } from 'node:path'

export const MAX_CODE_FILE_BYTES = 1_000_000
const TARGET = 1_000
const MINIMUM = 50
const OVERLAP = 80
const PARSED_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'])

export interface CodeBlock {
	readonly startLine: number
	readonly endLine: number
	readonly code: string
}

async function syntaxEnds(path: string, source: string): Promise<readonly number[]> {
	if (!PARSED_EXTENSIONS.has(extname(path).toLowerCase())) return []
	try {
		const { parseSync } = await import('oxc-parser')
		const parsed = parseSync(path, source)
		if (parsed.errors.length > 0) return []
		return parsed.program.body.map(({ end }) => {
			if (source[end] === '\n') return end + 1
			if (source.startsWith('\r\n', end)) return end + 2
			return end
		})
	} catch {
		return []
	}
}

function upperBound(offsets: readonly number[], offset: number): number {
	let low = 0
	let high = offsets.length
	while (low < high) {
		const mid = (low + high) >>> 1
		if (Number(offsets[mid]) <= offset) low = mid + 1
		else high = mid
	}
	return low
}

function boundary(offsets: readonly number[], limit: number): number {
	return offsets[upperBound(offsets, limit) - 1] ?? 0
}

/** Keep source slices verbatim and report inclusive, one-based line numbers. */
export async function chunkCode(path: string, source: string): Promise<CodeBlock[]> {
	if (Buffer.byteLength(source) > MAX_CODE_FILE_BYTES || source.trim().length < MINIMUM) return []
	const syntax = await syntaxEnds(path, source)
	const lines = [0]
	for (let at = source.indexOf('\n'); at >= 0; at = source.indexOf('\n', at + 1)) {
		lines.push(at + 1)
	}
	const blocks: CodeBlock[] = []
	let start = 0
	while (start < source.length) {
		const limit = start + TARGET
		let end = source.length
		const syntaxEnd = boundary(syntax, limit)
		if (limit < end) {
			const lineEnd = boundary(lines, limit)
			end = syntaxEnd >= start + MINIMUM ? syntaxEnd : lineEnd >= start + MINIMUM ? lineEnd : limit
			if (source.length - end < MINIMUM) end = source.length
			// Slice between Unicode characters when a single long line needs a hard cut.
			const next = source.charCodeAt(end)
			if (next >= 0xdc00 && next <= 0xdfff) end += 1
		}
		const code = source.slice(start, end)
		if (code.length >= MINIMUM && code.trim()) {
			blocks.push({
				startLine: upperBound(lines, start),
				endLine: upperBound(lines, end - 1),
				code,
			})
		}
		const previousLine = boundary(lines, end - 1)
		start =
			end !== source.length &&
			end !== syntaxEnd &&
			previousLine >= end - OVERLAP &&
			end - start > OVERLAP + MINIMUM
				? previousLine
				: end
	}
	return blocks
}
