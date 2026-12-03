/**
 * The colour tables behind every theme. A palette is data only: `theme.ts`
 * holds the live object the TUI reads, and `theme-store.ts` decides which
 * palette fills it.
 *
 * `dark` is the look Namzu has always had (phosphor green on the terminal's
 * own background) and is the default. `light` is its inverse: the same hues
 * pulled darker so they read on a pale background. The two `-daltonized`
 * variants move every red-versus-green meaning (done and failed, added and
 * removed) onto a blue-versus-red axis. The two `-ansi` variants use only the
 * terminal's own sixteen named colours, so they follow whatever colour scheme
 * the terminal is set to.
 */

export const THEME_NAMES = [
	'dark',
	'light',
	'dark-daltonized',
	'light-daltonized',
	'dark-ansi',
	'light-ansi',
] as const

export type ThemeName = (typeof THEME_NAMES)[number]

/** What the setting may hold: a concrete theme, or `auto` (follow the terminal). */
export type ThemeSetting = 'auto' | ThemeName

/**
 * The backgrounds a diff row is drawn on. Six tokens: a whole added or removed row, the same dimmed
 * for a change that was refused, and the words that differ inside a changed pair of rows.
 */
export interface DiffColors {
	readonly added: string
	readonly removed: string
	readonly addedDimmed: string
	readonly removedDimmed: string
	readonly addedWord: string
	readonly removedWord: string
}

export type Rgb = readonly [number, number, number]

export interface SemanticColors {
	/** Canvas background — the whole UI sits on this. */
	readonly background: string
	readonly text: {
		readonly primary: string
		readonly secondary: string
		readonly muted: string
	}
	readonly accent: {
		readonly user: string
		readonly assistant: string
		readonly system: string
		readonly tool: string
		/**
		 * The hypermode session mode's own colour (violet), used wherever the
		 * mode is named: the effort slider's last stop and the composer tag.
		 * Never a status colour.
		 */
		readonly hypermode: string
		/**
		 * The composer in shell mode (a leading `!`): both rules, the `!` mark and
		 * the hint row. Namzu's green in the default palettes and the named
		 * colour of the terminal's own scheme in the 16-colour ones; the two
		 * daltonized palettes take their blue user accent, because green is the
		 * hue they exist to avoid.
		 */
		readonly shellMode: string
		/**
		 * An armed composer trigger (lavender): its words in the draft and its tag
		 * row. A lighter relative of the session mode's violet, so the typed word
		 * and the mode it opts into read as one family.
		 */
		readonly trigger: string
		/**
		 * The moving letter of an armed word's one sweep (a lighter lavender
		 * than `trigger`).
		 */
		readonly triggerHead: string
		/**
		 * The workspace overlay's navigate cursor (sky). Kept apart from the
		 * resize mode's violet, so the two modes never read as one.
		 */
		readonly navigate: string
		/** Plan mode in the footer's mode item (teal). */
		readonly plan: string
		/** Background shells in the footer pill (cyan). */
		readonly shells: string
	}
	readonly status: {
		readonly ok: string
		readonly warn: string
		readonly error: string
		/** A merged pull request (purple). */
		readonly merged: string
	}
	readonly border: {
		readonly default: string
		readonly focus: string
	}
	/**
	 * The colours of syntax in a fenced code block. Every other character of a block
	 * that has a language is drawn in `text.primary`; a block without one stays in
	 * one accent colour. `added` and `removed` colour a whole line of a diff block,
	 * which also begins with `+` or `-`, so the colour is never the only sign.
	 */
	readonly code: {
		readonly keyword: string
		readonly string: string
		readonly number: string
		readonly comment: string
		/** The name of a function, method or attribute. */
		readonly name: string
		/** The name of a type or class. */
		readonly type: string
		/** `true`, `null` and the other literal values. */
		readonly literal: string
		readonly added: string
		readonly removed: string
	}
	/**
	 * The working line's three letter states: already swept, the sweep's edge and
	 * not yet reached. `rgb` is where the stall tint starts from; absent for a
	 * palette that may only use named colours, which then never tints.
	 */
	readonly live: {
		readonly done: string
		readonly edge: string
		readonly ahead: string
		readonly rgb?: { readonly done: Rgb; readonly edge: Rgb; readonly ahead: Rgb }
	}
	/** The `/context` grid and its legend: one colour for each category of the window. */
	readonly context: {
		readonly systemPrompt: string
		readonly systemTools: string
		readonly mcpTools: string
		readonly mcpInstructions: string
		readonly agents: string
		readonly memory: string
		readonly skills: string
		readonly messages: string
		readonly buffer: string
		readonly free: string
	}
	/** The hypermode glow on the composer's rule: three steps, light to deep. */
	readonly glow: readonly [string, string, string]
	/**
	 * The quiet background behind the person's own message, and behind one that is
	 * queued and not yet sent (greyer). Empty means no tint: the named-colour
	 * palettes follow the terminal's own scheme and paint no background of theirs.
	 */
	readonly tint: { readonly user: string; readonly queued: string }
	/** Diff row backgrounds: for a terminal with 24-bit colour, and for every other one. */
	readonly diff: { readonly truecolor: DiffColors; readonly basic: DiffColors }
}

const NAMED_DIFF: DiffColors = {
	added: 'green',
	removed: 'red',
	addedDimmed: 'green',
	removedDimmed: 'red',
	addedWord: 'greenBright',
	removedWord: 'redBright',
}

const NAMED_DIFF_COLOURBLIND: DiffColors = {
	added: 'blue',
	removed: 'red',
	addedDimmed: 'blue',
	removedDimmed: 'red',
	addedWord: 'blueBright',
	removedWord: 'redBright',
}

const DARK: SemanticColors = {
	background: '#0b0f0c',
	text: { primary: 'ansi256(252)', secondary: 'ansi256(248)', muted: 'ansi256(245)' },
	accent: {
		user: 'ansi256(83)',
		assistant: 'ansi256(83)',
		system: 'ansi256(109)',
		tool: 'ansi256(248)',
		hypermode: 'ansi256(141)',
		shellMode: 'ansi256(83)',
		trigger: 'ansi256(147)',
		triggerHead: 'ansi256(189)',
		navigate: 'ansi256(117)',
		plan: 'ansi256(73)',
		shells: 'ansi256(37)',
	},
	status: {
		ok: 'ansi256(77)',
		warn: 'ansi256(221)',
		error: 'ansi256(203)',
		merged: 'ansi256(135)',
	},
	border: { default: 'ansi256(239)', focus: 'ansi256(83)' },
	code: {
		keyword: 'ansi256(176)',
		string: 'ansi256(180)',
		number: 'ansi256(215)',
		comment: 'ansi256(244)',
		name: 'ansi256(111)',
		type: 'ansi256(80)',
		literal: 'ansi256(141)',
		added: 'ansi256(114)',
		removed: 'ansi256(210)',
	},
	live: {
		done: 'greenBright',
		edge: 'whiteBright',
		ahead: 'ansi256(245)',
		rgb: { done: [85, 255, 85], edge: [255, 255, 255], ahead: [138, 138, 138] },
	},
	context: {
		systemPrompt: 'ansi256(245)',
		systemTools: 'ansi256(248)',
		mcpTools: 'ansi256(37)',
		mcpInstructions: 'ansi256(77)',
		agents: 'ansi256(147)',
		memory: 'ansi256(173)',
		skills: 'ansi256(221)',
		messages: 'ansi256(141)',
		buffer: 'ansi256(245)',
		free: 'ansi256(239)',
	},
	glow: ['ansi256(183)', 'ansi256(141)', 'ansi256(97)'],
	tint: { user: 'rgb(30,40,34)', queued: 'rgb(38,38,38)' },
	diff: {
		truecolor: {
			added: 'rgb(34,92,43)',
			removed: 'rgb(122,41,54)',
			addedDimmed: 'rgb(71,88,74)',
			removedDimmed: 'rgb(105,72,77)',
			addedWord: 'rgb(56,166,96)',
			removedWord: 'rgb(179,89,107)',
		},
		basic: NAMED_DIFF,
	},
}

const LIGHT: SemanticColors = {
	background: '#ffffff',
	text: { primary: 'ansi256(235)', secondary: 'ansi256(239)', muted: 'ansi256(243)' },
	accent: {
		user: 'ansi256(28)',
		assistant: 'ansi256(28)',
		system: 'ansi256(24)',
		tool: 'ansi256(239)',
		hypermode: 'ansi256(91)',
		shellMode: 'ansi256(28)',
		trigger: 'ansi256(98)',
		triggerHead: 'ansi256(55)',
		navigate: 'ansi256(25)',
		plan: 'ansi256(30)',
		shells: 'ansi256(30)',
	},
	status: {
		ok: 'ansi256(28)',
		warn: 'ansi256(130)',
		error: 'ansi256(124)',
		merged: 'ansi256(91)',
	},
	border: { default: 'ansi256(250)', focus: 'ansi256(28)' },
	code: {
		keyword: 'ansi256(127)',
		string: 'ansi256(28)',
		number: 'ansi256(130)',
		comment: 'ansi256(243)',
		name: 'ansi256(25)',
		type: 'ansi256(23)',
		literal: 'ansi256(91)',
		added: 'ansi256(28)',
		removed: 'ansi256(124)',
	},
	live: {
		done: 'ansi256(28)',
		edge: 'ansi256(16)',
		ahead: 'ansi256(243)',
		rgb: { done: [0, 135, 0], edge: [0, 0, 0], ahead: [118, 118, 118] },
	},
	context: {
		systemPrompt: 'ansi256(243)',
		systemTools: 'ansi256(240)',
		mcpTools: 'ansi256(30)',
		mcpInstructions: 'ansi256(28)',
		agents: 'ansi256(97)',
		memory: 'ansi256(130)',
		skills: 'ansi256(136)',
		messages: 'ansi256(91)',
		buffer: 'ansi256(243)',
		free: 'ansi256(250)',
	},
	glow: ['ansi256(97)', 'ansi256(91)', 'ansi256(55)'],
	tint: { user: 'rgb(226,238,229)', queued: 'rgb(236,236,236)' },
	diff: {
		truecolor: {
			added: 'rgb(200,238,208)',
			removed: 'rgb(255,214,220)',
			addedDimmed: 'rgb(226,236,228)',
			removedDimmed: 'rgb(240,226,228)',
			addedWord: 'rgb(128,213,146)',
			removedWord: 'rgb(244,158,170)',
		},
		basic: NAMED_DIFF,
	},
}

const DARK_DALTONIZED: SemanticColors = {
	...DARK,
	tint: { user: 'rgb(28,36,48)', queued: 'rgb(38,38,38)' },
	accent: {
		...DARK.accent,
		user: 'ansi256(81)',
		assistant: 'ansi256(81)',
		shellMode: 'ansi256(81)',
	},
	status: {
		ok: 'ansi256(75)',
		warn: 'ansi256(220)',
		error: 'ansi256(209)',
		merged: 'ansi256(135)',
	},
	border: { default: 'ansi256(239)', focus: 'ansi256(81)' },
	code: {
		keyword: 'ansi256(226)',
		string: 'ansi256(110)',
		number: 'ansi256(172)',
		comment: 'ansi256(244)',
		name: 'ansi256(69)',
		type: 'ansi256(158)',
		literal: 'ansi256(167)',
		added: 'ansi256(75)',
		removed: 'ansi256(209)',
	},
	live: {
		done: 'ansi256(81)',
		edge: 'whiteBright',
		ahead: 'ansi256(245)',
		rgb: { done: [95, 215, 255], edge: [255, 255, 255], ahead: [138, 138, 138] },
	},
	context: {
		systemPrompt: 'ansi256(245)',
		systemTools: 'ansi256(248)',
		mcpTools: 'ansi256(37)',
		mcpInstructions: 'ansi256(75)',
		agents: 'ansi256(147)',
		memory: 'ansi256(173)',
		skills: 'ansi256(221)',
		messages: 'ansi256(141)',
		buffer: 'ansi256(245)',
		free: 'ansi256(239)',
	},
	diff: {
		truecolor: {
			added: 'rgb(0,68,102)',
			removed: 'rgb(102,0,0)',
			addedDimmed: 'rgb(52,72,86)',
			removedDimmed: 'rgb(86,52,52)',
			addedWord: 'rgb(0,119,179)',
			removedWord: 'rgb(179,0,0)',
		},
		basic: NAMED_DIFF_COLOURBLIND,
	},
}

const LIGHT_DALTONIZED: SemanticColors = {
	...LIGHT,
	tint: { user: 'rgb(226,235,248)', queued: 'rgb(236,236,236)' },
	accent: {
		...LIGHT.accent,
		user: 'ansi256(25)',
		assistant: 'ansi256(25)',
		shellMode: 'ansi256(25)',
		trigger: 'ansi256(30)',
		navigate: 'ansi256(30)',
	},
	status: { ok: 'ansi256(25)', warn: 'ansi256(130)', error: 'ansi256(160)', merged: 'ansi256(91)' },
	border: { default: 'ansi256(250)', focus: 'ansi256(25)' },
	code: {
		keyword: 'ansi256(17)',
		string: 'ansi256(52)',
		number: 'ansi256(29)',
		comment: 'ansi256(243)',
		name: 'ansi256(130)',
		type: 'ansi256(21)',
		literal: 'ansi256(97)',
		added: 'ansi256(25)',
		removed: 'ansi256(130)',
	},
	live: {
		done: 'ansi256(25)',
		edge: 'ansi256(16)',
		ahead: 'ansi256(243)',
		rgb: { done: [0, 95, 175], edge: [0, 0, 0], ahead: [118, 118, 118] },
	},
	context: {
		systemPrompt: 'ansi256(243)',
		systemTools: 'ansi256(240)',
		mcpTools: 'ansi256(30)',
		mcpInstructions: 'ansi256(25)',
		agents: 'ansi256(97)',
		memory: 'ansi256(130)',
		skills: 'ansi256(136)',
		messages: 'ansi256(91)',
		buffer: 'ansi256(243)',
		free: 'ansi256(250)',
	},
	diff: {
		truecolor: {
			added: 'rgb(190,222,250)',
			removed: 'rgb(255,208,208)',
			addedDimmed: 'rgb(222,232,242)',
			removedDimmed: 'rgb(240,226,226)',
			addedWord: 'rgb(120,170,230)',
			removedWord: 'rgb(240,140,140)',
		},
		basic: NAMED_DIFF_COLOURBLIND,
	},
}

const DARK_ANSI: SemanticColors = {
	background: 'black',
	text: { primary: 'whiteBright', secondary: 'white', muted: 'blackBright' },
	accent: {
		user: 'greenBright',
		assistant: 'greenBright',
		system: 'cyan',
		tool: 'white',
		hypermode: 'magentaBright',
		shellMode: 'greenBright',
		trigger: 'magentaBright',
		triggerHead: 'whiteBright',
		navigate: 'cyanBright',
		plan: 'cyan',
		shells: 'blue',
	},
	status: { ok: 'green', warn: 'yellow', error: 'redBright', merged: 'magenta' },
	border: { default: 'blackBright', focus: 'greenBright' },
	code: {
		keyword: 'magentaBright',
		string: 'yellow',
		number: 'cyan',
		comment: 'blackBright',
		name: 'blueBright',
		type: 'cyanBright',
		literal: 'magenta',
		added: 'greenBright',
		removed: 'redBright',
	},
	live: { done: 'greenBright', edge: 'whiteBright', ahead: 'blackBright' },
	context: {
		systemPrompt: 'blackBright',
		systemTools: 'white',
		mcpTools: 'cyan',
		mcpInstructions: 'blueBright',
		agents: 'magentaBright',
		memory: 'red',
		skills: 'yellowBright',
		messages: 'magenta',
		buffer: 'blackBright',
		free: 'blackBright',
	},
	glow: ['magentaBright', 'magenta', 'blackBright'],
	tint: { user: '', queued: '' },
	diff: { truecolor: NAMED_DIFF, basic: NAMED_DIFF },
}

const LIGHT_ANSI: SemanticColors = {
	background: 'white',
	text: { primary: 'black', secondary: 'blackBright', muted: 'blackBright' },
	accent: {
		user: 'green',
		assistant: 'green',
		system: 'blue',
		tool: 'blackBright',
		hypermode: 'magenta',
		shellMode: 'green',
		trigger: 'magenta',
		triggerHead: 'blue',
		navigate: 'blue',
		plan: 'cyan',
		shells: 'cyan',
	},
	status: { ok: 'green', warn: 'yellow', error: 'red', merged: 'magenta' },
	border: { default: 'blackBright', focus: 'green' },
	code: {
		keyword: 'magenta',
		string: 'green',
		number: 'blue',
		comment: 'blackBright',
		name: 'cyan',
		type: 'yellow',
		literal: 'red',
		added: 'green',
		removed: 'red',
	},
	live: { done: 'green', edge: 'black', ahead: 'blackBright' },
	context: {
		systemPrompt: 'blackBright',
		systemTools: 'black',
		mcpTools: 'cyan',
		mcpInstructions: 'blue',
		agents: 'magenta',
		memory: 'red',
		skills: 'yellow',
		messages: 'green',
		buffer: 'blackBright',
		free: 'blackBright',
	},
	glow: ['magentaBright', 'magenta', 'blackBright'],
	tint: { user: '', queued: '' },
	diff: { truecolor: NAMED_DIFF, basic: NAMED_DIFF },
}

export const PALETTES: Readonly<Record<ThemeName, SemanticColors>> = {
	dark: DARK,
	light: LIGHT,
	'dark-daltonized': DARK_DALTONIZED,
	'light-daltonized': LIGHT_DALTONIZED,
	'dark-ansi': DARK_ANSI,
	'light-ansi': LIGHT_ANSI,
}

/** The picker's rows, in order: label and a plain line on what the theme is for. */
export const THEME_CHOICES: readonly {
	readonly value: ThemeSetting
	readonly label: string
	readonly description: string
}[] = [
	{
		value: 'auto',
		label: 'Auto (match terminal)',
		description: 'Dark or light, as the terminal is.',
	},
	{ value: 'dark', label: 'Dark mode', description: 'Namzu’s own look, for a dark terminal.' },
	{ value: 'light', label: 'Light mode', description: 'The same look, for a light terminal.' },
	{
		value: 'dark-daltonized',
		label: 'Dark mode (colorblind-friendly)',
		description: 'Blue and red in place of green and red.',
	},
	{
		value: 'light-daltonized',
		label: 'Light mode (colorblind-friendly)',
		description: 'Blue and red in place of green and red.',
	},
	{
		value: 'dark-ansi',
		label: 'Dark mode (ANSI colors only)',
		description: 'Only the terminal’s own sixteen colors.',
	},
	{
		value: 'light-ansi',
		label: 'Light mode (ANSI colors only)',
		description: 'Only the terminal’s own sixteen colors.',
	},
]

/** The picker label for a setting, e.g. `Dark mode`. */
export function themeLabel(setting: ThemeSetting): string {
	return THEME_CHOICES.find((choice) => choice.value === setting)?.label ?? 'Dark mode'
}

/** A setting from user input: the exact name, or undefined when it is not one. */
export function parseThemeSetting(value: unknown): ThemeSetting | undefined {
	if (value === 'auto') return 'auto'
	return THEME_NAMES.find((name) => name === value)
}

/** `auto` follows what was detected (dark when nothing was); a name is itself. */
export function resolveTheme(setting: unknown, detected: 'dark' | 'light' | undefined): ThemeName {
	const parsed = parseThemeSetting(setting)
	if (parsed === undefined) return 'dark'
	if (parsed === 'auto') return detected ?? 'dark'
	return parsed
}
