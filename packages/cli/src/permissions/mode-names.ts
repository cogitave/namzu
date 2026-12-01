// The words a person types for a mode: `--permission-mode`, `/permissions
// <mode>` and the `permissions.defaultMode` setting. They are the CLI's
// vocabulary, not the kernel's: `auto` here is the kernel's `classify` and
// `bypass` its `bypass`, while the kernel's own `auto` (approve whatever no
// escalation stopped) is what unattended runs use and has no name here.
//
// The root command lists them as `--permission-mode` choices. `mode.ts` maps
// them to the SDK's review modes, which loads the whole runtime; this file has
// no runtime import, and `permissions/__tests__/mode-names.test.ts` fails when
// the two disagree.

export const PERMISSION_MODE_NAMES = [
	'prompt',
	'accept-edits',
	'plan',
	'bypass',
	'auto',
	'strict',
] as const

export type PermissionModeName = (typeof PERMISSION_MODE_NAMES)[number]

/**
 * The camel-case spellings of the same modes, accepted wherever a person
 * types a mode (the flag, `/permissions`, `permissions.defaultMode`) so a
 * settings file written for another tool's vocabulary still reads. `dontAsk`
 * is `strict`: both refuse a call that would have prompted. `plan` and `auto`
 * are the same word in both vocabularies.
 */
export const PERMISSION_MODE_ALIASES: Readonly<Record<string, PermissionModeName>> = {
	default: 'prompt',
	acceptEdits: 'accept-edits',
	bypassPermissions: 'bypass',
	dontAsk: 'strict',
}

/** Every word a mode may be typed as: the names, then their aliases. */
export const PERMISSION_MODE_WORDS: readonly string[] = [
	...PERMISSION_MODE_NAMES,
	...Object.keys(PERMISSION_MODE_ALIASES),
]

/** The canonical name for a typed word, or undefined when it is neither a name nor an alias. */
export function canonicalPermissionModeName(word: unknown): PermissionModeName | undefined {
	if (typeof word !== 'string') return undefined
	if ((PERMISSION_MODE_NAMES as readonly string[]).includes(word)) return word as PermissionModeName
	return Object.hasOwn(PERMISSION_MODE_ALIASES, word) ? PERMISSION_MODE_ALIASES[word] : undefined
}
