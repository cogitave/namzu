import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import type { ReasoningEffort } from '@namzu/sdk'
import { ChevronRight } from 'lucide-react'
import {
	type CSSProperties,
	Fragment,
	type KeyboardEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import type { EngineUpdateId } from '../shared/engine-update-protocol.js'
import type {
	ComposerModelSettings,
	HarnessView,
	ModelCatalogueView,
	ProviderView,
} from '../shared/protocol.js'
import { ComposerControl, ComposerControlChevron } from './composer-control.js'
import { ComposerEffortPanel } from './composer-effort-panel.js'
import { useSignedOutEngines } from './engine-sign-in.js'
import { engineStartName, startingLabel, startsAProcess, useElapsed } from './engine-starting.js'
import { providerName } from './friendly-errors.js'
import {
	EnginePanel,
	type EngineSurfaceControl,
	HarnessMark,
	engineLabel,
} from './harness-picker.js'
import { CheckIcon, LoaderCircleIcon, SearchIcon, XIcon } from './icons.js'
import {
	ModelCatalogueDisplayCache,
	modelCatalogueDisplayCacheForApi,
} from './model-catalogue-display-cache.js'
import {
	AUTO_LABEL,
	AUTO_NOTE,
	type ModelChoice,
	SECTION_HEADINGS,
	chipUnavailableReason,
	effortLabel,
	followCatalogue,
	modelSections,
	recommendedRow,
	resolveEffort,
	settleKey,
	splitModels,
	startingRow,
	triggerLabel,
} from './model-choice.js'
import { modelFacts } from './model-facts.js'
import { isNewModel } from './model-freshness.js'
import { ModelMore } from './model-picker-more.js'
import { commitsOnKey } from './picker-commit.js'
import { foldedIncludes } from './text-fold.js'
import { Button } from './ui/button.js'
import { Input } from './ui/input.js'
import { Popover, PopoverPopup, PopoverTrigger } from './ui/popover.js'
import './model-picker.css'
import { MENU_OFFSET } from './menu-metrics.js'

export type { ModelChoice }
type Provider = ProviderView['available'][number]
type Catalogue = {
	loading: boolean
	value?: ModelCatalogueView
	error?: string
	scopeKey?: string
}
/** The list comes first; "More" holds the engine, where it runs and the provider filter. */
type View = 'models' | 'more' | 'engine'

/** Escape inside More goes back to the model list; only from the list does it close the popup. */
export function stepBackOnEscape(view: View, reason: string): boolean {
	return view === 'more' && reason === 'escape-key'
}
/** The engine choice the popup offers, with the state that gates it. */
export type EngineControl = {
	view?: HarnessView
	selected?: HarnessView['selected']
	busy: boolean
	disabled: boolean
	onSelect: (engine: HarnessView['selected']) => void
	/** Reads the list of engines again, so a program installed since is picked up. */
	onRecheck?: () => Promise<void>
	/** The "Desktop | CLI" switch in More, including its unavailable state. */
	surface?: EngineSurfaceControl
}
/** A list longer than this gets a search icon; a shorter one is read at a glance. */
const SEARCH_FROM = 7
const LOAD_FAILED = 'Couldn’t load the model list. Check your connection, then try again.'
/** The Auto row's radio value; a model's is a two-item array, so the two never collide. */
const AUTO_KEY = JSON.stringify(['auto'])

/** The one sentence said where hypermode cannot be turned on. */
export const HYPERMODE_BLOCKED =
	'Hypermode needs dynamic workflows, and they are off. Turn them on in Settings (Dynamic workflows) first.'

export function ModelPicker({
	providers,
	choice,
	disabled,
	browseWhileDisabled = false,
	onChange,
	auto,
	projectId,
	sessionId,
	loadCatalogue,
	catalogueHarnessScope,
	catalogueEnabled = true,
	positionerClassName,
	settings,
	effort,
	onEffortChange,
	hypermode,
	engineControl,
	unchosen,
	pending = false,
	startingEngine,
	startFailed,
	unconnected = false,
	openRequest = 0,
}: {
	/** A counter: each rise opens the list, so "/model" can ask for it from outside. */
	openRequest?: number
	providers: ProviderView
	choice: ModelChoice
	disabled: boolean
	/** Keep More reachable while model changes are locked during a reply. */
	browseWhileDisabled?: boolean
	/** `source: 'person'` marks a model picked by hand, as opposed to the picker settling or refreshing a label. */
	onChange: (choice: ModelChoice, source?: 'person') => void
	/**
	 * Present when Auto is offered. It sits first in the list; choosing a model by hand turns it
	 * off, choosing it turns it on. `active` makes the trigger read "Auto".
	 */
	auto?: { active: boolean; onSelect: () => void }
	projectId: string
	sessionId?: string
	loadCatalogue?: (provider: string) => Promise<ModelCatalogueView>
	/** The authoritative engine identity, independent of selected model. */
	catalogueHarnessScope?: string
	/** The trigger reads the current catalogue as soon as this is true, even while the menu is closed. */
	catalogueEnabled?: boolean
	positionerClassName?: string
	/** Null while this model's settings load; undefined when the picker offers no effort. */
	settings?: ComposerModelSettings | null
	effort?: ReasoningEffort
	onEffortChange?: (effort: ReasoningEffort | undefined) => void
	/** Hypermode for this conversation: the choice in force, and the way to change it. Absent where none is offered. */
	hypermode?: { on: boolean; onChange: (on: boolean) => void }
	/** Absent where engines are not offered, such as the Pal composer. */
	engineControl?: EngineControl
	/** Nothing was ever chosen: settle on the source's recommended model once its list is known. */
	unchosen?: boolean
	/** The choice, providers or engine are still resolving: the trigger never flashes a prompt or an id. */
	pending?: boolean
	/** The engine being chosen right now, whose process is still starting. */
	startingEngine?: HarnessView['selected']
	/** The engine failed to answer, so "Starting…" would be a claim of progress that no longer holds. */
	startFailed?: boolean
	/** No provider is connected: the trigger says so rather than naming a model nothing can answer with. */
	unconnected?: boolean
}) {
	const pickerDisabled = disabled && !browseWhileDisabled
	const surface = engineControl?.surface
	const canOpenCli = surface?.opensImmediately && !surface.disabled
	const [open, setOpen] = useState(false)
	const seenRequest = useRef(openRequest)
	useEffect(() => {
		if (seenRequest.current === openRequest) return
		seenRequest.current = openRequest
		if (!pickerDisabled) {
			setView('models')
			setOpen(true)
		}
	}, [openRequest, pickerDisabled])
	const [view, setView] = useState<View>('models')
	// Set when the person steps back from More, so focus lands on the "More" row they came from.
	const returnToMore = useRef(false)
	const moreRow = useRef<HTMLButtonElement>(null)
	useEffect(() => {
		if (view !== 'models' || !returnToMore.current) return
		returnToMore.current = false
		const place = () => moreRow.current?.focus({ preventScroll: true })
		place()
		const frame = requestAnimationFrame(place)
		return () => cancelAnimationFrame(frame)
	}, [view])
	// Which provider's models the list shows; the filter lives behind "More".
	const [browseProvider, setBrowseProvider] = useState(choice.provider)
	const engine = engineControl?.view?.selected ?? engineControl?.selected ?? 'namzu'
	const engineName = engineLabel(engineControl?.view, engine)
	const localCache = useRef<{
		loader?: typeof loadCatalogue
		cache: ModelCatalogueDisplayCache
	}>(null)
	if (!localCache.current || localCache.current.loader !== loadCatalogue)
		localCache.current = {
			loader: loadCatalogue,
			cache: new ModelCatalogueDisplayCache(),
		}
	const displayCache =
		!loadCatalogue && typeof window !== 'undefined' && window.namzu
			? modelCatalogueDisplayCacheForApi(window.namzu)
			: localCache.current.cache
	const provider = providers.available.find((item) => item.id === choice.provider)
	const modelId = choice.model || provider?.defaultModel || ''
	const {
		rows,
		engineRows,
		state: catalogueState,
	} = useChoiceCatalogue({
		displayCache,
		provider,
		providers,
		projectId,
		sessionId,
		loadCatalogue,
		harnessScope: catalogueHarnessScope,
		enabled: catalogueEnabled,
	})
	const trigger = triggerLabel({
		model: modelId,
		label: choice.label,
		rows,
		fallbackRows: engineRows,
		catalogue: catalogueState,
		pending,
	})
	// What this conversation last showed on this engine stays while its choice resolves again.
	const shownScope = JSON.stringify([projectId, sessionId ?? '', engine])
	const shown = useRef<{ scope: string; text: string }>(null)
	if (trigger.text && trigger.named) shown.current = { scope: shownScope, text: trigger.text }
	const kept = shown.current?.scope === shownScope ? shown.current.text : ''
	// Auto is a name in itself: it never waits on the catalogue to be read.
	const autoShown = auto?.active === true
	const label = autoShown ? AUTO_LABEL : trigger.text || (trigger.pending ? kept : '')
	const triggerPending = trigger.pending && !label
	// The engine never answered: the trigger says so instead of a skeleton that never resolves.
	const engineUnavailable = triggerPending && Boolean(startFailed) && startsAProcess(engine)
	// An engine that reported no account says what to do, not just that it is unavailable.
	const signedOutEngines = useSignedOutEngines()
	const engineUnavailableText = `${
		signedOutEngines.has(engine as EngineUpdateId) ? 'Sign in to ' : ''
	}${engineStartName(engineName)}${signedOutEngines.has(engine as EngineUpdateId) ? '' : ' unavailable'}`
	// A process is being awaited: the engine being chosen, or the selected one while its list loads.
	const starting =
		startingEngine && startsAProcess(startingEngine)
			? startingEngine
			: triggerPending && !startFailed && startsAProcess(engine)
				? engine
				: undefined
	const startingFor = useElapsed(starting !== undefined)
	const startingText = starting
		? startingLabel(
				starting === engine ? engineName : engineLabel(engineControl?.view, starting),
				startingFor,
			)
		: undefined
	const shownEffort = onEffortChange ? resolveEffort(settings, effort) : undefined
	const effortChoices = shownEffort?.levels.length ?? 0
	useEffect(() => {
		if (pickerDisabled) setOpen(false)
	}, [pickerDisabled])
	// A choice that follows the engine's default, or whose saved label went stale, is brought up to
	// date once the catalogue is known. Each correction is sent once, however often it re-renders.
	const scope = `${projectId}:${sessionId ?? ''}`
	const corrected = useRef('')
	useEffect(() => {
		if (disabled) return
		const next = followCatalogue({ ...choice, model: modelId }, rows, provider?.defaultModel)
		if (!next) {
			corrected.current = ''
			return
		}
		const key = settleKey(scope, choice.provider, JSON.stringify(next))
		if (corrected.current === key) return
		corrected.current = key
		onChange(next)
	}, [disabled, choice, modelId, rows, provider?.defaultModel, onChange, scope])
	// Nothing was ever chosen: settle on the source's recommended model once its list is known, so
	// what the trigger shows is what a send uses.
	const settled = useRef('')
	useEffect(() => {
		if (disabled || !unchosen || !provider) return
		const start = startingRow(rows)
		if (!start || start.id === modelId) return
		const key = settleKey(scope, provider.id, start.id)
		if (settled.current === key) return
		settled.current = key
		onChange({
			provider: provider.id,
			model: start.id,
			label: start.label,
			auto: true,
		})
	}, [disabled, unchosen, provider, rows, modelId, onChange, scope])
	const previousScope = useRef(scope)
	useEffect(() => {
		if (previousScope.current !== scope) {
			previousScope.current = scope
			setOpen(false)
		}
	}, [scope])
	const unavailableReason = chipUnavailableReason({
		engineName,
		providerLabel:
			engine === 'namzu' && choice.provider
				? providerName(choice.provider, provider?.label)
				: undefined,
		connected: Boolean(provider),
		catalogue: catalogueState,
	})
	const accessibleName = unconnected
		? 'Model: no provider connected'
		: startingText
			? `Model, ${startingText.replace('\u2026', '')}`
			: engineUnavailable
				? `Model, ${engineUnavailableText}`
				: label
					? `Model: ${label}${shownEffort?.value ? `, effort: ${effortLabel(shownEffort.value)}` : ''}${hypermode?.on && !settings?.workflowsOff ? ', hypermode' : ''}`
					: triggerPending && startFailed
						? `Model, not available. ${unavailableReason}`
						: triggerPending
							? 'Model, loading'
							: 'Select model'
	const chooseAuto = () => {
		if (disabled) return
		auto?.onSelect()
		setOpen(false)
	}
	const choose = (next: ModelChoice) => {
		if (disabled) return
		onChange(next, 'person')
		setOpen(false)
	}
	const engineEntry = engineControl
		? {
				id: engine,
				label: engineName,
				disabled: engineControl.disabled || engineControl.busy || !engineControl.view,
				onOpen: () => setView('engine'),
				surface: engineControl.surface,
			}
		: undefined
	const multipleProviders = providers.available.length > 1
	const hasMore = engineEntry !== undefined || multipleProviders
	const moreWords = [
		multipleProviders ? 'provider' : undefined,
		engineEntry ? 'engine' : undefined,
		engineEntry?.surface ? 'Desktop or CLI' : undefined,
	].filter((word): word is string => word !== undefined)
	const { resize, measured, resizeStyle } = useAnimatedHeight(open)
	return (
		<Popover
			open={open && previousScope.current === scope && !pickerDisabled}
			onOpenChange={(next, details) => {
				// Escape goes back one step: from More to the list; a second one closes the popup.
				if (!next && stepBackOnEscape(view, details.reason)) {
					details.cancel()
					setView('models')
					returnToMore.current = true
					return
				}
				if (next) {
					setView('models')
					setBrowseProvider(choice.provider)
				}
				setOpen(next)
			}}
		>
			<PopoverTrigger
				render={
					<ComposerControl
						className="model-picker-trigger"
						disabled={
							pickerDisabled || (!canOpenCli && (unconnected || providers.available.length === 0))
						}
						aria-label={accessibleName}
					/>
				}
			>
				{engine !== 'namzu' && (
					<span className="model-picker-trigger-engine">
						<HarnessMark engine={engine} />
					</span>
				)}
				{unconnected ? (
					<span className="model-picker-trigger-model truncate">No provider connected</span>
				) : startingText ? (
					<span className="model-picker-trigger-model model-picker-trigger-starting truncate">
						{startingText}
					</span>
				) : engineUnavailable ? (
					<span className="model-picker-trigger-model truncate">{engineUnavailableText}</span>
				) : triggerPending && startFailed ? (
					// The engine did not start (signed out, say): a word, never a grey bar that waits forever.
					<span
						className="model-picker-trigger-model model-picker-trigger-starting truncate"
						title={unavailableReason}
					>
						Not available
					</span>
				) : triggerPending ? (
					<span
						className="model-picker-trigger-model model-picker-trigger-skeleton"
						aria-hidden="true"
					/>
				) : (
					<span className="model-picker-trigger-model truncate">{label || 'Select model'}</span>
				)}
				{(shownEffort?.value || (hypermode?.on && !settings?.workflowsOff)) && (
					<span className="model-picker-trigger-effort" aria-hidden="true">
						{[
							shownEffort?.value ? effortLabel(shownEffort.value) : undefined,
							hypermode?.on && !settings?.workflowsOff ? 'Hypermode' : undefined,
						]
							.filter(Boolean)
							.join(' · ')}
					</span>
				)}
				<ComposerControlChevron />
			</PopoverTrigger>
			<PopoverPopup
				side="top"
				align="end"
				sideOffset={MENU_OFFSET}
				padding="none"
				aria-label={
					view === 'more' ? 'More model options' : view === 'engine' ? 'Engine' : 'Model picker'
				}
				className="model-picker-popup"
				data-view={view}
				positionerClassName={positionerClassName}
			>
				<div
					className="model-picker-resize"
					ref={resize}
					style={{
						...resizeStyle,
						// One width for every step of the popup and for every engine, so the popup never
						// jumps sideways as a person moves between them. Without an engine choice the width
						// follows the provider list.
						width: `min(${engineControl ? 340 : 320}px, calc(100vw - 16px))`,
					}}
				>
					<div className="model-picker-body" ref={measured}>
						{view === 'engine' && engineControl ? (
							<EnginePanel
								view={engineControl.view}
								selectedEngine={engineControl.selected}
								backLabel="More"
								busy={engineControl.busy}
								disabled={engineControl.disabled}
								onRecheck={engineControl.onRecheck}
								onBack={() => setView('more')}
								onSelect={(next) => {
									setOpen(false)
									engineControl.onSelect(next)
								}}
							/>
						) : view === 'more' ? (
							<ModelMore
								engine={engineEntry}
								providers={multipleProviders ? providers.available : undefined}
								shownProvider={browseProvider}
								inUseProvider={choice.provider}
								onPickProvider={(id) => {
									setBrowseProvider(id)
									setView('models')
								}}
								onBack={() => {
									returnToMore.current = true
									setView('models')
								}}
							/>
						) : (
							<>
								<ModelBrowser
									key={`${projectId}:${sessionId ?? ''}`}
									providers={providers}
									providerId={browseProvider}
									choice={choice}
									projectId={projectId}
									sessionId={sessionId}
									loadCatalogue={loadCatalogue}
									catalogueHarnessScope={catalogueHarnessScope}
									displayCache={displayCache}
									settingsNotice={settings?.notice}
									onChoose={choose}
									disabled={disabled}
									auto={auto && { active: auto.active, onSelect: chooseAuto }}
								/>
								{/* The control belongs to the model in use; beside another provider's list it would read as theirs, so it is left out. */}
								{(onEffortChange || hypermode) &&
									browseProvider === choice.provider &&
									(settings === null || effortChoices >= 2 || hypermode) && (
										<ComposerEffortPanel
											variant="inline"
											scope={JSON.stringify([projectId, sessionId, choice.provider, modelId])}
											modelLabel={label}
											levels={shownEffort?.levels ?? []}
											value={shownEffort?.value}
											defaultValue={settings?.effortDefault}
											loading={settings === null}
											disabled={disabled}
											onChange={onEffortChange ?? (() => {})}
											{...(hypermode
												? {
														hypermode: {
															...hypermode,
															...(settings?.workflowsOff ? { blocked: HYPERMODE_BLOCKED } : {}),
														},
													}
												: {})}
										/>
									)}
								{hasMore && (
									<button
										ref={moreRow}
										type="button"
										className="model-picker-more"
										onClick={() => setView('more')}
									>
										<span>
											More
											<small>: {moreWords.join(', ')}</small>
										</span>
										<ChevronRight aria-hidden="true" />
									</button>
								)}
							</>
						)}
					</div>
				</div>
			</PopoverPopup>
		</Popover>
	)
}

/**
 * Swapping the popover between the effort panel and the model list changes its height; the
 * wrapper follows the content's measured height so the change eases instead of jumping. The first
 * measurement sets the height without a transition.
 */
function useAnimatedHeight(open: boolean) {
	const resize = useRef<HTMLDivElement>(null)
	const [height, setHeight] = useState<number>()
	const observer = useRef<ResizeObserver>(null)
	const measured = useCallback((node: HTMLDivElement | null) => {
		observer.current?.disconnect()
		observer.current = null
		if (!node || typeof ResizeObserver === 'undefined') return
		const next = new ResizeObserver(() => setHeight(node.offsetHeight))
		next.observe(node)
		observer.current = next
		setHeight(node.offsetHeight)
	}, [])
	useEffect(() => {
		if (!open) setHeight(undefined)
	}, [open])
	const resizeStyle: CSSProperties | undefined =
		height === undefined ? undefined : { height: `${height}px` }
	return { resize, measured, resizeStyle }
}

type CatalogueRows = ModelCatalogueView['models']

/**
 * The current provider's catalogue rows, read as soon as selection is ready. The shared display
 * cache deduplicates the request, so the open menu and every composer reuse one read. The last
 * rows seen stay in use while the cache re-reads, so the trigger never flickers back to an id.
 */
function useChoiceCatalogue({
	displayCache,
	provider,
	providers,
	projectId,
	sessionId,
	loadCatalogue,
	harnessScope,
	enabled,
}: {
	displayCache: ModelCatalogueDisplayCache
	provider: Provider | undefined
	providers: ProviderView
	projectId: string
	sessionId?: string
	loadCatalogue?: (provider: string) => Promise<ModelCatalogueView>
	harnessScope?: string
	enabled: boolean
}): {
	rows: CatalogueRows | undefined
	engineRows: CatalogueRows | undefined
	state: 'idle' | 'loading' | 'error' | 'ready'
} {
	const version = useSyncExternalStore(
		displayCache.subscribe,
		displayCache.version,
		displayCache.version,
	)
	const scope = provider
		? displayCache.scope({
				projectId,
				sessionId,
				provider,
				available: providers.available,
				harnessScope,
			})
		: undefined
	const snapshot = scope ? displayCache.peek(scope) : { state: 'idle' as const }
	const identity = JSON.stringify([projectId, sessionId, harnessScope, provider?.id])
	const last = useRef<{ identity: string; rows: CatalogueRows }>(null)
	if (snapshot.state === 'ready') last.current = { identity, rows: snapshot.value.models }
	const rows = snapshot.state === 'ready' ? snapshot.value.models : undefined
	// Started before paint, so an enabled picker is never drawn once as unread and then as loading.
	useLayoutEffect(() => {
		void version
		if (!enabled || !provider || !scope || !projectId) return
		if (displayCache.peek(scope).state !== 'idle') return
		const read = () =>
			loadCatalogue
				? loadCatalogue(provider.id)
				: window.namzu.models(projectId, provider.id, sessionId)
		// The shared cache publishes the error; the menu retries once per opening.
		displayCache.load(scope, read).catch(() => {})
	}, [enabled, provider, scope, projectId, sessionId, loadCatalogue, displayCache, version])
	// The same engine's list, read for any other conversation, names the model until this one reads.
	const engineRows = provider
		? displayCache.lastKnownForEngine(harnessScope ?? 'namzu', provider.id)?.models
		: undefined
	return {
		rows: rows ?? (last.current?.identity === identity ? last.current.rows : undefined),
		engineRows,
		state: snapshot.state,
	}
}

function ModelBrowser({
	providers,
	providerId,
	choice,
	projectId,
	sessionId,
	onChoose,
	loadCatalogue,
	catalogueHarnessScope,
	displayCache,
	settingsNotice,
	disabled,
	auto,
}: {
	providers: ProviderView
	/** The provider whose models are listed; chosen behind "More" when there are several. */
	providerId: string
	choice: ModelChoice
	projectId: string
	sessionId?: string
	loadCatalogue?: (provider: string) => Promise<ModelCatalogueView>
	catalogueHarnessScope?: string
	displayCache: ModelCatalogueDisplayCache
	onChoose: (choice: ModelChoice) => void
	settingsNotice?: string
	disabled: boolean
	/** The Auto row, first in the list, when Auto is offered. */
	auto?: { active: boolean; onSelect: () => void }
}) {
	const [catalogues, setCatalogues] = useState<Record<string, Catalogue>>({})
	const inFlight = useRef(new Set<string>())
	const uncachedScopes = useRef(new Map<string, string>())
	const currentScopes = useRef(new Map<string, string>())
	const mounted = useRef(true)
	const cacheVersion = useSyncExternalStore(
		displayCache.subscribe,
		displayCache.version,
		displayCache.version,
	)
	const [searching, setSearching] = useState(false)
	const [query, setQuery] = useState('')
	const search = useRef<HTMLInputElement>(null)
	const results = useRef<HTMLDivElement>(null)
	// A failure left by an earlier opening is re-read once; the next opening starts afresh.
	const retried = useRef(new Set<string>())
	const active =
		providers.available.find((provider) => provider.id === providerId) ?? providers.available[0]
	const multipleProviders = providers.available.length > 1
	useEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
		}
	}, [])
	const scopeFor = useCallback(
		(provider: Provider) =>
			displayCache.scope({
				projectId,
				sessionId,
				provider,
				available: providers.available,
				harnessScope: catalogueHarnessScope,
			}),
		[displayCache, projectId, sessionId, providers.available, catalogueHarnessScope],
	)
	useLayoutEffect(() => {
		void cacheVersion
		currentScopes.current = new Map(
			providers.available.map((provider) => [provider.id, scopeFor(provider).key]),
		)
	}, [providers.available, scopeFor, cacheVersion])
	const read = useCallback(
		(provider: Provider) =>
			loadCatalogue
				? loadCatalogue(provider.id)
				: window.namzu.models(projectId, provider.id, sessionId),
		[loadCatalogue, projectId, sessionId],
	)
	const load = useCallback(
		(provider: Provider, refresh = false) => {
			const scope = scopeFor(provider)
			if (
				!refresh &&
				(inFlight.current.has(scope.key) || uncachedScopes.current.get(provider.id) === scope.key)
			)
				return
			if (!refresh && displayCache.peek(scope).state !== 'idle') return
			inFlight.current.add(scope.key)
			uncachedScopes.current.delete(provider.id)
			setCatalogues((all) => {
				const next = { ...all }
				delete next[provider.id]
				return next
			})
			void displayCache
				.load(scope, () => read(provider), refresh)
				.then((result) => {
					if (
						mounted.current &&
						result.current &&
						!result.retained &&
						currentScopes.current.get(provider.id) === scope.key
					) {
						uncachedScopes.current.set(provider.id, scope.key)
						setCatalogues((all) => ({
							...all,
							[provider.id]: {
								scopeKey: scope.key,
								loading: false,
								value: result.value,
							},
						}))
					}
				})
				.catch(() => {
					/* The shared cache publishes the retryable generic error. */
				})
				.finally(() => {
					inFlight.current.delete(scope.key)
				})
		},
		[displayCache, read, scopeFor],
	)
	useEffect(() => {
		// A project or engine rebind invalidates the cache without remounting this popup.
		void cacheVersion
		const targets = searching ? providers.available : active ? [active] : []
		for (const provider of targets) load(provider)
	}, [active, providers.available, searching, load, cacheVersion])
	useEffect(() => {
		void cacheVersion
		const targets = searching ? providers.available : active ? [active] : []
		for (const provider of targets) {
			if (retried.current.has(provider.id)) continue
			// Only a failure that predates this opening is retried; a read started by this
			// opening that fails is left alone, so one opening never reads twice in a row.
			retried.current.add(provider.id)
			if (displayCache.peek(scopeFor(provider)).state === 'error') load(provider, true)
		}
	}, [active, providers.available, searching, load, cacheVersion, displayCache, scopeFor])
	useEffect(() => {
		if (searching) search.current?.focus({ preventScroll: true })
	}, [searching])
	const shownProviders = searching ? providers.available : active ? [active] : []
	const catalogueFor = (provider: Provider): Catalogue | undefined => {
		const scope = scopeFor(provider)
		const snapshot = displayCache.peek(scope)
		if (snapshot.state === 'ready') return { loading: false, value: snapshot.value }
		// The last good list stays on screen while a re-read runs or after one fails.
		const known = displayCache.lastKnown(scope)
		if (snapshot.state === 'loading')
			return known ? { loading: false, value: known } : { loading: true }
		if (snapshot.state === 'error') return { loading: false, value: known, error: LOAD_FAILED }
		const local = catalogues[provider.id]
		if (local && (local.scopeKey === undefined || local.scopeKey === scope.key)) return local
		// An expired or updated scope reads again; its previous rows stay up meanwhile.
		return known ? { loading: false, value: known } : undefined
	}
	const shownCatalogues = new Map(
		shownProviders.map((provider) => [provider.id, catalogueFor(provider)]),
	)
	const models = shownProviders.flatMap((provider) =>
		(shownCatalogues.get(provider.id)?.value?.models ?? []).map((model) => ({
			...model,
			provider,
		})),
	)
	// A headed list also matches its heading, so "api key" still finds the key models.
	const sectionsByProvider = new Map(
		shownProviders.map((provider) => [
			provider.id,
			modelSections(shownCatalogues.get(provider.id)?.value?.models ?? []),
		]),
	)
	const filtered = models.filter((model) => {
		const section = sectionsByProvider.get(model.provider.id)?.get(model.id)
		return foldedIncludes(
			`${model.label} ${model.id} ${model.provider.label} ${section ? SECTION_HEADINGS[section] : ''}`,
			query.trim(),
		)
	})
	const loading = shownProviders.some(
		(provider) => !shownCatalogues.get(provider.id) || shownCatalogues.get(provider.id)?.loading,
	)
	// A short single-engine list needs no search; it appears once the list outgrows a glance.
	const showTools = multipleProviders || searching || models.length > SEARCH_FROM
	const errors = shownProviders.filter((provider) => shownCatalogues.get(provider.id)?.error)
	const notices = shownProviders.flatMap((provider) => {
		const notice = shownCatalogues.get(provider.id)?.value?.notice
		return notice ? [{ provider, notice }] : []
	})
	const sharedNotes = new Map<string, string>()
	for (const provider of shownProviders) {
		const listed = shownCatalogues.get(provider.id)?.value?.models ?? []
		const note = listed[0]?.note?.trim()
		if (note && listed.length > 1 && listed.every((model) => model.note?.trim() === note))
			sharedNotes.set(provider.id, note)
	}
	const modelKey = (provider: string, model: string) => JSON.stringify([provider, model])
	const selectedKey = modelKey(
		choice.provider,
		choice.model ||
			providers.available.find((provider) => provider.id === choice.provider)?.defaultModel ||
			'',
	)
	// The recommended row is the engine's own flagged default, and only while it is a current one.
	const recommendedIds = new Set(
		shownProviders.flatMap((provider) => {
			const row = recommendedRow(shownCatalogues.get(provider.id)?.value?.models)
			return row ? [row.id] : []
		}),
	)
	const groups = shownProviders.flatMap((provider) => {
		const all = filtered.filter((model) => model.provider.id === provider.id)
		const sections = sectionsByProvider.get(provider.id)
		// A search reads every row; otherwise older models sit behind one row, and the checked
		// model stays visible, under the current ones, even when it is an older one.
		const { current, older } = searching ? { current: all, older: [] } : splitModels(all)
		const pinned = older.filter((model) => modelKey(model.provider.id, model.id) === selectedKey)
		const rest = older.filter((model) => !pinned.includes(model))
		return all.length ? [{ provider, top: [...current, ...pinned], rest, sections }] : []
	})
	const toChoice = (model: (typeof models)[number]): ModelChoice => ({
		provider: model.provider.id,
		model: model.id,
		label: model.label,
	})
	// Older models fold away behind one row; search ignores the fold.
	const [showOlder, setShowOlder] = useState(false)
	// Opening the list puts the keyboard on the checked row, so arrows start from the current model.
	// The popup reclaims focus when the control that was clicked to get here unmounts, so focus is
	// placed again once that has settled.
	const focused = useRef(false)
	const settled = !loading && filtered.length > 0
	useEffect(() => {
		if (focused.current || !settled) return
		focused.current = true
		const place = () => {
			const root = results.current
			if (!root || root.contains(document.activeElement)) return
			if (document.activeElement instanceof HTMLInputElement) return
			// Coming back from More, the keyboard stays on the "More" row it left from.
			if (document.activeElement?.classList.contains('model-picker-more')) return
			;(
				root.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
				root.querySelector<HTMLElement>('[role="radio"]')
			)?.focus({ preventScroll: true })
		}
		place()
		const frame = requestAnimationFrame(place)
		return () => cancelAnimationFrame(frame)
	}, [settled])
	// Rows are numbered 1 to 9 in the order they are drawn: Auto first, then each model.
	let rowNumber = 0
	const lineUp = (
		<div className="model-lineup">
			<header className="model-picker-heading">
				{searching ? (
					<div className="model-search">
						<SearchIcon aria-hidden="true" />
						<Input
							nativeInput
							unstyled
							ref={search}
							type="search"
							aria-label="Search models"
							placeholder="Search all models…"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							onKeyDown={(event) => {
								if (event.nativeEvent.isComposing) return
								if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
									const rows = results.current?.querySelectorAll<HTMLElement>('[role="radio"]')
									const row = event.key === 'ArrowDown' ? rows?.[0] : rows?.[rows.length - 1]
									if (row) {
										event.preventDefault()
										row.focus()
									}
								} else if (event.key === 'Enter' && filtered[0]) {
									event.preventDefault()
									onChoose(toChoice(filtered[0]))
								}
							}}
						/>
						<Button
							size="icon-xs"
							variant="ghost-muted"
							aria-label="Close model search"
							onClick={() => {
								setSearching(false)
								setQuery('')
							}}
						>
							<XIcon />
						</Button>
					</div>
				) : (
					<>
						<div className="model-picker-heading-copy">
							<h2 className="model-picker-title">Model</h2>
							{multipleProviders && (
								<span className="model-picker-provider-label" title={active?.label}>
									{active?.label}
								</span>
							)}
						</div>
						{showTools && (
							<div className="model-picker-heading-actions">
								<Button
									variant="ghost-muted"
									size="icon-xs"
									aria-label="Search models"
									title="Search models (/)"
									onClick={() => setSearching(true)}
								>
									<SearchIcon aria-hidden="true" />
								</Button>
							</div>
						)}
					</>
				)}
			</header>
			<div ref={results} className="model-picker-list">
				<RadioGroup
					aria-label={searching ? 'Search results' : `${active?.label ?? ''} models`}
					value={auto?.active ? AUTO_KEY : selectedKey}
					disabled={disabled}
					// Arrow keys only move the highlight; a choice is made by click, Enter or Space.
					onValueChange={() => {}}
				>
					{auto && foldedIncludes(`${AUTO_LABEL} ${AUTO_NOTE}`, query.trim()) && (
						<Radio.Root
							data-number={++rowNumber <= 9 ? rowNumber : undefined}
							value={AUTO_KEY}
							nativeButton
							render={<button type="button" />}
							className="model-picker-row"
							aria-label={`${AUTO_LABEL}, ${AUTO_NOTE.toLowerCase()}`}
							onClick={(event) => {
								event.preventDefault()
								auto.onSelect()
							}}
							onKeyDown={(event) => {
								if (commitsOnKey(event.key)) {
									event.preventDefault()
									auto.onSelect()
								}
							}}
						>
							<span className="model-picker-name">
								<span>{AUTO_LABEL}</span>
								<small>{AUTO_NOTE}</small>
							</span>
							<span className="model-picker-selection" aria-hidden="true">
								<Radio.Indicator className="model-picker-checked">
									<CheckIcon aria-hidden="true" />
								</Radio.Indicator>
							</span>
							{rowNumber <= 9 && (
								<span className="model-picker-number" aria-hidden="true">
									{rowNumber}
								</span>
							)}
						</Radio.Root>
					)}
					{groups.map(({ provider, top, rest, sections }) => {
						const display = showOlder ? [...top, ...rest] : top
						const renderRow = (model: (typeof models)[number]) => {
							const rowIndex = display.indexOf(model)
							const section = sections?.get(model.id)
							const heading =
								section !== undefined &&
								section !==
									(rowIndex > 0 ? sections?.get(display[rowIndex - 1]?.id ?? '') : undefined)
									? SECTION_HEADINGS[section]
									: undefined
							const recommended =
								!searching && model.default === true && recommendedIds.has(model.id)
							const fresh = isNewModel(model.firstSeen, Date.now())
							const facts = modelFacts(model)
							// What the source published comes first; its note stays when there are no facts.
							const note =
								model.note && sharedNotes.get(model.provider.id) !== model.note.trim()
									? model.note
									: undefined
							const second = facts ?? note
							const number = ++rowNumber
							return (
								<Fragment key={modelKey(model.provider.id, model.id)}>
									{heading && (
										<div className="model-picker-group-title" aria-hidden="true">
											{heading}
										</div>
									)}
									<Radio.Root
										data-number={number <= 9 ? number : undefined}
										value={modelKey(model.provider.id, model.id)}
										nativeButton
										render={<button type="button" />}
										className="model-picker-row"
										aria-label={[
											model.provider.label,
											section ? SECTION_HEADINGS[section] : undefined,
											model.label,
											facts,
											model.note?.trim(),
											recommended ? 'Recommended' : undefined,
											fresh ? 'New' : undefined,
										]
											.filter(Boolean)
											.join(' ')}
										onClick={(event) => {
											event.preventDefault()
											onChoose(toChoice(model))
										}}
										onKeyDown={(event) => {
											if (commitsOnKey(event.key)) {
												event.preventDefault()
												onChoose(toChoice(model))
											}
										}}
									>
										<span className="model-picker-name">
											<span title={`${model.label} · ${model.id}`}>{model.label}</span>
											{second && <small>{second}</small>}
										</span>
										{recommended && (
											<span className="model-picker-chip" aria-hidden="true">
												Recommended
											</span>
										)}
										{fresh && (
											<span className="model-picker-new" aria-hidden="true">
												New
											</span>
										)}
										<span className="model-picker-selection" aria-hidden="true">
											<Radio.Indicator className="model-picker-checked">
												<CheckIcon aria-hidden="true" />
											</Radio.Indicator>
										</span>
										{number <= 9 && (
											<span className="model-picker-number" aria-hidden="true">
												{number}
											</span>
										)}
									</Radio.Root>
								</Fragment>
							)
						}
						return (
							<fieldset
								key={provider.id}
								className="model-picker-section"
								aria-label={provider.label}
								// The fold row is not a radio, so the group's arrows would wrap past it. While it
								// is closed, the arrow after the last visible model lands on it.
								onKeyDownCapture={(event) => {
									if (showOlder || rest.length === 0) return
									if (event.key !== 'ArrowDown' && event.key !== 'ArrowRight') return
									const radios = event.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')
									if (event.target !== radios[radios.length - 1]) return
									event.preventDefault()
									event.stopPropagation()
									event.currentTarget.querySelector<HTMLElement>('.model-picker-fold')?.focus()
								}}
							>
								{searching && (
									<legend className="model-picker-section-title">{provider.label}</legend>
								)}
								{top.map(renderRow)}
								{rest.length > 0 && (
									<button
										type="button"
										className="model-picker-fold"
										aria-expanded={showOlder}
										onClick={() => setShowOlder((value) => !value)}
										onKeyDown={(event) => {
											const up = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
											if (!up && event.key !== 'ArrowDown' && event.key !== 'ArrowRight') return
											const radios = [
												...(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
													'[role=radio]',
												) ?? []),
											]
											// Radios before the fold row come first in the document, the older ones after it.
											const before = radios.filter(
												(radio) =>
													radio.compareDocumentPosition(event.currentTarget) &
													Node.DOCUMENT_POSITION_FOLLOWING,
											)
											const after = radios.filter((radio) => !before.includes(radio))
											const next = up ? before[before.length - 1] : (after[0] ?? radios[0])
											if (!next) return
											event.preventDefault()
											event.stopPropagation()
											next.focus()
										}}
									>
										<span>Older models ({rest.length})</span>
										<ChevronRight aria-hidden="true" />
									</button>
								)}
								{showOlder && rest.map(renderRow)}
							</fieldset>
						)
					})}
				</RadioGroup>
				{loading && (
					<output className="model-picker-status">
						<LoaderCircleIcon className="model-picker-loading" aria-hidden="true" />
						Loading models…
					</output>
				)}
				{!loading && filtered.length === 0 && errors.length === 0 && (
					<output className="model-picker-status">
						{query ? 'No matching listed models.' : 'No models listed.'}
					</output>
				)}
			</div>
			{(errors.length > 0 || notices.length > 0 || sharedNotes.size > 0 || settingsNotice) && (
				<div className="model-picker-feedback" aria-label="About these models">
					{settingsNotice && <p className="model-picker-settings-notice">{settingsNotice}</p>}
					{errors.length > 0 && (
						<div className="model-picker-notice">
							<span>{LOAD_FAILED}</span>
							<button
								type="button"
								className="model-picker-retry"
								onClick={() => {
									for (const provider of errors) load(provider, true)
								}}
							>
								Try again
							</button>
						</div>
					)}
					{shownProviders.map((provider) => {
						const note = sharedNotes.get(provider.id)
						if (!note || note === shownCatalogues.get(provider.id)?.value?.notice?.trim())
							return null
						return (
							<p key={provider.id} className="model-picker-shared-note" title={note}>
								{searching && `${provider.label}: `}
								{note}
							</p>
						)
					})}
					{notices.map(({ provider, notice }) => (
						<div key={provider.id} className="model-picker-notice">
							<span>
								{searching && `${provider.label}: `}
								{notice}
							</span>
							{(shownCatalogues.get(provider.id)?.value?.models.length ?? 0) === 0 && (
								<button
									type="button"
									className="model-picker-retry"
									onClick={() => load(provider, true)}
								>
									Try again
								</button>
							)}
						</div>
					))}
				</div>
			)}
		</div>
	)
	const searchShortcut = (event: KeyboardEvent) => {
		// A number picks the row that shows it; never while a field has the keys.
		if (
			/^[1-9]$/.test(event.key) &&
			!(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) &&
			!event.nativeEvent.isComposing &&
			!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
		) {
			const row = results.current?.querySelector<HTMLElement>(
				`[role="radio"][data-number="${event.key}"]`,
			)
			if (row) {
				event.preventDefault()
				row.click()
				return
			}
		}
		if (showTools && event.key === '/' && !(event.target instanceof HTMLInputElement)) {
			event.preventDefault()
			setSearching(true)
		}
	}
	return (
		<div className="model-provider-single" onKeyDown={searchShortcut}>
			{lineUp}
		</div>
	)
}
