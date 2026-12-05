import type { ToolOutputWindow } from '../types/tool/index.js'
import { plainTerminalText } from '../utils/plain-terminal-text.js'

const MAX_LINES = 200
const MAX_BYTES = 32 * 1024

export function limitOutputLines(lines: readonly string[], omitted: number) {
	const kept: string[] = []
	let bytes = 0
	for (let index = lines.length - 1; index >= Math.max(0, lines.length - MAX_LINES); index--) {
		const line = lines[index] ?? ''
		const size = Buffer.byteLength(line) + 1
		if (bytes + size > MAX_BYTES) break
		bytes += size
		kept.push(line)
	}
	return { lines: kept.reverse(), omitted: omitted + lines.length - kept.length }
}

export function limitOutputWindow(output: ToolOutputWindow): ToolOutputWindow {
	return {
		sequence: output.sequence,
		stdout: limitOutputLines(output.stdout.lines, output.stdout.omitted),
		stderr: limitOutputLines(output.stderr.lines, output.stderr.omitted),
	}
}

class StreamWindow {
	private partial = ''
	private oversized = false
	private completed: { line: string; bytes: number }[] = []
	private bytes = 0
	private omitted = 0

	append(data: string) {
		let start = 0
		for (let end = data.indexOf('\n'); end >= 0; end = data.indexOf('\n', start)) {
			this.appendPartial(data.slice(start, end))
			this.completeLine()
			this.partial = ''
			this.oversized = false
			start = end + 1
		}
		this.appendPartial(data.slice(start))
	}

	private completeLine() {
		const line = this.oversized ? '' : plainTerminalText(this.partial.replace(/\r$/, ''))
		const bytes = this.oversized ? MAX_BYTES + 1 : Buffer.byteLength(line) + 1
		if (bytes > MAX_BYTES) {
			this.omitted += this.completed.length + 1
			this.completed = []
			this.bytes = 0
			return
		}
		while (this.completed.length >= MAX_LINES || this.bytes + bytes > MAX_BYTES) {
			const oldest = this.completed.shift()
			if (!oldest) break
			this.bytes -= oldest.bytes
			this.omitted++
		}
		this.completed.push({ line, bytes })
		this.bytes += bytes
	}

	private appendPartial(text: string) {
		if (this.oversized) return
		if (this.partial.length + text.length > MAX_BYTES) {
			this.partial = ''
			this.oversized = true
			return
		}
		this.partial += text
	}

	snapshot(): ToolOutputWindow['stdout'] {
		if (this.oversized) return { lines: [], omitted: this.omitted + this.completed.length + 1 }
		const lines = this.completed.map(({ line }) => line)
		const partial = plainTerminalText(this.partial)
		if (partial) return limitOutputLines([...lines, partial], this.omitted)
		return { lines, omitted: this.omitted }
	}
}

export class ShellOutputWindow {
	private streams = { stdout: new StreamWindow(), stderr: new StreamWindow() }
	private sequence = 0

	append(stream: 'stdout' | 'stderr', data: string): ToolOutputWindow {
		this.streams[stream].append(data)
		return {
			sequence: ++this.sequence,
			stdout: this.streams.stdout.snapshot(),
			stderr: this.streams.stderr.snapshot(),
		}
	}
}
