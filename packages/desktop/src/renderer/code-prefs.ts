import { registerCustomTheme, resolveTheme } from '@pierre/diffs'
import { useSyncExternalStore } from 'react'
import { DEFAULT_LIGHT_CODE_THEME, codeThemeIds } from '../shared/code-themes.js'
import type { DesktopSettings } from '../shared/settings-protocol.js'
import { APPEARANCE_PREFS_KEY } from './appearance-prefs.js'
import { viewState } from './view-state.js'

// Keep the bundled theme's syntax scopes and hues, using darker foregrounds that also
// read on the addition and deletion tints. The preview and code views share this theme.
const lightSyntaxColours: Readonly<Record<string, string>> = {
	'#737373': '#464646',
	'#199f43': '#164a26',
	'#1ca1c7': '#115064',
	'#d5a910': '#594500',
	'#d5901c': '#643d04',
	'#d32a61': '#8a1944',
	'#d47628': '#773807',
	'#636363': '#404040',
	'#693acf': '#5330a3',
	'#a631be': '#722181',
	'#08c0ef': '#00485e',
	'#1a85d4': '#084678',
	'#d5512f': '#812b17',
	'#18a46c': '#104a32',
	'#17a5af': '#104750',
	'#16a994': '#0d493f',
}

registerCustomTheme(DEFAULT_LIGHT_CODE_THEME, async () => {
	const theme = await resolveTheme('pierre-light')
	return {
		...theme,
		name: DEFAULT_LIGHT_CODE_THEME,
		settings: theme.settings.map((rule) => {
			const { foreground } = rule.settings
			const replacement = foreground && lightSyntaxColours[foreground]
			return replacement
				? { ...rule, settings: { ...rule.settings, foreground: replacement } }
				: rule
		}),
	}
})

/**
 * What the code views (a diff, a file, an approval card) and the terminal need from the code
 * settings that CSS cannot carry: the highlighter's theme for each appearance, and a change signal.
 * The font and size reach CSS through tokens on the root (appearance-prefs.ts); a terminal reads
 * those tokens when it is created and again on every change announced here.
 */
export interface CodePrefs {
	/** The highlighter's theme ids. */
	light: string
	dark: string
}

type Source = Pick<DesktopSettings, 'lightCodeTheme' | 'darkCodeTheme'>

export function codePrefsOf(source: Partial<Source>): CodePrefs {
	const { light, dark } = codeThemeIds(source.lightCodeTheme, source.darkCodeTheme)
	return { light, dark }
}

function fromMirror(): CodePrefs {
	try {
		return codePrefsOf(JSON.parse(viewState.getItem(APPEARANCE_PREFS_KEY) ?? '{}'))
	} catch {
		return codePrefsOf({})
	}
}

let current: CodePrefs | undefined
const listeners = new Set<() => void>()

export function getCodePrefs(): CodePrefs {
	current ??= fromMirror()
	return current
}

/** Called after the root's tokens are set, so a listener that reads them sees the new values. */
export function setCodePrefs(source: Source): void {
	const next = codePrefsOf(source)
	const before = getCodePrefs()
	const changed = before.light !== next.light || before.dark !== next.dark
	if (changed) current = next
	// The font and size may have changed with the themes unchanged: always tell the listeners.
	for (const listener of [...listeners]) listener()
}

export function subscribeCodePrefs(listener: () => void): () => void {
	listeners.add(listener)
	return () => void listeners.delete(listener)
}

/** The highlighter themes for the current choices; the component redraws when they change. */
export function useCodePrefs(): CodePrefs {
	return useSyncExternalStore(subscribeCodePrefs, getCodePrefs, getCodePrefs)
}
