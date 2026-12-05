import {
	type ConfigSettingChange,
	type ConfigSettingDescriptor,
	type ConfigSettingResult,
	type ConfigSettingsView,
	readConfigSettingChange,
} from '../shared/config-settings-protocol.js'
import {
	droppedFromDefault,
	loosenAsks,
	loosenConfirmation,
	permissionRuleRows,
	permissionRulesTable,
	sameSet,
	widenedConfirmation,
	widensList,
} from '../shared/config-settings-values.js'
import { ExpectedHostAnswer } from '../shared/expected-host-answer.js'
import { FolderAccessTokens } from './folder-access.js'

export interface ConfigSettingsDeps {
	read(projectId?: string): Promise<ConfigSettingsView>
	write(path: string, value: unknown): Promise<ConfigSettingsView>
	/** Asks the engine whether it would accept the change, without applying it. */
	validate(path: string, value: unknown): Promise<void>
	tokens?: FolderAccessTokens
}

/** The exact change a token is bound to. */
function changeKey(path: string, value: unknown): string {
	return JSON.stringify([path, value ?? null])
}

/**
 * Whether a change needs the person's yes. Clearing a setting puts the default back, so it asks
 * unless the descriptor names the risky values and the default is not one of them (clearing the
 * default permission mode returns to the safe one and asks nothing). Otherwise the descriptor says
 * which new value asks, so turning a sandbox on or a guard back on is not put behind a warning
 * about the opposite.
 */
function needsConfirmation(
	entry: ConfigSettingDescriptor,
	value: unknown,
	current: unknown,
): boolean {
	if (!entry.confirm) return false
	if (entry.confirmWhen === 'loosens') return loosenAsks(entry.control, current, value)
	if (value === undefined) return clearReachesRiskyDefault(entry)
	if (entry.confirmWhen === 'widens') return widensList(current, value)
	if (entry.confirmWhen === 'drops-default')
		return typeof entry.default === 'object' && droppedFromDefault(entry.default, value)
	if (entry.control.kind === 'toggle-list' && entry.confirmWhen !== undefined)
		return sameSet(value, entry.confirmWhen === 'off' ? entry.control.off : entry.control.on)
	if (entry.confirmValues !== undefined) return entry.confirmValues.includes(value as string)
	if (entry.confirmValue !== undefined) return value === entry.confirmValue
	if (!entry.confirmWhen) return true
	if (entry.confirmWhen === 'zero') return value === 0
	if (typeof value !== 'boolean') return true
	return value === (entry.confirmWhen === 'on')
}

/**
 * A clear asks unless the risky values are named and the plain default is none of them. A switch
 * that asks for one direction (`confirmWhen` on or off) is answered by its typed default: going back
 * to the side that does not ask is not put behind a warning.
 */
function clearReachesRiskyDefault(entry: ConfigSettingDescriptor): boolean {
	if (
		entry.confirmWhen === 'drops-default' ||
		entry.confirmWhen === 'widens' ||
		entry.confirmWhen === 'loosens'
	)
		return false
	if (entry.control.kind === 'toggle-list' && entry.confirmWhen !== undefined)
		return sameSet(
			entry.default,
			entry.confirmWhen === 'off' ? entry.control.off : entry.control.on,
		)
	if (
		(entry.confirmWhen === 'on' || entry.confirmWhen === 'off') &&
		typeof entry.default === 'boolean' &&
		!entry.defaultWhen?.length
	)
		return entry.default === (entry.confirmWhen === 'on')
	const risky =
		entry.confirmValues ?? (entry.confirmValue !== undefined ? [entry.confirmValue] : undefined)
	if (risky === undefined || entry.defaultWhen?.length) return true
	if (typeof entry.default !== 'string') return true
	return risky.includes(entry.default)
}

/** The sentence asked first: the descriptor's own, with what a widening or loosening adds to it. */
function confirmationSentence(
	entry: ConfigSettingDescriptor,
	current: unknown,
	value: unknown,
): string {
	const sentence = entry.confirm as string
	if (entry.confirmWhen === 'widens') return widenedConfirmation(sentence, current, value)
	if (entry.confirmWhen === 'loosens')
		return loosenConfirmation(sentence, entry.control, current, value)
	return sentence
}

function sameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b)
}

function appendPermissionRule(
	current: unknown,
	rule: NonNullable<ConfigSettingChange['addPermissionRule']>,
): unknown {
	// The user table normally lets a more specific allow outrank a broader deny in
	// that same table. A shortcut from an approval must preserve every existing deny.
	const rows = permissionRuleRows(current)
	const toolKey = (tool: string) => tool.replaceAll('_', '').toLowerCase()
	const tool = toolKey(rule.tool)
	const affected = tool === 'write' ? ['write', 'edit', 'read'] : [tool]
	if (rows.some((row) => row.effect === 'deny' && affected.includes(toolKey(row.tool))))
		throw new ExpectedHostAnswer(
			'Your user settings already deny actions for this tool. Review its rules in Settings.',
		)
	const built = permissionRulesTable([...rows, { ...rule, effect: 'allow' }])
	if ('error' in built) throw new ExpectedHostAnswer(built.error)
	return built.value
}

/**
 * Applies a change to a setting the engine owns. A setting the engine marks as one that widens
 * what runs, sends data out or removes a check is not applied on the renderer's word alone: main
 * answers `confirm` with a one-time token bound to that window and that exact change, and applies
 * it only when the same change returns with the token. The engine's own validation runs on every
 * write; this class never writes a file.
 */
export class ConfigSettings {
	private readonly tokens: FolderAccessTokens
	private permissionWrites: Promise<unknown> = Promise.resolve()
	constructor(private readonly deps: ConfigSettingsDeps) {
		this.tokens = deps.tokens ?? new FolderAccessTokens()
	}

	read(projectId?: string): Promise<ConfigSettingsView> {
		return this.deps.read(projectId)
	}

	async change(windowId: string, raw: unknown, token?: unknown): Promise<ConfigSettingResult> {
		const change = readConfigSettingChange(raw)
		if (token !== undefined && typeof token !== 'string') throw new Error('Invalid confirmation.')
		if (change.path !== 'permissions') return this.applyChange(windowId, change, token)
		const result = this.permissionWrites.then(() => this.applyChange(windowId, change, token))
		this.permissionWrites = result.catch(() => undefined)
		return result
	}

	private async applyChange(
		windowId: string,
		change: ConfigSettingChange,
		token: string | undefined,
	): Promise<ConfigSettingResult> {
		const view = await this.deps.read()
		const entry = view.descriptors.find((d) => d.path === change.path)
		if (!entry) throw new Error('That is not a setting Namzu can change here.')
		// Saving what the setting already holds changes nothing, so it never asks.
		const state = view.settings.find((s) => s.path === change.path)
		const current = state?.set ? state.value : entry.default
		const append = change.addPermissionRule
		if (append && (entry.control.kind !== 'permission-rules' || !view.file))
			throw new Error('The user permission rule editor is unavailable.')
		const value = append ? appendPermissionRule(current, append) : change.value
		const unchanged = value !== undefined && current !== undefined && sameValue(current, value)
		if (append || (!unchanged && needsConfirmation(entry, value, current))) {
			const key = changeKey(change.path, append ? [view.file, current, value] : value)
			if (token === undefined) {
				// A value the engine would refuse never costs a dialog.
				await this.deps.validate(change.path, value)
				return {
					status: 'confirm',
					view,
					token: this.tokens.issue(windowId, key),
					message: append
						? `Allow ${append.tool} when its input matches “${append.pattern}”?`
						: confirmationSentence(entry, current, value),
				}
			}
			if (!this.tokens.redeem(token, windowId, key))
				throw new ExpectedHostAnswer('The confirmation expired.')
		}
		return { status: 'saved', view: await this.deps.write(change.path, value) }
	}
}
