/**
 * What it takes to prove an engine folder can load its native parts: the packages to try, the one
 * cheap operation each is put through, the script that runs them, and how its answer is read.
 *
 * This is the single copy. The installer's packed check (scripts/packed-smoke.mjs, which is also
 * shipped to the build machine next to this file) and the app's check of a newly installed engine
 * (self-check.ts) both use it, so what "loads" means cannot drift between them. It imports nothing.
 */

/**
 * What to do with each native package once it is imported: one real, cheap operation with no side
 * effect. A package that is not listed is only imported. `m` is the imported module namespace.
 */
export const NATIVE_OPERATIONS: Readonly<Record<string, string>> = {
	sharp: `const sharp = m.default ?? m
const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#000000' } }).png().toBuffer()
const meta = await sharp(png).metadata()
if (meta.width !== 1 || meta.height !== 1) throw new Error('a 1x1 image read back as ' + meta.width + 'x' + meta.height)`,
	'oxc-parser': `const result = m.parseSync('probe.js', 'let a = 1')
if (!result || (result.errors && result.errors.length > 0)) throw new Error('parsing "let a = 1" reported errors')`,
	// Terminals: load the binding and read its type; a terminal is never spawned.
	'@lydell/node-pty': `const pty = m.default ?? m
if (typeof pty.spawn !== 'function') throw new Error('the binding exports no spawn function')`,
	'node-pty': `const pty = m.default ?? m
if (typeof pty.spawn !== 'function') throw new Error('the binding exports no spawn function')`,
}

/** The packages an engine folder may carry that the app checks by name. */
export const NATIVE_PACKAGE_NAMES: readonly string[] = Object.keys(NATIVE_OPERATIONS)

export const NATIVE_MARK = 'NAMZU_SMOKE '

/**
 * The script run from the engine folder: imports each package, runs its operation, reports.
 * A package named in `importOnly` is imported but not put through its operation.
 */
export function probeScript(names: readonly string[], importOnly: readonly string[] = []): string {
	const steps = names
		.map(
			(name) =>
				`await step(${JSON.stringify(name)}, async () => {\n const m = await import(${JSON.stringify(name)})\n${importOnly.includes(name) ? '' : (NATIVE_OPERATIONS[name] ?? '')}\n})`,
		)
		.join('\n')
	return `const failures = []
const step = async (name, run) => {
	try { await run() } catch (error) { failures.push({ name, message: String((error && error.message) || error).split('\\n')[0] }) }
}
${steps}
console.log(${JSON.stringify(NATIVE_MARK)} + JSON.stringify(failures))
`
}

/** The failures a probe reported, or undefined when its output has no report line. */
export function readProbeReport(stdout: string): { name: string; message: string }[] | undefined {
	const line = stdout
		.split('\n')
		.reverse()
		.find((l) => l.startsWith(NATIVE_MARK))
	if (!line) return undefined
	try {
		return JSON.parse(line.slice(NATIVE_MARK.length))
	} catch {
		return undefined
	}
}
