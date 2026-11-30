// What the interactive start may not load before the prompt takes input, read from the list of module
// addresses the loader saw (`NAMZU_BENCH_LOADLOG` in bench-startup.mjs). These are facts about the
// built output, so they are asserted on the list and never on a clock.
//
// - `@namzu/telemetry`, `@namzu/sandbox` and `@namzu/analysis` are loaded when something uses them:
//   a configured exporter, an enabled sandbox, a code-analysis call. A start with none of those
//   configured reads none of their files.
// - There is one copy of the SDK. The CLI carries its own, merged into its bundle; a second copy
//   read from the installed `@namzu/sdk` package (about a thousand files, about 350 ms) means an
//   optional package was linked to its own, which `src/sdk-peer-hook.ts` exists to prevent.

const SEP = '[\\\\/]'
const PACKAGE_DIST = (names) =>
	new RegExp(`(?:packages|@namzu)${SEP}(?:${names.join('|')})${SEP}dist${SEP}`)

export const RULES = [
	{
		name: 'optional packages stay unloaded',
		test: PACKAGE_DIST(['telemetry', 'sandbox', 'analysis']),
		say: 'a capability package that nothing asked for was loaded before the prompt took input',
	},
	{
		name: 'one copy of the SDK',
		test: PACKAGE_DIST(['sdk']),
		say: 'a second copy of the SDK was loaded from the installed package',
	},
]

/** The rule violations in a list of module addresses: `[{ rule, say, url }]`, at most one per rule. */
export function loadViolations(urls) {
	const out = []
	for (const rule of RULES) {
		const url = urls.find((u) => rule.test.test(u))
		if (url !== undefined) out.push({ rule: rule.name, say: rule.say, url })
	}
	return out
}
