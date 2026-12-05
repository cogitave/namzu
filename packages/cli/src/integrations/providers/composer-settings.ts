import { type ProviderChainMember, type ReasoningEffort, withProviderFallback } from '@namzu/sdk'
import { type PermissionMode, isPermissionMode } from '../../permissions/mode.js'
import { modelReasoningView } from './model-reasoning.js'
import { runPickerProviderOperation } from './picker-operation.js'

import type { FastTier } from '../../tui/fast-mode.js'

export interface ComposerModelSettings {
	readonly speedTiers?: readonly { tier: FastTier; cost: string }[]
	readonly effortLevels?: readonly ReasoningEffort[]
	readonly effortDefault?: ReasoningEffort
	readonly notice?: string
	/** Dynamic workflows are off in Settings, so hypermode cannot be turned on. */
	readonly workflowsOff?: true
	/** The saved `hypermode` setting starts conversations in the mode (and workflows are on). */
	readonly hypermodeDefault?: true
	/**
	 * Set only on a `catalogue: 'skip'` answer: at least one member would have
	 * been asked for its model listing, so the levels above are what the provider
	 * itself knows and a full answer needs the listing.
	 */
	readonly catalogueSkipped?: boolean
}

export interface ResolveProviderReasoningOptions {
	/**
	 * `'wait'` (the default) asks a provider that cannot name a model's effort
	 * levels for its model listing and waits for the answer. `'skip'` answers
	 * from what each provider already knows, without a network round trip, and
	 * sets `catalogueSkipped` when the listing would have changed the answer.
	 */
	readonly catalogue?: 'wait' | 'skip'
}

/** Resolve the same usable provider chain's menu without creating an agent or running a turn. */
export async function resolveProviderReasoning(
	members: readonly ProviderChainMember[],
	signal?: AbortSignal,
	options: ResolveProviderReasoningOptions = {},
): Promise<ComposerModelSettings> {
	let catalogueSkipped = false
	try {
		signal?.throwIfAborted()
		const primaryModel = members[0]?.model
		const capabilityView = withProviderFallback(
			await Promise.all(
				members.map(async (member) => {
					const memberModel = member.model ?? primaryModel ?? ''
					const known = member.provider.reasoningEffortLevelsFor
						? member.provider.reasoningEffortLevelsFor(memberModel)
						: member.provider.effortLevelsFor?.(memberModel)
					if (known === undefined && member.provider.listModels && options.catalogue === 'skip')
						catalogueSkipped = true
					const catalogue =
						known === undefined && member.provider.listModels && options.catalogue !== 'skip'
							? await runPickerProviderOperation(
									signal,
									(operationSignal) =>
										member.provider.listModels?.(operationSignal) ?? Promise.resolve([]),
								).catch((error) => {
									if (signal?.aborted) throw error
									return []
								})
							: []
					return {
						...member,
						provider: modelReasoningView(member.provider, memberModel, catalogue),
					}
				}),
			),
		)
		signal?.throwIfAborted()
		const offered = capabilityView.reasoningEffortLevelsFor
			? capabilityView.reasoningEffortLevelsFor(primaryModel ?? '')
			: capabilityView.effortLevelsFor?.(primaryModel ?? '')
		const effortLevels = offered === undefined ? undefined : Object.freeze([...offered])
		const skipped = catalogueSkipped ? { catalogueSkipped: true as const } : {}
		try {
			const effortDefault = capabilityView.reasoningEffortDefaultFor?.(primaryModel ?? '')
			if (
				effortDefault !== undefined &&
				effortLevels !== undefined &&
				!effortLevels.includes(effortDefault)
			) {
				return {
					effortLevels,
					...skipped,
					notice: `The provider published default effort "${effortDefault}" outside its exact menu. Directional effort shortcuts require an explicit selection.`,
				}
			}
			return { effortLevels, effortDefault, ...skipped }
		} catch (error) {
			return {
				effortLevels,
				...skipped,
				notice: `The default reasoning effort could not be established for this session: ${describeError(error)}`,
			}
		}
	} catch (error) {
		if (signal?.aborted) throw signal.reason
		return {
			...(catalogueSkipped ? { catalogueSkipped: true as const } : {}),
			notice: `Reasoning effort levels could not be established for this session: ${describeError(error)}`,
		}
	}
}

export interface ComposerSendSettings {
	readonly speed?: FastTier
	readonly effort?: ReasoningEffort
	readonly permissionMode: PermissionMode
	/**
	 * Hypermode for this conversation, as the composer's effort option left it: `true` and `false`
	 * are the person's choice, absent follows the saved `hypermode` setting.
	 */
	readonly hypermode?: boolean
}

/** Validate after opening the exact session; a saved menu cannot authorize a different route. */
export function validateComposerSendSettings(
	value: unknown,
	session: { readonly reasoningEffortLevels?: readonly ReasoningEffort[] },
	defaultPermissionMode: PermissionMode = 'prompt',
): ComposerSendSettings {
	if (
		value !== undefined &&
		(typeof value !== 'object' || value === null || Array.isArray(value))
	) {
		throw new Error('Invalid message settings.')
	}
	const settings = value as
		| {
				readonly effort?: unknown
				readonly speed?: unknown
				readonly permissionMode?: unknown
				readonly hypermode?: unknown
		  }
		| undefined
	const permissionMode = settings?.permissionMode ?? defaultPermissionMode
	if (!isPermissionMode(permissionMode)) throw new Error('Invalid permission mode.')
	if (settings?.hypermode !== undefined && typeof settings.hypermode !== 'boolean')
		throw new Error('Invalid message settings.')
	const hypermode = settings?.hypermode === undefined ? {} : { hypermode: settings.hypermode }
	const speed = settings?.speed
	if (speed !== undefined && speed !== 'fast' && speed !== 'ultrafast')
		throw new Error('Invalid speed choice.')
	const base: ComposerSendSettings = {
		permissionMode,
		...hypermode,
		...(speed !== undefined ? { speed } : {}),
	}
	const effort = settings?.effort
	if (effort === undefined) return base
	if (
		typeof effort !== 'string' ||
		!session.reasoningEffortLevels?.includes(effort as ReasoningEffort)
	) {
		throw new Error(
			'This reasoning effort is not available for the selected model. Choose it again.',
		)
	}
	return { ...base, effort: effort as ReasoningEffort }
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}
