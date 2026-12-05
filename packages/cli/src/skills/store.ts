/**
 * Skill loader — agentskills.io-style `SKILL.md` files.
 *
 * A skill is a directory containing a `SKILL.md` with YAML frontmatter
 * (`name`, `description`) and a markdown body. Skills are discovered from six
 * tiers, lowest precedence first; a later tier shadows an earlier one's skill
 * of the same name:
 *
 *   1. system:          `<package>/skills/<name>/SKILL.md` (shipped with the CLI)
 *   2. `~/.agents/skills/<name>/SKILL.md` (shared with other agents)
 *   3. `~/.namzu/skills/<name>/SKILL.md`
 *   4. legacy project:  `<cwd>/skills/<name>/SKILL.md`
 *   5. `.agents/skills/<name>/SKILL.md` in every directory from the checkout's
 *      root down to `<cwd>` (deeper wins)
 *   6. project:         `<cwd>/.namzu/skills/<name>/SKILL.md`
 *
 * The operator lists them (`/skills list`, `namzu skills`) and activates one
 * (`/skills <name>`) by injecting its body into the system prompt; the model
 * sees them through the session catalog (`catalog.ts`) and loads one with
 * the kernel's `skill` tool.
 */

import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hasGitCheckoutMarker } from '@namzu/sdk'
import {
	SKILL_FRONTMATTER_HOOK_EVENT_KEYS,
	SKILL_FRONTMATTER_KEYS,
	SKILL_FRONTMATTER_RAW_KEYS,
	SKILL_FRONTMATTER_TOLERATED_KEYS,
	parseFrontmatter,
	skillHooksSource,
} from '@namzu/sdk'
import { customisationLocked } from '../config/customisation-lock.js'
import type { SkillOverride, SkillsConfig } from '../config/schema.js'
import { namzuHomePath } from '../integrations/state/home.js'

/** Who a skill belongs to: shipped with the CLI, the operator's, or the project's. */
export type SkillSource = 'system' | 'user' | 'project'

/** The directory family a skill was found in, lowest precedence first. */
export type SkillTier =
	| 'system'
	| 'agents-user'
	| 'user'
	| 'legacy-project'
	| 'agents-project'
	| 'project'

/** Precedence order, lowest first. A later tier shadows an earlier one. */
export const SKILL_TIERS: readonly SkillTier[] = [
	'system',
	'agents-user',
	'user',
	'legacy-project',
	'agents-project',
	'project',
]

const TIER_SOURCE: Readonly<Record<SkillTier, SkillSource>> = {
	system: 'system',
	'agents-user': 'user',
	user: 'user',
	'legacy-project': 'project',
	'agents-project': 'project',
	project: 'project',
}

export interface SkillInfo {
	readonly name: string
	readonly description: string
	readonly path: string
	readonly source: SkillSource
	/** The directory family it came from; see {@link SKILL_TIERS}. */
	readonly tier: SkillTier
	/**
	 * Why this skill cannot be used, when it cannot.
	 *
	 * A `SKILL.md` whose frontmatter does not parse is REFUSED rather than
	 * loaded with the metadata missing, but refusing it must not take the rest
	 * of the roster with it: one unreadable file in `~/.namzu/skills` would
	 * otherwise leave the operator with no skills and no reason. So it stays in
	 * the list, named, carrying the reason it is unusable. A skill named in
	 * `skills.disabled` is listed the same way.
	 */
	readonly problem?: string
	/** Turned off: named in the config's `skills.disabled`, or given `off` in `skills.overrides`. */
	readonly disabled?: boolean
	/**
	 * The state `skills.overrides` gives it, when that is `name-only` or
	 * `user-only`. `user-only` also sets {@link invocation} to `operator`, so
	 * every reader that already keeps an operator-only skill from the model
	 * keeps this one from it; `name-only` is for the model's listing alone.
	 */
	readonly state?: 'name-only' | 'user-only'
	/**
	 * `operator` when the author wrote `invocation: operator` or
	 * `disable-model-invocation: true`: the model is never offered it.
	 */
	readonly invocation?: 'model' | 'operator' | 'both'
	/** Tools the session must have for the model to be offered it (`metadata.namzu-requires-tools`). */
	readonly requiresTools?: readonly string[]
	/** What the composer shows after `/<name> ` (`argument-hint`). */
	readonly argumentHint?: string
	/** `user-invocable: false`: the skill is for the model only and gets no `/<name>`. */
	readonly userInvocable?: false
	/** Lower-precedence `SKILL.md` files of the same name this one hides. */
	readonly shadows?: readonly string[]
	/** The `hooks` block as the file wrote it: the skill attaches them while it is in use. */
	readonly hooksSource?: string
}

export interface SkillDiscoveryOptions {
	/** The operator's home directory; `~/.agents` and `~/.namzu` resolve under it. */
	readonly home?: string
	readonly cwd?: string
	readonly config?: SkillsConfig
	/** The system tier's directory. Defaults to the one shipped in this package. */
	readonly systemDir?: string
}

/**
 * The built-in skills shipped in this package's `skills/` directory.
 *
 * Resolved from this module's own location, so it is the same directory from
 * `src/skills/store.ts` under the test runner and from `dist/skills/store.js`
 * in an installed package — both sit two levels below the package root.
 */
export function systemSkillsDir(): string {
	return fileURLToPath(new URL('../../skills/', import.meta.url))
}

export function agentsUserSkillsDir(home?: string): string {
	return join(home ?? homedir(), '.agents', 'skills')
}

export function userSkillsDir(home?: string): string {
	return join(namzuHomePath(home), 'skills')
}

export function projectSkillsDir(cwd: string = process.cwd()): string {
	return join(cwd, '.namzu', 'skills')
}

function legacyProjectSkillsDir(cwd: string = process.cwd()): string {
	return join(cwd, 'skills')
}

/**
 * Every `.agents/skills` from the checkout's root down to `cwd`, shallowest
 * first. Outside a checkout, only `cwd`'s own.
 *
 * The root is the nearest ancestor with valid Git metadata. Directories above it are not read: a skill in
 * `~/code/.agents/skills` belongs to no project in particular.
 */
export function agentsProjectSkillsDirs(cwd: string = process.cwd()): string[] {
	const start = resolve(cwd)
	let root: string | undefined
	for (let dir = start; ; dir = dirname(dir)) {
		if (hasGitCheckoutMarker(dir)) {
			root = dir
			break
		}
		if (dirname(dir) === dir) break
	}
	if (root === undefined) return [join(start, '.agents', 'skills')]
	const dirs = [root]
	const rest = relative(root, start)
	if (rest) {
		let current = root
		for (const part of rest.split(sep)) {
			current = join(current, part)
			dirs.push(current)
		}
	}
	return dirs.map((dir) => join(dir, '.agents', 'skills'))
}

/** The directories read, in precedence order (lowest first). */
export function skillRoots(
	opts: SkillDiscoveryOptions = {},
): { readonly tier: SkillTier; readonly dir: string }[] {
	const roots: { tier: SkillTier; dir: string }[] = []
	if (opts.config?.builtin !== false) {
		roots.push({ tier: 'system', dir: opts.systemDir ?? systemSkillsDir() })
	}
	// The managed customisation lock leaves the built-in tier only; plugins' skills do not come through here.
	if (customisationLocked('skills')) return roots
	roots.push({ tier: 'agents-user', dir: agentsUserSkillsDir(opts.home) })
	roots.push({ tier: 'user', dir: userSkillsDir(opts.home) })
	roots.push({ tier: 'legacy-project', dir: legacyProjectSkillsDir(opts.cwd) })
	for (const dir of agentsProjectSkillsDirs(opts.cwd)) roots.push({ tier: 'agents-project', dir })
	roots.push({ tier: 'project', dir: projectSkillsDir(opts.cwd) })
	return roots
}

interface ParsedSkill {
	readonly name?: string
	readonly description?: string
	readonly invocation?: 'model' | 'operator' | 'both'
	readonly requiresTools?: readonly string[]
	readonly argumentHint?: string
	readonly userInvocable?: false
	readonly hooksSource?: string
	/** `allowed-tools`, as written (a list is its items joined by spaces). */
	readonly allowedTools?: string
	readonly body: string
}

/**
 * The kernel loader's keys plus the two this host reads for the person's side
 * of a skill: the hint shown after `/<name> ` and whether `/<name>` exists.
 */
const READS_SKILL_KEY = (key: string): boolean =>
	SKILL_FRONTMATTER_KEYS.includes(key) || key === 'argument-hint' || key === 'user-invocable'

/**
 * Split `SKILL.md` into frontmatter (name/description) + body.
 *
 * Reads through the kernel's `parseFrontmatter`, which is the point: this file
 * used to carry its own regex, `/^---\n…\n---\n?/`, and that regex is LF-only.
 * A `SKILL.md` saved on Windows has CRLF line endings, so the match failed, the
 * whole file was treated as body, and the skill was listed under its directory
 * name with `(no description)`. It did not fail — it described the skill
 * wrongly, which is the shape that survives review.
 *
 * ## Absent frontmatter is fine; broken frontmatter is not
 *
 * These were the same case here and are not the same thing. A file with no
 * frontmatter is a documented, supported shape: the body
 * is the skill. A file that opens a fence and then fails to parse is an author
 * who tried to write metadata and got it wrong, and answering that with "no
 * metadata, carry on" put the broken YAML into the body — and from there
 * verbatim into the system prompt.
 *
 * So the fence decides. No fence, no parser: body only, exactly as documented.
 * A fence present hands the file to the kernel reader, which throws rather than
 * returning a partial result. The absence test mirrors the reader's own
 * (`raw.trimStart().startsWith('---')`) so the two cannot disagree about what
 * counts as having frontmatter — two readers disagreeing on that is the defect
 * this consolidation exists to remove.
 *
 * @param source A label for the error message, e.g. the file's path.
 * @throws When a fence is present and the frontmatter cannot be read.
 */
export function parseSkillMarkdown(raw: string, source = 'SKILL.md'): ParsedSkill {
	if (!raw.trimStart().startsWith('---')) return { body: raw.trim() }

	// The kernel loader's vocabulary: a key it does not read is skipped whole,
	// so a skill written for another agent (`argument-hint: [file]`) is not
	// refused here over a field nothing reads. `allowed-tools` may be a YAML
	// list, as the Agent Skills format writes it; the kernel's loader accepts
	// the same.
	const { values, rawBlocks, body } = parseFrontmatter(raw, source, {
		lists: ['allowed-tools', 'argument-hint'],
		readsKey: READS_SKILL_KEY,
		tolerates: (key) => SKILL_FRONTMATTER_TOLERATED_KEYS.includes(key),
		raw: [...SKILL_FRONTMATTER_RAW_KEYS, ...SKILL_FRONTMATTER_HOOK_EVENT_KEYS],
	})
	const hooksSource = skillHooksSource(rawBlocks)

	// A non-scalar `name` or `description` is dropped rather than rendered:
	// there is no sensible string for a block of indented pairs, and the
	// fallbacks below (directory name, "(no description)") are the honest
	// answer for a key that did not carry one.
	const name = values.name?.kind === 'scalar' ? values.name.value : undefined
	const description = values.description?.kind === 'scalar' ? values.description.value : undefined
	const declared = values.invocation?.kind === 'scalar' ? values.invocation.value : undefined
	const disableModel =
		values['disable-model-invocation']?.kind === 'scalar'
			? values['disable-model-invocation'].value
			: undefined
	const invocation =
		disableModel === 'true'
			? 'operator'
			: declared === 'model' || declared === 'operator' || declared === 'both'
				? declared
				: undefined
	const hint =
		values['argument-hint']?.kind === 'scalar' ? values['argument-hint'].value : undefined
	const invocable =
		values['user-invocable']?.kind === 'scalar' ? values['user-invocable'].value : undefined
	const metadata = values.metadata?.kind === 'mapping' ? values.metadata.entries : undefined
	const requiresTools = parseRequiredTools(
		metadata && Object.hasOwn(metadata, 'namzu-requires-tools')
			? metadata['namzu-requires-tools']
			: undefined,
	)

	return {
		name,
		description,
		...(invocation ? { invocation } : {}),
		...(requiresTools ? { requiresTools } : {}),
		...(hint?.trim() ? { argumentHint: hint.trim() } : {}),
		...(invocable === 'false' ? { userInvocable: false as const } : {}),
		...(hooksSource !== undefined ? { hooksSource } : {}),
		...(values['allowed-tools']?.kind === 'scalar' && values['allowed-tools'].value.trim()
			? { allowedTools: values['allowed-tools'].value.trim() }
			: {}),
		body,
	}
}

/**
 * `metadata.namzu-requires-tools`: tool names separated by commas or spaces.
 * Undefined when absent or empty.
 */
export function parseRequiredTools(declared: string | undefined): readonly string[] | undefined {
	if (declared === undefined) return undefined
	const names = declared
		.split(/[\s,]+/)
		.map((name) => name.trim())
		.filter((name) => name.length > 0)
	return names.length > 0 ? names : undefined
}

function readSkillsFrom(dir: string, tier: SkillTier): SkillInfo[] {
	const source = TIER_SOURCE[tier]
	let entries: string[]
	try {
		entries = readdirSync(dir, { withFileTypes: true })
			// Hidden and `_`-prefixed entries are not skills, as in the kernel's
			// own discovery: `.gitkeep`-style placeholders and drafts stay out.
			.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_'))
			.map((e) => e.name)
			.sort()
	} catch {
		return []
	}
	const skills: SkillInfo[] = []
	for (const dirName of entries) {
		const path = join(dir, dirName, 'SKILL.md')
		let parsed: ParsedSkill
		try {
			parsed = parseSkillMarkdown(readFileSync(path, 'utf8'), path)
		} catch (err) {
			// A directory without a skill file is a placeholder.
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
			// Refused, but still listed. One unreadable file must not empty the
			// roster and leave the operator without a reason — the whole point of
			// refusing instead of degrading is that somebody gets told.
			skills.push({
				name: dirName,
				description: '(could not be read)',
				path,
				source,
				tier,
				problem: err instanceof Error ? err.message : String(err),
			})
			continue
		}
		skills.push({
			name: parsed.name ?? dirName,
			description: parsed.description ?? '(no description)',
			path,
			source,
			tier,
			...(parsed.invocation ? { invocation: parsed.invocation } : {}),
			...(parsed.requiresTools ? { requiresTools: parsed.requiresTools } : {}),
			...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
			...(parsed.userInvocable === false ? { userInvocable: false as const } : {}),
			...(parsed.hooksSource !== undefined ? { hooksSource: parsed.hooksSource } : {}),
		})
	}
	return skills
}

/** Every skill found, winners and the ones they shadow. */
export interface SkillRoster {
	/** One per name: the highest-precedence tier's, sorted by name. */
	readonly skills: readonly SkillInfo[]
	/** The lower-precedence files hidden by a winner, each naming the path that hides it. */
	readonly shadowed: readonly (SkillInfo & { readonly shadowedBy: string })[]
}

/** The problem text a skill that is turned off by `skills.disabled` carries. */
export const DISABLED_BY_LIST = 'disabled by skills.disabled in the config'
/** The problem text a skill that is turned off by `skills.overrides` carries. */
export const DISABLED_BY_OVERRIDE = 'turned off for this project in /skills (skills.overrides)'

/** Whether a problem is only the one a turned-off switch adds. */
export function isOffProblem(problem: string | undefined): boolean {
	return problem === DISABLED_BY_LIST || problem === DISABLED_BY_OVERRIDE
}

/**
 * What the config says about one skill: its `skills.overrides` entry wins over
 * the `skills.disabled` list, so an `on` lifts a name a weaker layer turned off.
 */
function skillStateFields(
	override: SkillOverride | undefined,
	listed: boolean,
	winner: SkillInfo,
): Partial<SkillInfo> {
	if (override === 'off' || (override === undefined && listed)) {
		return {
			disabled: true,
			problem: winner.problem ?? (override === 'off' ? DISABLED_BY_OVERRIDE : DISABLED_BY_LIST),
		}
	}
	if (override === 'user-only') return { state: 'user-only', invocation: 'operator' }
	if (override === 'name-only') return { state: 'name-only' }
	return {}
}

/**
 * Roots that resolve to one folder (project and user scope when the working
 * directory is the home) are read once, under the highest tier that names
 * them, so a skill never shadows itself.
 */
function distinctSkillRoots<T extends { readonly dir: string }>(roots: readonly T[]): T[] {
	const real = (dir: string): string => {
		try {
			return realpathSync(dir)
		} catch {
			return resolve(dir)
		}
	}
	const last = new Map<string, number>()
	roots.forEach((root, index) => last.set(real(root.dir), index))
	return roots.filter((root, index) => last.get(real(root.dir)) === index)
}

/**
 * Discover every tier and resolve shadowing. A name in `skills.disabled` is
 * kept in the list, marked, with the reason it cannot be used.
 */
export function discoverSkillRoster(opts: SkillDiscoveryOptions = {}): SkillRoster {
	const disabled = new Set(opts.config?.disabled ?? [])
	const overrides = opts.config?.overrides ?? {}
	const byName = new Map<string, SkillInfo[]>()
	for (const root of distinctSkillRoots(skillRoots(opts))) {
		for (const skill of readSkillsFrom(root.dir, root.tier)) {
			const list = byName.get(skill.name) ?? []
			list.push(skill)
			byName.set(skill.name, list)
		}
	}
	const skills: SkillInfo[] = []
	const shadowed: (SkillInfo & { shadowedBy: string })[] = []
	for (const [name, found] of byName) {
		const winner = found[found.length - 1] as SkillInfo
		const hidden = found.slice(0, -1).reverse()
		for (const lower of hidden) shadowed.push({ ...lower, shadowedBy: winner.path })
		skills.push({
			...winner,
			...(hidden.length > 0 ? { shadows: hidden.map((lower) => lower.path) } : {}),
			...skillStateFields(
				Object.hasOwn(overrides, name) ? overrides[name] : undefined,
				disabled.has(name),
				winner,
			),
		})
	}
	skills.sort((a, b) => a.name.localeCompare(b.name))
	return { skills, shadowed }
}

/**
 * Discover all skills, the highest-precedence tier winning on a name clash.
 * Returns an empty list when no skill dirs exist.
 */
export function discoverSkills(opts: SkillDiscoveryOptions = {}): SkillInfo[] {
	return [...discoverSkillRoster(opts).skills]
}

/**
 * How a tier reads in a listing: where the skill lives, as a lowercase word with
 * a qualifier after a comma. The folder is on the next line of a listing and in
 * the JSON output, never in this word.
 */
export function skillTierLabel(tier: SkillTier): string {
	switch (tier) {
		case 'system':
			return 'built-in'
		case 'agents-user':
			return 'user, shared'
		case 'user':
			return 'user'
		case 'legacy-project':
			return 'project, legacy'
		case 'agents-project':
			return 'project, shared'
		case 'project':
			return 'project'
	}
}

/** Read a skill's markdown body (frontmatter stripped). */
export function loadSkillBody(info: SkillInfo): string {
	return loadSkillFile(info).body
}

/** A skill's body and its `allowed-tools`, as written, from one read of its file. */
export function loadSkillFile(info: SkillInfo): { body: string; allowedTools?: string } {
	if (info.problem) throw new Error(info.problem)
	const parsed = parseSkillMarkdown(readFileSync(info.path, 'utf8'), info.path)
	return {
		body: parsed.body,
		...(parsed.allowedTools ? { allowedTools: parsed.allowedTools } : {}),
	}
}

/** Compose the active-skills system block, or null when none are active. */
export function composeSkillsPrompt(
	active: ReadonlyArray<{ name: string; body: string }>,
): string | null {
	if (active.length === 0) return null
	const blocks = active.map((s) => `### Skill: ${s.name}\n\n${s.body}`)
	return [
		'The following skills are active for this session. Apply their guidance',
		'when relevant to the task.',
		'',
		blocks.join('\n\n'),
	].join('\n')
}

/** What `/skills` says when no tier holds a skill. */
export const NO_SKILLS_FOUND = 'No skills yet. Create skills in .namzu/skills/ or ~/.namzu/skills/.'

/**
 * `/skills list`: every skill with where it came from, what it hides, and why
 * it cannot be used when it cannot. A refused skill is shown with its reason
 * rather than hidden — dropping it silently would leave someone wondering
 * where a file they can see on disk went.
 */
export function renderSkillRoster(
	skills: readonly SkillInfo[],
	activeNames: ReadonlySet<string>,
): string {
	const lines: string[] = []
	for (const s of skills) {
		const where = skillTierLabel(s.tier)
		if (s.problem) lines.push(`! ${s.name} [${where}] — ${s.problem}`)
		else
			lines.push(`${activeNames.has(s.name) ? '● ' : '○ '}${s.name} [${where}] — ${s.description}`)
		if (s.invocation === 'operator') lines.push('    operator only: not offered to the model')
		if (s.requiresTools)
			lines.push(`    offered to the model when these tools exist: ${s.requiresTools.join(', ')}`)
		for (const hidden of s.shadows ?? []) lines.push(`    shadows ${hidden}`)
	}
	return `Skills (● active):\n  ${lines.join('\n  ')}`
}
