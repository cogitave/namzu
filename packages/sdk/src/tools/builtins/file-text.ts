import { humanBytes } from './read-render.js'

// Keep a leading BOM in the body so read-modify-write tools can round-trip it.
export function decodeFileText(bytes: Buffer): string | undefined {
	try {
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
	} catch {
		return undefined
	}
}

export function unreadableFileText(bytes: number): string {
	return `This file is not readable as text (${humanBytes(bytes)} of binary or non-UTF-8 data). Inspect it with a shell command such as file or xxd, or use a tool made for its format.`
}
