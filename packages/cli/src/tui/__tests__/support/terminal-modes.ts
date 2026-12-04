/**
 * The terminal modes a program leaves set, read off the bytes it wrote.
 *
 * A terminal emulator keeps these as state, but not all of them are visible from outside (the
 * cursor's visibility, the keyboard protocol's flag stack and synchronized output are not in
 * `@xterm/headless`'s public mode list), so the bytes are replayed here instead: every private
 * mode set or reset, the keypad mode, the kitty keyboard flag stack and `modifyOtherKeys`.
 */

export interface TerminalModes {
	/** Pointer tracking modes currently on (1000, 1002, 1003) and their encodings (1005, 1006, 1015, 1016). */
	readonly mouse: readonly number[]
	readonly bracketedPaste: boolean
	readonly alternateScreen: boolean
	readonly focusReporting: boolean
	/** The kitty keyboard flags in force (0 when the stack is empty or its top is 0). */
	readonly kittyFlags: number
	readonly cursorVisible: boolean
	readonly applicationKeypad: boolean
	readonly applicationCursorKeys: boolean
	readonly synchronizedOutput: boolean
	readonly modifyOtherKeys: number
}

/** What a terminal is before any program has touched it. */
export const DEFAULT_MODES: TerminalModes = {
	mouse: [],
	bracketedPaste: false,
	alternateScreen: false,
	focusReporting: false,
	kittyFlags: 0,
	cursorVisible: true,
	applicationKeypad: false,
	applicationCursorKeys: false,
	synchronizedOutput: false,
	modifyOtherKeys: 0,
}

const MOUSE_MODES = new Set([9, 1000, 1001, 1002, 1003, 1005, 1006, 1015, 1016])
const ALTERNATE_SCREEN_MODES = new Set([47, 1047, 1049])

// biome-ignore lint/suspicious/noControlCharactersInRegex: the sequences start with the ESC byte
const SEQUENCE = /\u001b(?:\[([<=>?]?)([0-9;:]*)([ -/]*)([@-~])|([=>]))/g

/** Replay `raw` (everything the program wrote, in order) from a terminal in its default state. */
export function modesAfter(raw: string, start: TerminalModes = DEFAULT_MODES): TerminalModes {
	const privateModes = new Set<number>(start.mouse)
	const set = (mode: number, on: boolean): void => {
		if (on) privateModes.add(mode)
		else privateModes.delete(mode)
	}
	if (start.bracketedPaste) privateModes.add(2004)
	if (start.alternateScreen) privateModes.add(1049)
	if (start.focusReporting) privateModes.add(1004)
	if (start.applicationCursorKeys) privateModes.add(1)
	if (start.synchronizedOutput) privateModes.add(2026)
	let cursorVisible = start.cursorVisible
	let keypad = start.applicationKeypad
	let modifyOtherKeys = start.modifyOtherKeys
	// The kitty stack: the base flags are set by `CSI = f ; m u`, pushes and pops move above them.
	const stack: number[] = start.kittyFlags > 0 ? [start.kittyFlags] : []
	let base = 0

	for (const match of raw.matchAll(SEQUENCE)) {
		const [, prefix = '', params = '', , final, shortForm] = match
		if (shortForm !== undefined) {
			keypad = shortForm === '='
			continue
		}
		const numbers = params.split(';').map((part) => Number.parseInt(part, 10))
		if (prefix === '?' && (final === 'h' || final === 'l')) {
			for (const mode of numbers) {
				if (Number.isNaN(mode)) continue
				if (mode === 25) cursorVisible = final === 'h'
				else set(mode, final === 'h')
			}
		} else if (final === 'u' && prefix === '>') {
			stack.push(Number.isNaN(numbers[0] as number) ? 0 : (numbers[0] as number))
		} else if (final === 'u' && prefix === '<') {
			const count = Number.isNaN(numbers[0] as number) ? 1 : (numbers[0] as number)
			stack.splice(Math.max(0, stack.length - count), count)
		} else if (final === 'u' && prefix === '=') {
			const flags = Number.isNaN(numbers[0] as number) ? 0 : (numbers[0] as number)
			const how = numbers[1] === undefined || Number.isNaN(numbers[1]) ? 1 : numbers[1]
			const current = stack.length > 0 ? (stack[stack.length - 1] as number) : base
			const next = how === 2 ? current | flags : how === 3 ? current & ~flags : flags
			if (stack.length > 0) stack[stack.length - 1] = next
			else base = next
		} else if (final === 'm' && prefix === '>' && numbers[0] === 4) {
			modifyOtherKeys = Number.isNaN(numbers[1] as number) ? 0 : (numbers[1] as number)
		} else if (final === 'm' && prefix === '?' && numbers[0] === 4) {
			modifyOtherKeys = 0
		}
	}

	return {
		mouse: [...privateModes].filter((mode) => MOUSE_MODES.has(mode)).sort((a, b) => a - b),
		bracketedPaste: privateModes.has(2004),
		alternateScreen: [...privateModes].some((mode) => ALTERNATE_SCREEN_MODES.has(mode)),
		focusReporting: privateModes.has(1004),
		kittyFlags: stack.length > 0 ? (stack[stack.length - 1] as number) : base,
		cursorVisible,
		applicationKeypad: keypad || privateModes.has(66),
		applicationCursorKeys: privateModes.has(1),
		synchronizedOutput: privateModes.has(2026),
		modifyOtherKeys,
	}
}
