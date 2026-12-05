import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { modelReadsImages, resolveProviderCapabilities } from '../../provider/capabilities.js'
import type {
	ComputerUseStageTimes,
	ComputerUseTimingStage,
} from '../../types/computer-use/index.js'
import type {
	ActionDelivery,
	ActionRetrySafety,
	ComputerUseAction,
	ComputerUseCapabilities,
	ComputerUseHost,
	ComputerUseOutcomeUnknown,
	Point,
	Rect,
	ScreenshotResult,
	UiActResult,
	UiElement,
	UiElementAction,
	UiSnapshot,
	UiSnapshotOptions,
	WindowInfo,
	WindowInputAction,
	WindowInputResult,
} from '../../types/computer-use/index.js'
import type { ToolResultBlock } from '../../types/message/index.js'
import type { LLMProvider } from '../../types/provider/index.js'
import type { ToolContext, ToolDefinition, ToolResult } from '../../types/tool/index.js'
import { sleep } from '../../utils/backoff.js'
import { defineTool } from '../defineTool.js'
import { neutralizeEnvelopeDelimiter, wrapUntrusted } from '../untrusted-envelope.js'
import {
	type ScreenshotFrame,
	ScreenshotFrames,
	assumedDisplay,
	desktopRectOnImage,
	pointOnImage,
	toDisplayPoint,
	toDisplayRect,
	toImagePoint,
	toWindowPoint,
} from './computer-use-coordinates.js'
import {
	type FittedImage,
	STANDARD_SCREENSHOT_LIMITS,
	type ScreenshotLimits,
	cropAndFitPng,
	fitPng,
	pngSize,
} from './computer-use-image.js'
import { coerceWindowId, windowKey } from './computer-use-window-id.js'

export {
	HIGH_RES_SCREENSHOT_LIMITS,
	STANDARD_SCREENSHOT_LIMITS,
	screenshotTargetSize,
} from './computer-use-image.js'
export type { ImageSize, ScreenshotLimits } from './computer-use-image.js'

export { screenshotLimitsForModel } from './computer-use-image.js'

export const COMPUTER_USE_TOOL_NAME = 'computer_use' as const

const DEFAULT_SETTLE_MS = 500
const DEFAULT_MAX_BATCH_ACTIONS = 20
const DEFAULT_MAX_WAIT_MS = 10_000
const DEFAULT_WAIT_FOR_MS = 10_000

/**
 * The wait between the last action and the screenshot that follows it. A host
 * that can tell when the window stopped changing (see
 * {@link ComputerUseHost.settle}) is asked first and ends the wait early; a
 * host without it, one that cannot say, or one that fails keeps the fixed
 * `settleMs` it always had. Cancellation is never swallowed.
 */
async function settleAfterActions(
	host: ComputerUseHost,
	windowId: string | undefined,
	settleMs: number,
	signal: AbortSignal | undefined,
	wait: (run: () => Promise<void>) => Promise<void>,
): Promise<void> {
	if (settleMs > 0 && typeof host.settle === 'function') {
		try {
			const settled = await host.settle(
				{ budgetMs: settleMs, ...(windowId !== undefined ? { windowId } : {}) },
				signal,
			)
			if (settled !== undefined) return
		} catch {
			// Fall through to the fixed wait; a cancelled signal makes it reject at once.
		}
	}
	await wait(() => sleep(settleMs, signal))
}
const MAX_LISTED_WINDOWS = 50
/** Steps after which a batch may end with the window's controls instead of a picture. */
const TREE_ENDING_STEPS: ReadonlySet<string> = new Set(['ui_act', 'ui_do', 'type_text', 'key'])
/** Steps that aim at a pixel of a screenshot. */
const PIXEL_STEPS: ReadonlySet<string> = new Set(['mouse_click', 'mouse_drag', 'scroll'])
/** The most of a ui_snapshot the model is shown, in characters (about 7 000 tokens). */
const MAX_UI_SNAPSHOT_CHARS = 24_000
/** The refs of earlier snapshots the tool still resolves for the host. */
const MAX_HELD_UI_REFS = 4_000

/** One control an advisor may be asked to choose among. */
export interface ComputerUseAdvisorCandidate {
	/** The ref the model was shown for it. */
	readonly ref: string
	/** The control as the model reads it, such as `Button "Save"`. */
	readonly description: string
}

/** What an advisor is asked: which of these controls does this intent name? */
export interface ComputerUseAdvisorRequest {
	/** What the model wants done, in its own words. */
	readonly intent: string
	readonly candidates: readonly ComputerUseAdvisorCandidate[]
	/**
	 * The ref the model itself chose for this intent, when it chose one. Then the
	 * advisor is only watching: the answer is not acted on.
	 */
	readonly chosen?: string
}

/** An advisor's answer: the candidates in order of fit, best first, each with how sure it is (0 to 1). */
export interface ComputerUseAdvice {
	readonly ranked: readonly {
		readonly ref: string
		readonly confidence: number
	}[]
}

/**
 * A fast second opinion on which control an intent names, for hosts that run a
 * small decision model beside the main one. The tool never depends on it: an
 * advisor that fails, is slow or is unsure is the same as none.
 */
export interface ComputerUseAdvisor {
	/**
	 * Whether the tool may act on the answer. Then the model can name a control
	 * by words (`ui_do`) and the tool chooses; when false the advisor is asked
	 * about the controls the model chose by ref (`ui_act` with `intent`) and its
	 * answer is not used.
	 */
	readonly acts: boolean
	pick(
		request: ComputerUseAdvisorRequest,
		signal?: AbortSignal,
	): Promise<ComputerUseAdvice | undefined>
}

/** The least confidence in the best control for the tool to act on it. */
const ADVICE_MIN_CONFIDENCE = 0.85
/** How far the best control must lead the next one. */
const ADVICE_MIN_MARGIN = 0.4
/** The most controls an advisor is asked about at once. */
const MAX_ADVISED_CANDIDATES = 255

/** Operator diagnostics for one computer-use call. */
export interface ComputerUseTimingRecord {
	readonly app?: string
	readonly elapsedMs: number
	readonly stages: ComputerUseStageTimes
	readonly steps: readonly {
		readonly action: string
		readonly elapsedMs: number
		readonly stages: ComputerUseStageTimes
	}[]
}

function timingTail(
	elapsedMs: number,
	stages: ComputerUseStageTimes,
	steps: ComputerUseTimingRecord['steps'],
): string {
	const totals = { ...stages }
	for (const step of steps) {
		for (const stage of Object.keys(step.stages) as ComputerUseTimingStage[]) {
			totals[stage] = (totals[stage] ?? 0) + (step.stages[stage] ?? 0)
		}
	}
	const labels = {
		verify_reads: 'verify',
		settle_wait: 'settle',
		ui_snapshot: 'tree',
		capture_encode: 'capture',
		list_windows: 'windows',
		input_delivery: 'input',
		foreground_gate: 'foreground',
	} satisfies Record<ComputerUseTimingStage, string>
	const detail = (Object.keys(totals) as ComputerUseTimingStage[])
		.sort((a, b) => (totals[b] ?? 0) - (totals[a] ?? 0))
		.slice(0, 3)
		.map((stage) => `${labels[stage]} ${((totals[stage] ?? 0) / 1000).toFixed(1)}`)
	return `took ${(elapsedMs / 1000).toFixed(1)}s${detail.length ? ` (${detail.join(', ')})` : ''}`
}

/**
 * How `createComputerUseTool` sizes screenshots, paces actions and bounds a
 * batch. Every field is optional.
 */
export interface ComputerUseToolOptions {
	/** Operator-only timing report. Defaults to on. */
	readonly timings?: boolean | (() => boolean)
	/** Receives one timing record after each call, including failures. */
	readonly onTiming?: (
		record: ComputerUseTimingRecord,
		context: ToolContext,
	) => void | Promise<void>

	/**
	 * A second opinion on which control an intent names; see
	 * {@link ComputerUseAdvisor}. With one that `acts`, the tool offers `ui_do`
	 * (name a control by words); with any, `ui_act` accepts an `intent`. Absent,
	 * neither exists and the tool is exactly what it was.
	 */
	readonly advisor?: ComputerUseAdvisor
	/**
	 * What every screenshot and zoom image is fitted to before the model sees
	 * it. Default {@link STANDARD_SCREENSHOT_LIMITS}, which every current vision
	 * model takes without a further resize; {@link HIGH_RES_SCREENSHOT_LIMITS}
	 * only when every model the session can reach is on that tier. A function
	 * is asked before every capture, for a session whose model changes between
	 * turns; see {@link screenshotLimitsForModel}.
	 */
	readonly screenshotLimits?: ScreenshotLimits | (() => ScreenshotLimits)
	/**
	 * Milliseconds to wait after an action before the screenshot it returns,
	 * so a menu has opened or a page has started to paint. Default 500.
	 */
	readonly settleMs?: number
	/**
	 * Return a fresh screenshot after every call that changed something.
	 * Default true. Off, a model has to ask for one — an extra round trip per
	 * action, which is what this exists to remove.
	 */
	readonly screenshotAfterActions?: boolean
	/** Most actions one `batch` may carry. Default 20. */
	readonly maxBatchActions?: number
	/** Longest single `wait`, in milliseconds. Default 10 000. */
	readonly maxWaitMs?: number
	/**
	 * Why computer use cannot work in this session although the host could —
	 * typically that the provider cannot put an image in a tool result, so the
	 * model would never see a screenshot (see
	 * {@link computerUseUnavailableReason}). Set, the tool mounts as a
	 * diagnostic: its description says why and every call is refused without
	 * touching the host.
	 */
	readonly unavailableReason?: string
	/**
	 * Told after each call that returned a screenshot: the picture the model
	 * received (made small), the application it shows, and where a click
	 * landed. For a host that shows a person what the model saw; it never
	 * changes what the model is given. A throw in it is ignored.
	 */
	readonly onObservation?: (observation: ComputerUseObservation) => void
	/**
	 * Applications the tool never acts in, as the host's window list names them
	 * (case and a trailing `.exe` do not matter). A call that works in one is
	 * refused before it reaches the host: the window it names, a window
	 * screenshot's window, and for a click or key the window under the point or
	 * in front. A look at the whole display is not refused, since it is not
	 * aimed at one application. When the host cannot list windows, an action is
	 * refused outright while this list is not empty, because the tool cannot
	 * tell where it would land. Absent or empty: no application is off limits.
	 */
	readonly deniedApps?: readonly string[]
	/**
	 * What the tool does in a browser window (`computerUse.browserWindows`). `look`, the default
	 * here, only looks: a page is the browser tool's. `act` clicks and types there like in any other
	 * application. `ask` looks until a person allows it: the first action aimed at a browser window
	 * puts {@link askBrowserWindow} to them, and only their answer grants it, for that browser and
	 * for the life of this tool (one conversation). Nothing else grants it, no permission mode
	 * included; a function is read at every call, and a switch to `look` takes every grant back; without `askBrowserWindow` (a scheduled or unattended run) `ask` stays `look`.
	 */
	readonly browserWindows?: BrowserWindowsSetting | (() => BrowserWindowsSetting)
	/**
	 * Puts the question "may Namzu click and type in this browser in this conversation?" to a
	 * person. `allow` grants it, `deny` is "not now", `unavailable` means nobody can answer.
	 */
	readonly askBrowserWindow?: (
		question: BrowserWindowQuestion,
		signal?: AbortSignal,
	) => Promise<BrowserWindowAnswer>
}

/** `computerUse.browserWindows`: how far the tool works in a browser window. */
export type BrowserWindowsSetting = 'look' | 'ask' | 'act'
/** The person's answer to {@link ComputerUseToolOptions.askBrowserWindow}. */
export type BrowserWindowAnswer = 'allow' | 'deny' | 'unavailable'
/** The browser the question is about: the host's name for it and how a person reads it. */
export interface BrowserWindowQuestion {
	readonly app: string
	readonly name: string
}

/** How a browser is told apart in a grant: trimmed, lower case, spaces joined, without `.exe`. */
function browserKey(app: string): string {
	return deniedAppKey(app).replace(/\s+/g, '-')
}

/**
 * The three ways forward after a browser window was not acted in, in the words the model offers
 * the person. `own` names the first: the setting to change when it is `look`, the question when
 * it is `ask`.
 */
function browserWaysForward(name: string, setting: BrowserWindowsSetting): string {
	const first =
		setting === 'look'
			? `change Browser windows in Settings (computerUse.browserWindows) to Ask, so Namzu may click and type in ${name} once they allow it`
			: `select Allow for this conversation on the approval card to let Namzu click and type in ${name}`
	return `Ways forward to offer the person, in plain words: ${first}; or continue in Namzu's own browser (the browser tool), where they sign in once; or they click in ${name} themselves while you guide them from screenshots.`
}

/** What the tool says about browser windows, one paragraph, for its description. */
export function browserWindowsGuidance(setting: BrowserWindowsSetting): string {
	const care =
		'Even where it is allowed, stop and ask the person before you type into a password field, submit payment or personal data, send or post something, delete, accept terms, or change organisation-wide admin settings.'
	if (setting === 'act')
		return `Browser windows are worked like any other application. The browser tool is Namzu's own browser, where the person signs in once; the person's own open browser is here. ${care}`
	if (setting === 'ask')
		return `A browser window is only looked at until the person allows more: the first action that needs this access asks them whether Namzu may click and type in that browser for this conversation. Tell them to select Allow for this conversation on the browser-window approval card. A message in chat does not grant access. Do not claim to have verified their current Browser windows setting. If approval is missing or refused, offer the person the ways forward in plain words: answer the card when it is available; continue in Namzu's own browser (the browser tool), where they sign in once; or they click while you guide them from screenshots. ${care}`
	return "A browser window is only looked at: act on a page with the browser tool, which is Namzu's own browser, where the person signs in once. To work in the browser window the person already has open, they can allow it in Settings (Browser windows), or click there themselves while you guide them from screenshots."
}

/** How an application name is compared: trimmed, lower case, without a trailing `.exe`. */
function deniedAppKey(app: string): string {
	return app
		.trim()
		.toLowerCase()
		.replace(/\.exe$/, '')
}

/** What {@link ComputerUseToolOptions.onObservation} is told. */
export interface ComputerUseObservation {
	/** The tool call this belongs to, when the runtime named it. */
	readonly toolUseId?: string
	/** The screenshot's id as the model knows it (`s3`). */
	readonly frameId: string
	/** What the model did that produced this picture, as the call row says it. */
	readonly action: string
	/** The application the call worked on, when it could be told. */
	readonly app?: string
	/** The picture, a PNG made small enough to keep a few of. */
	readonly mimeType: 'image/png'
	readonly data: string
	readonly width: number
	readonly height: number
	/** Where a click landed, as fractions of the picture (0 to 1), when the call clicked. */
	readonly point?: { readonly x: number; readonly y: number }
}

/** The longest edge, in pixels, of the picture {@link ComputerUseToolOptions.onObservation} gets. */
export const OBSERVATION_LONG_EDGE = 720

/**
 * Why `provider` cannot drive `computer_use`, or undefined when it can.
 *
 * The tool's only way to show the model the screen is an image in a tool
 * result. A driver that declares `supportsToolResultImages: false` replaces
 * that image with a line of text, so the model acts on a screen it has never
 * seen while every call reports success. Pass the answer to
 * {@link ComputerUseToolOptions.unavailableReason}.
 */
export function computerUseUnavailableReason(
	provider: Pick<LLMProvider, 'id' | 'capabilities' | 'supportsImageInputFor'>,
	model?: string,
): string | undefined {
	if (!resolveProviderCapabilities(provider).supportsToolResultImages) {
		return `The ${provider.id} provider cannot return images in tool results, so the model would never see a screenshot. Use a provider that can return images in tool results for computer use.`
	}
	// The driver can carry the image; the model behind it may still not read one.
	// It would act on a screen it never saw, and the first screenshot would make
	// the provider refuse every later request in the conversation.
	if (model !== undefined && !modelReadsImages(provider, model)) {
		return `The model ${model} cannot read images, so it would never see a screenshot. Use a model that reads images for computer use.`
	}
	return undefined
}

// ---------------------------------------------------------------------------
// Input schema
// ---------------------------------------------------------------------------

const pointSchema = z.object({
	x: z.number().int(),
	y: z.number().int(),
})

const regionSchema = z.object({
	x: z.number().int(),
	y: z.number().int(),
	width: z.number().int().positive(),
	height: z.number().int().positive(),
})

// Left when omitted: a model asked to "click the Start button" often leaves
// the button out, and refusing that cost a whole round trip for nothing.
const mouseButtonSchema = z.enum(['left', 'right', 'middle']).default('left')
// One to three clicks in a row at the same point: 2 is a double-click. Absent
// means 1. How many a host can do is its `maxClickCount`.
const clickCountSchema = z.number().int().min(1).max(3).optional()
const screenshotIdSchema = z.string().min(1).optional()

const cursorPositionSchema = z.object({ type: z.literal('cursor_position') })
const mouseMoveSchema = z.object({
	type: z.literal('mouse_move'),
	to: pointSchema,
})
const mouseClickSchema = z.object({
	type: z.literal('mouse_click'),
	at: pointSchema,
	button: mouseButtonSchema,
	count: clickCountSchema,
	/** Accepted only to return an explicit refusal; pointer foreground is unsafe. */
	delivery_mode: z.enum(['background', 'foreground']).optional(),
})
const mouseDragSchema = z.object({
	type: z.literal('mouse_drag'),
	from: pointSchema,
	to: pointSchema,
	button: mouseButtonSchema,
	delivery_mode: z.enum(['background', 'foreground']).optional(),
})
const scrollSchema = z.object({
	type: z.literal('scroll'),
	at: pointSchema,
	direction: z.enum(['up', 'down', 'left', 'right']),
	amount: z.number().int().positive(),
	delivery_mode: z.enum(['background', 'foreground']).optional(),
})
const typeTextSchema = z.object({
	type: z.literal('type_text'),
	text: z.string(),
	/** Accepted only to refuse an unsafe atomic foreground focus click. */
	at: pointSchema.optional(),
	delivery_mode: z.enum(['background', 'foreground']).optional(),
})
const keySchema = z.object({
	type: z.literal('key'),
	keys: z.string(),
	at: pointSchema.optional(),
	delivery_mode: z.enum(['background', 'foreground']).optional(),
})
const windowIdSchema = z.preprocess(coerceWindowId, z.string().min(1))
const waitSchema = z.object({
	type: z.literal('wait'),
	ms: z.number().int().nonnegative(),
})
const listWindowsSchema = z.object({ type: z.literal('list_windows') })
const focusWindowSchema = z.object({
	type: z.literal('focus_window'),
	window_id: windowIdSchema,
})
const UI_ACTIONS = [
	'invoke',
	'set_value',
	'toggle',
	'select',
	'expand',
	'collapse',
	'focus',
	'scroll_into_view',
] as const satisfies readonly UiElementAction[]
const uiSnapshotSchema = z.object({
	type: z.literal('ui_snapshot'),
	window_id: windowIdSchema.optional(),
	/** A ref shown by an earlier ui_snapshot: read only that region or control. */
	root: z.string().min(1).optional(),
	/** With root: skip this many of the region's children (the next page of a long region). */
	offset: z.number().int().min(0).max(1_000_000).optional(),
	/** Only controls whose text contains this, with the elements above them. */
	query: z.string().min(1).max(200).optional(),
	/** Only controls of this role (comma-separated for several), with the elements above them. */
	role: z.string().min(1).max(120).optional(),
	/** Show the whole tree even where the window was read before (the default shows what changed). */
	full: z.boolean().optional(),
})
const WAIT_FOR_CONDITIONS = [
	'element_appears',
	'element_gone',
	'text_appears',
	'text_gone',
	'window_appears',
	'window_closed',
] as const
const waitForSchema = z.object({
	type: z.literal('wait_for'),
	until: z.enum(WAIT_FOR_CONDITIONS),
	/** A control's name, a text, or a window title: matched as a case-insensitive substring. */
	match: z.string().min(1),
	/** Narrows element_* to controls of this role, such as Button. */
	role: z.string().min(1).optional(),
	window_id: windowIdSchema.optional(),
	timeout_ms: z.number().int().positive().optional(),
})
const uiActSchema = z.object({
	type: z.literal('ui_act'),
	ref: z.string().min(1),
	action: z.enum(UI_ACTIONS),
	value: z.string().optional(),
	/** What this is for, in a few words; only read when the tool has an advisor. */
	intent: z.string().min(1).max(200).optional(),
})
const uiDoSchema = z.object({
	type: z.literal('ui_do'),
	/** The control, in words: "the Save button", "the name field". */
	target: z.string().min(1).max(200),
	action: z.enum(UI_ACTIONS),
	value: z.string().optional(),
	window_id: windowIdSchema.optional(),
})

/** What a batch may carry: everything but the image-returning actions and another batch. */
const batchItemSchema = z.discriminatedUnion('type', [
	cursorPositionSchema,
	mouseMoveSchema,
	mouseClickSchema,
	mouseDragSchema,
	scrollSchema,
	typeTextSchema,
	keySchema,
	waitSchema,
	listWindowsSchema,
	focusWindowSchema,
	uiActSchema,
	uiDoSchema,
])

/** The actions that read a place or a window off the latest screenshot. */
const NEEDS_FRAME: ReadonlySet<string> = new Set([
	'cursor_position',
	'mouse_move',
	'mouse_click',
	'mouse_drag',
	'scroll',
	'type_text',
	'key',
])

const withFrame = { screenshot_id: screenshotIdSchema }

const actionSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('screenshot'),
		window_id: windowIdSchema.optional(),
	}),
	z.object({ type: z.literal('zoom'), region: regionSchema, ...withFrame }),
	cursorPositionSchema.extend(withFrame),
	mouseMoveSchema.extend(withFrame),
	mouseClickSchema.extend(withFrame),
	mouseDragSchema.extend(withFrame),
	scrollSchema.extend(withFrame),
	typeTextSchema.extend(withFrame),
	keySchema.extend(withFrame),
	waitSchema.extend(withFrame),
	listWindowsSchema.extend(withFrame),
	focusWindowSchema.extend(withFrame),
	uiSnapshotSchema,
	waitForSchema,
	uiActSchema.extend(withFrame),
	uiDoSchema.extend(withFrame),
	z.object({
		type: z.literal('batch'),
		actions: z.array(batchItemSchema).min(1),
		...withFrame,
	}),
])

/**
 * The tool's input, inferred from its schema: one action, or
 * `{ type: 'batch', actions: [...] }`.
 *
 * Exported because `createComputerUseTool` returns a `ToolDefinition<ActionInput>` (a `ComputerUseTool`)
 * and a consumer typing that variable, or writing a wrapper around it, had no
 * name for the parameter — the type was module-private while the function
 * carrying it was public.
 */
export type ActionInput = z.infer<typeof actionSchema>
type BatchItem = z.infer<typeof batchItemSchema>
type ToolActionType = ActionInput['type']

const HOST_ACTIONS: readonly ComputerUseAction['type'][] = [
	'screenshot',
	'cursor_position',
	'mouse_move',
	'mouse_click',
	'mouse_drag',
	'scroll',
	'type_text',
	'key',
]

const ALL_ACTIONS: readonly ToolActionType[] = [
	'screenshot',
	'zoom',
	'cursor_position',
	'mouse_move',
	'mouse_click',
	'mouse_drag',
	'scroll',
	'type_text',
	'key',
	'wait',
	'list_windows',
	'focus_window',
	'ui_snapshot',
	'wait_for',
	'ui_act',
	'ui_do',
	'batch',
]

/** Observations: they change nothing on the desktop. */
const READ_ONLY_ACTIONS = new Set<string>([
	'screenshot',
	'zoom',
	'cursor_position',
	'wait',
	'list_windows',
	'ui_snapshot',
	'wait_for',
])

const DESTRUCTIVE_ACTIONS = new Set<string>([
	'mouse_click',
	'mouse_drag',
	'type_text',
	'key',
	'scroll',
	'ui_act',
	'ui_do',
])

/** Observations that show the model what is on the screen, on their own. */
const SCREEN_OBSERVATIONS = new Set<string>([
	'screenshot',
	'zoom',
	'list_windows',
	'ui_snapshot',
	'wait_for',
])

/**
 * Terminal applications, by the process name a host reports in
 * `WindowInfo.app` (on Windows without `.exe`). Keys are not typed into these.
 */
const TERMINAL_APPS =
	/^(WindowsTerminal|OpenConsole|conhost|cmd|powershell|pwsh|wsl|mintty|wezterm(-gui)?|alacritty|Hyper|Tabby|kitty|ConEmu(64)?|putty|Terminal|iTerm2?|gnome-terminal(-server)?|konsole|xterm|xfce4-terminal|tilix|terminator|foot|ghostty|Warp)$/i

/**
 * Browser windows, by the process name a host reports in `WindowInfo.app` (on
 * Windows without `.exe`). The tool only looks at these: a page is worked
 * through the browser tool.
 */
const BROWSER_APPS =
	/^(chrome|google-chrome(-stable|-beta|-unstable|-canary|-dev)?|chromium(-browser)?|msedge|microsoft-edge(-stable|-beta|-dev)?|firefox(-esr|-bin)?|brave(-browser)?|opera|vivaldi(-stable)?|arc-browser|safari|librewolf|waterfox|zen-browser|navigator|tor browser|iexplore|duckduckgo|yandex-?browser|thorium)$/i

/**
 * Editors and development environments, by process name. Like a terminal,
 * the tool may click in these but does not type or press keys in them: the
 * shell and the edit tools do that work without a screen.
 */
const IDE_APPS =
	/^(code(-insiders|-oss)?|visual-studio-code(-insiders)?|intellij-idea(-ce)?|cursor|windsurf|zed|devenv|idea(64)?|pycharm(64)?|webstorm(64)?|goland(64)?|clion(64)?|rider(64)?|phpstorm(64)?|rubymine(64)?|datagrip(64)?|studio64|android-studio|jetbrains-[a-z-]+|sublime_text|subl|atom-editor|eclipse|netbeans(64)?|xcode|nova-editor|vscodium|codium|kate|gedit|vim|gvim|nvim-qt|emacs|lapce|jetbrains-fleet)$/i

/** How far the tool works in an application: only looks, looks and clicks, or everything. */
export type AppTier = 'view' | 'click' | 'full'

/** The tier of an application by the name a host reports for its window. */
export function appTier(app: string): AppTier {
	// Arc's macOS display name is the bare word; as a lower-case process name it is too generic.
	if (appIs(BROWSER_APPS, app) || app.trim() === 'Arc') return 'view'
	if (appIs(TERMINAL_APPS, app) || appIs(IDE_APPS, app)) return 'click'
	return 'full'
}

/**
 * Whether an application name matches a family pattern. Hosts name a window's
 * application differently: a process name on Windows and Linux (`msedge`,
 * `sublime_text`), the display name on macOS (`Microsoft Edge`, `Sublime Text`).
 * The name is tried as given and with its spaces joined by `-` and by `_`.
 */
function appIs(pattern: RegExp, app: string): boolean {
	const name = app
		.trim()
		.replace(/\.exe$/i, '')
		.replace(/^.*[\\/]/, '')
	return (
		pattern.test(name) ||
		pattern.test(name.replace(/\s+/g, '-')) ||
		pattern.test(name.replace(/\s+/g, '_'))
	)
}

/** Keys that only move a page: allowed in a view-only application. */
const SCROLL_KEYS = /^(page_?up|page_?down|home|end|arrow_?(up|down|left|right)|up|down|space)$/i

function onlyScrollKeys(keys: unknown): boolean {
	if (typeof keys !== 'string') return false
	const parts = keys.split(/[\s+]+/).filter(Boolean)
	return parts.length > 0 && parts.every((part) => SCROLL_KEYS.test(part))
}

/** Actions that type: refused in a click-only application. */
const TYPING_ACTIONS = new Set<string>(['type_text', 'key'])
/** Actions that press or drive a control: refused in a view-only application too. */
const POINTING_ACTIONS = new Set<string>(['mouse_click', 'mouse_drag', 'ui_act', 'ui_do'])

/** Actions a batch cannot carry: the ones that return an image or a tree, and batch itself. */
const OUTSIDE_BATCH = new Set<string>(['screenshot', 'zoom', 'ui_snapshot', 'wait_for', 'batch'])

/** A single action's whole result when it only acted: `<label>: done`, then its screenshot. */
const ACKNOWLEDGEMENT =
	/^[^\n]*: (done(, verified[^\n]*)?|sent, not confirmed)(\nScreenshot s\d+ \(\d+x\d+\)\.)?$/

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function batchActions(input: unknown): readonly unknown[] | null {
	if (!isRecord(input) || input.type !== 'batch') return null
	return Array.isArray(input.actions) ? input.actions : []
}

/** Read-only when every action is: a batch with one click in it is not. Unknown shapes are not. */
function isReadOnlyInput(input: unknown): boolean {
	const actions = batchActions(input)
	if (actions)
		return (
			actions.length > 0 &&
			actions.every((item) => isRecord(item) && READ_ONLY_ACTIONS.has(String(item.type)))
		)
	return isRecord(input) && READ_ONLY_ACTIONS.has(String(input.type))
}

function isDestructiveInput(input: unknown): boolean {
	const actions = batchActions(input)
	if (actions)
		return actions.some((item) => !isRecord(item) || DESTRUCTIVE_ACTIONS.has(String(item.type)))
	return isRecord(input) && DESTRUCTIVE_ACTIONS.has(String(input.type))
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

function requiredCapability(type: string): keyof ComputerUseCapabilities | null {
	switch (type) {
		case 'screenshot':
		case 'zoom':
		case 'wait':
			return 'screenshot'
		case 'cursor_position':
			return 'cursorPosition'
		case 'mouse_move':
		case 'mouse_click':
		case 'mouse_drag':
		case 'scroll':
			return 'mouse'
		case 'type_text':
		case 'key':
			return 'keyboard'
		case 'list_windows':
		case 'focus_window':
			return 'windows'
		case 'ui_snapshot':
		case 'wait_for':
		case 'ui_act':
		case 'ui_do':
			return 'uiTree'
		default:
			return null
	}
}

function hostActionAvailable(
	caps: ComputerUseCapabilities,
	action: ComputerUseAction['type'],
): boolean {
	const required = requiredCapability(action)
	return (
		(required === null || caps[required] === true) &&
		(caps.supportedActions === undefined || caps.supportedActions.includes(action)) &&
		(action !== 'mouse_click' || caps.mouseClickButtons?.length !== 0) &&
		(action !== 'mouse_drag' || caps.mouseDragButtons?.length !== 0)
	)
}

function windowCaptureAvailable(host: ComputerUseHost, caps: ComputerUseCapabilities): boolean {
	return (
		caps.windowCapture === true &&
		typeof host.captureWindow === 'function' &&
		typeof host.executeWindow === 'function'
	)
}

function availableActions(
	host: ComputerUseHost,
	caps: ComputerUseCapabilities,
	advisor?: ComputerUseAdvisor,
): ToolActionType[] {
	const displayScreenshot = hostActionAvailable(caps, 'screenshot')
	const window = windowCaptureAvailable(host, caps)
	const screenshot = displayScreenshot || window
	const windows =
		caps.windows === true &&
		typeof host.listWindows === 'function' &&
		typeof host.focusWindow === 'function'
	const uiTree =
		caps.uiTree === true &&
		typeof host.uiSnapshot === 'function' &&
		typeof host.uiAct === 'function'
	const available = ALL_ACTIONS.filter((action) => {
		switch (action) {
			case 'screenshot':
				return screenshot
			case 'zoom':
			case 'wait':
				return screenshot
			case 'mouse_click':
				return hostActionAvailable(caps, action) || (window && caps.mouseClickButtons?.length !== 0)
			case 'mouse_drag':
				return hostActionAvailable(caps, action) || (window && caps.mouseDragButtons?.length !== 0)
			case 'type_text':
			case 'key':
				return hostActionAvailable(caps, action) || window
			case 'scroll':
				return hostActionAvailable(caps, action) || (window && caps.windowScroll !== false)
			case 'list_windows':
			case 'focus_window':
				return windows
			case 'ui_snapshot':
			case 'wait_for':
			case 'ui_act':
				return uiTree
			case 'ui_do':
				return uiTree && advisor?.acts === true
			case 'batch':
				return false
			default:
				return hostActionAvailable(caps, action)
		}
	})
	if (available.some((action) => !OUTSIDE_BATCH.has(action))) available.push('batch')
	return available
}

function unavailableHostActions(host: ComputerUseHost, caps: ComputerUseCapabilities): string[] {
	const unavailable: string[] = []
	const window = windowCaptureAvailable(host, caps)
	if (!caps.screenshot) unavailable.push(window ? 'display screenshot' : 'screenshot')
	if (!caps.cursorPosition) unavailable.push('cursor_position')
	if (!caps.mouse) unavailable.push(window ? 'display mouse' : 'mouse')
	if (!caps.keyboard) unavailable.push(window ? 'display keyboard' : 'keyboard')
	if (caps.supportedActions) {
		const available = new Set(availableActions(host, caps))
		for (const action of HOST_ACTIONS) {
			if (!available.has(action) && !unavailable.includes(action)) unavailable.push(action)
		}
	}
	return unavailable
}

// ---------------------------------------------------------------------------
// Model-facing description and schema
// ---------------------------------------------------------------------------

function buildDescription(
	host: ComputerUseHost,
	caps: ComputerUseCapabilities,
	settings: ResolvedSettings,
	advisor?: ComputerUseAdvisor,
	browser: BrowserWindowsSetting = 'look',
): string {
	const available = availableActions(host, caps, advisor)
	const unavailable = unavailableHostActions(host, caps)
	const intro = hostActionAvailable(caps, 'screenshot')
		? `Controls the user's desktop on a ${caps.displayServer} host: screenshots, mouse and keyboard, for GUI tasks.`
		: windowCaptureAvailable(host, caps)
			? `Controls named windows on a ${caps.displayServer} host: window screenshots, mouse and keyboard, for GUI tasks.`
			: available.length > 0
				? `Offers the available computer controls on a ${caps.displayServer} host.`
				: `Computer control is unavailable on this ${caps.displayServer} host; this tool reports the limitation.`
	const lines = [intro, `Available actions: ${available.join('; ') || 'none'}.`]
	if (available.length > 0)
		lines.push(
			'When the person asks you to use an application on the screen ("open the text editor and type …", "click …"), do it here, on the screen, so they watch it happen (start the program from the shell if it is not open, then work in its window with the actions below): a script that writes the file or runs the program is a different way of getting the result, and is fine only when the result is all they asked for. Say in your reply which way you did the work, and never say you typed or clicked in an application when you wrote a file or ran a command instead.',
		)
	if (unavailable.length > 0) {
		lines.push(
			caps.unavailableReason
				? `Unavailable on this host: ${unavailable.join(', ')} — ${caps.unavailableReason} Do not retry; tell the user.`
				: `Unavailable on this host: ${unavailable.join(', ')}.`,
		)
	}
	if (available.includes('ui_act'))
		lines.push(
			`ui_act {ref, action, value} acts on one control: ${UI_ACTIONS.join(', ')}. Use invoke to press a button or open a menu item, and set_value to replace a field's text with value.`,
		)
	if (available.includes('ui_do'))
		lines.push(
			'ui_do {target, action, value, window_id} acts on a control named in words ("the Save button") among those the latest ui_snapshot showed. A unique exact name is chosen locally. When there is no unique match, a second model ranks the controls. The tool says which control it acted on. When it is not sure it acts on nothing and lists the closest controls: then use ui_act on one of their refs. Use ui_act with a ref whenever you already have one.',
		)
	if (!available.includes('screenshot')) return finish(lines, caps, available)
	if (available.includes('ui_snapshot'))
		lines.push(
			"Work from the window's controls first: list_windows, then ui_snapshot {window_id}, then ui_act on a ref. This reaches a window that is behind others, does not move the user's pointer or take their screen, and does not depend on coordinates. Confirm an action by the result it reports (a control read back), by wait_for, or by a window screenshot. Click coordinates only in a window whose tree has no usable controls; a first coordinate click in a window that has a tree comes with a reminder.",
		)
	lines.push(
		'Coordinates: every x/y you send is a pixel of the most recent screenshot this tool returned — origin at its top-left, x to the right, y down — never a screen pixel. Each screenshot states its id and size (for example "s3: 1456x819"); stay inside it. Display screenshots map onto the display. To aim at an earlier display screenshot, pass its id as screenshot_id.',
		'Click coordinates need a screenshot to refer to; any action that changes something already returns one, so take one yourself only when none has been shown yet.',
		`Look at the screen before you say what state an application is in. ${browser === 'look' ? "Never click links with computer use: a page is the browser tool's." : 'Prefer the browser tool for a page; click in a browser window with computer use only where the browser rule allows it.'} Prefer a connected tool or a command line to the screen when one does the job.`,
	)
	if (settings.screenshotAfterActions)
		lines.push(
			`After any action that changes something, the tool itself waits for the window to stop changing (at most ${settings.settleMs} ms) and then returns the result — do not add a wait or call screenshot after acting.`,
		)
	lines.push(
		`zoom returns a closer, sharper view of region {x, y, width, height} of the screenshot; your coordinates still refer to the screenshot, not to the zoomed image. It is for reading small text that ${available.includes('ui_snapshot') ? "the window's controls do not name" : 'the screenshot shows too small'}, not a step to take before acting: act on what you can already see.`,
		`wait pauses for ms milliseconds (at most ${settings.maxWaitMs} per call, a batch's waits together) and then shows the screen.${available.includes('wait_for') ? ' Prefer wait_for to a fixed wait whenever you know what you are waiting for.' : ''}`,
	)
	if (available.includes('batch'))
		lines.push(
			`batch: {"type":"batch","actions":[...]} runs up to ${settings.maxBatchActions} actions in order, stops at the first one that fails (a ref that cannot be found or is ambiguous included, so nothing after it runs), and ends with what changed in the window's controls when you have read that window, or else one screenshot. The tool settles after each action, so a batch needs no wait between steps. Every call costs a model round trip of several seconds, so put the steps you can already predict into one batch (click a field, type, press ENTER) rather than one call each — but end the batch at any step that should bring up a new window, and look before typing into it. A batch cannot contain screenshot${available.includes('ui_snapshot') ? ', zoom or ui_snapshot' : ' or zoom'}.`,
		)
	if (
		caps.displayServer === 'win32' &&
		available.includes('key') &&
		available.includes('type_text')
	)
		lines.push(
			'To start a Windows program, a shell command (Start-Process <program>, or cmd.exe /c start <program>) is surest when you have a shell tool. The Start menu searches by display names in the system language, and ENTER on a name it does not find opens a web search in the browser.',
		)
	if (available.includes('list_windows'))
		lines.push(
			'list_windows names the open windows with their ids; focus_window brings one to the front.',
		)
	if (windowCaptureAvailable(host, caps))
		lines.push(
			`When the user names an application or window, ${available.includes('list_windows') ? 'use list_windows then screenshot {window_id}' : 'use screenshot {window_id} with a host-provided window id'} to capture pixels for that window. Its x/y are pixels of that window image; clicks, drags, typing and keys target that window. Window pointer input is sent in the background first. If a click or drag is refused, inspect a fresh image before any other action; where the host can use the screen it may repeat a refused click once on the screen, and the result says so. ${caps.windowScroll === false ? `Window pixel scrolling is unavailable on this host; ${hostActionAvailable(caps, 'screenshot') ? 'deliberately take a display screenshot for display scrolling' : 'scroll by another means'}. ` : ''}Foreground text may briefly bring the verified window to the front: the host waits until the user has been still for a moment, puts their window back afterwards, and reports it as not delivered (safe to try again later) when the screen stays busy. ${host.beginTurn ? 'A result that says the user pressed Escape means stop: end your turn and say what is left undone. ' : ''}${browserWindowsGuidance(browser)} A stale or moved window is refused; take a fresh window screenshot. ${hostActionAvailable(caps, 'screenshot') ? 'Plain screenshot still shows the display. ' : 'screenshot requires window_id on this host. '}Browser permission bubbles outside the window may be absent. If the window image is blank or shows another window, do not click it; focus the target and capture it again.`,
		)
	if (available.includes('ui_snapshot'))
		lines.push(
			`ui_snapshot {window_id} reads a window's controls (its accessibility tree) as text, each control you can act on with a ref such as e12; without window_id it reads the window in front. A large window comes back as an outline: a region ends with "(+N more inside)" and has a ref; ui_snapshot {root: <that ref>} reads that region alone (a long one in pages: offset) and keeps every other ref usable, and ui_snapshot {query: <text>} lists only the controls whose text matches, and ui_snapshot {role: "Button"} only those of that type (both keep the elements above them). A window you have read before comes back as what changed since (+ added, ~ changed, - gone, or "no change"), with every earlier ref still usable; ui_snapshot {full: true} lists the whole tree. The result ends with the focused control and any selected text. A window screenshot of a window not yet read comes with its controls. A batch of ui_act steps (for example pressing several buttons) runs in one call. A ref names its control and stays usable after later snapshots and after you act: the control is found again by its id, its place and its name before anything is sent. If it cannot be found the step fails with STALE_REF, and if several controls fit it fails with AMBIGUOUS_TARGET; in both nothing was sent, so take a ui_snapshot and choose again.`,
			'Each ui_act says what is known. "done, verified" means the control was read back and matches. "sent, not confirmed" means the input went out and nothing could check it: look (ui_snapshot, or a window screenshot) before repeating it, because repeating can act twice. A failure that says "not delivered" means nothing reached the control, so trying again, or another way, is safe. set_value on a control that does not take the value fails with that reason instead of being typed in; select on a list row selects it without opening it (invoke opens it).',
			...(available.includes('wait_for')
				? [
						`wait_for {until, match, window_id, timeout_ms} looks for an element (element_appears, element_gone; role narrows it), a text (text_appears, text_gone) or a window (window_appears, window_closed) and returns the window's controls as soon as it holds (at most ${settings.maxWaitMs} ms). Use it after an action that opens a dialog or loads a page, instead of a fixed wait. It is its own call, not part of a batch.`,
					]
				: []),
			'For a web page, prefer the browser tool when one is available; a page control that needs real focus (a drop-down list) may not take background input.',
		)
	lines.push(
		windowCaptureAvailable(host, caps)
			? 'After a display screenshot, typing and keys go to whichever window has focus: confirm on that screenshot that the right window is in front before type_text or key. After a named-window screenshot, input targets the captured window.'
			: 'Typing and keys go to whichever window has focus: confirm on a screenshot that the right window is in front before type_text or key.',
	)
	if (available.includes('list_windows'))
		lines.push(
			'type_text and key are refused while a terminal window is in front — usually the one running this agent, or the user’s own; bring the window you mean to the front first (focus_window, or click it).',
		)
	return finish(lines, caps, available)
}

/** How many clicks in a row one mouse_click may make on this host. */
function maxClickCount(caps: ComputerUseCapabilities): 1 | 2 | 3 {
	return caps.maxClickCount ?? 1
}

function finish(
	lines: string[],
	caps: ComputerUseCapabilities,
	available: readonly string[],
): string {
	if (caps.mouseClickButtons && available.includes('mouse_click'))
		lines.push(`Click buttons: ${caps.mouseClickButtons.join(', ') || 'none'}.`)
	if (maxClickCount(caps) > 1 && available.includes('mouse_click'))
		lines.push(
			`Click count: mouse_click takes count up to ${maxClickCount(caps)} (2 is a double-click, 3 a triple-click), with the left button only; 1 when omitted.`,
		)
	if (caps.mouseDragButtons && available.includes('mouse_drag'))
		lines.push(`Drag buttons: ${caps.mouseDragButtons.join(', ') || 'none'}.`)
	return lines.join(' ')
}

/**
 * The provider-facing shape is deliberately flat.
 *
 * The runtime schema above is the authoritative contract: it knows which
 * fields each action requires. Rendering that discriminated union produces a
 * root `anyOf`, however, and some custom-tool wires reject root combinators
 * even when every branch is an object. A model can still see every field and
 * every action here; incomplete combinations are rejected by `actionSchema`
 * before the host is called, with the recovery hint below.
 */
function pointModelSchema(description?: string): Record<string, unknown> {
	return {
		type: 'object',
		...(description ? { description } : {}),
		properties: {
			x: {
				type: 'integer',
				description: 'Horizontal pixel coordinate, from the left edge.',
			},
			y: {
				type: 'integer',
				description: 'Vertical pixel coordinate, from the top edge.',
			},
		},
		required: ['x', 'y'],
		additionalProperties: false,
	}
}

const ACTION_REQUIREMENTS: Readonly<Record<ToolActionType, string>> = {
	screenshot: 'screenshot needs no other fields',
	zoom: 'zoom needs region',
	cursor_position: 'cursor_position needs no other fields',
	mouse_move: 'mouse_move needs to',
	mouse_click: 'mouse_click needs at (button defaults to left)',
	mouse_drag: 'mouse_drag needs from and to (button defaults to left)',
	scroll: 'scroll needs at, direction, and amount',
	type_text: 'type_text needs text; delivery_mode is optional on a window screenshot',
	key: 'key needs keys; delivery_mode is optional on a window screenshot',
	wait: 'wait needs ms',
	list_windows: 'list_windows needs no other fields',
	focus_window: 'focus_window needs window_id',
	ui_snapshot:
		'ui_snapshot takes an optional window_id, root (a ref to open), query (text to find), role (a control type to list) and full (the whole tree instead of what changed)',
	wait_for: 'wait_for needs until and match; role, window_id and timeout_ms are optional',
	ui_act: 'ui_act needs ref and action, and value for set_value',
	ui_do: 'ui_do needs target (the control, in words) and action, and value for set_value',
	batch: 'batch needs actions',
}

function actionRequirement(
	action: ToolActionType,
	host: ComputerUseHost,
	caps: ComputerUseCapabilities,
): string {
	return action === 'screenshot' && windowCaptureAvailable(host, caps)
		? `screenshot ${hostActionAvailable(caps, 'screenshot') ? 'takes an optional' : 'requires'} window_id to capture pixels for that window`
		: ACTION_REQUIREMENTS[action]
}

function hostModelSchema(
	host: ComputerUseHost,
	caps: ComputerUseCapabilities,
	settings: ResolvedSettings,
	advisor?: ComputerUseAdvisor,
): Record<string, unknown> {
	// An unavailable host remains a diagnostic tool. Avoid invalid empty enums
	// on provider wires; every execution is still refused before host access.
	const offered = availableActions(host, caps, advisor)
	const actions = offered.length > 0 ? offered : ALL_ACTIONS.filter((a) => a !== 'batch')
	const items = actions.filter((action) => !OUTSIDE_BATCH.has(action))
	const buttons = new Set<string>()
	if (actions.includes('mouse_click'))
		for (const button of caps.mouseClickButtons ?? ['left', 'right', 'middle']) buttons.add(button)
	if (actions.includes('mouse_drag'))
		for (const button of caps.mouseDragButtons ?? ['left', 'right', 'middle']) buttons.add(button)
	const buttonEnum = buttons.size > 0 ? [...buttons] : ['left', 'right', 'middle']

	const fieldSchemas = (forItems: boolean): Record<string, unknown> => {
		const present = forItems ? items : actions
		const fields: Record<string, unknown> = {
			to: pointModelSchema(
				'Destination point: where mouse_move moves the cursor to, or where mouse_drag releases.',
			),
			at: pointModelSchema('Point the action happens at: where to click, or where to scroll.'),
			from: pointModelSchema('Drag start point, for mouse_drag.'),
			button: {
				type: 'string',
				enum: buttonEnum,
				description: 'Mouse button; left when omitted.',
			},
			...(actions.includes('mouse_click') && maxClickCount(caps) > 1
				? {
						count: {
							type: 'integer',
							minimum: 1,
							maximum: maxClickCount(caps),
							description:
								'For mouse_click: how many clicks in a row at the point (2 is a double-click, 3 a triple-click); left button only; 1 when omitted.',
						},
					}
				: {}),
			direction: {
				type: 'string',
				enum: ['up', 'down', 'left', 'right'],
				description: 'Which way to scroll.',
			},
			amount: {
				type: 'integer',
				description: 'Positive integer scroll distance.',
			},
			text: { type: 'string', description: 'Literal text to type.' },
			keys: {
				type: 'string',
				description: 'Key or key chord to press, for example ENTER or CTRL+R.',
			},
			...(windowCaptureAvailable(host, caps)
				? {
						delivery_mode: {
							type: 'string',
							enum: ['background', 'foreground'],
							description:
								'For type_text or key on a window screenshot only. Foreground may briefly bring that verified window forward when background input is unavailable. Background is the default.',
						},
					}
				: {}),
			ms: {
				type: 'integer',
				description: `Milliseconds to wait, 0 to ${settings.maxWaitMs}.`,
			},
		}
		if (
			present.includes('focus_window') ||
			(!forItems &&
				(present.includes('ui_snapshot') ||
					present.includes('wait_for') ||
					(present.includes('screenshot') && windowCaptureAvailable(host, caps))))
		)
			fields.window_id = {
				type: 'string',
				description: 'A window id from list_windows or supplied by the host.',
			}
		if (!forItems && present.includes('ui_snapshot')) {
			fields.root = {
				type: 'string',
				description:
					'For ui_snapshot: a ref of a region the last outline marked "(+N more inside)". Reads only that region; other refs stay usable.',
			}
			fields.offset = {
				type: 'integer',
				description:
					'For ui_snapshot with root: where to start in a long region, as the previous page reported ("next page: offset N").',
			}
			fields.query = {
				type: 'string',
				description:
					'For ui_snapshot: list only the controls whose text contains this (case-insensitive), with the elements above them.',
			}
			fields.role = {
				type: 'string',
				description:
					'For ui_snapshot: list only controls of this role, such as Button or Edit (comma-separated for several), with the elements above them. Combines with query.',
			}
			fields.full = {
				type: 'boolean',
				description:
					'For ui_snapshot: true shows the whole tree. By default a window read before shows only what changed since that read.',
			}
		}
		if (!forItems && present.includes('wait_for')) {
			fields.until = {
				type: 'string',
				enum: [...WAIT_FOR_CONDITIONS],
				description:
					"For wait_for: what to wait for. element_* and text_* read the window's controls; window_* read the window list.",
			}
			fields.match = {
				type: 'string',
				description:
					'For wait_for: the control name, text or window title to look for (case-insensitive, part of it is enough).',
			}
			fields.role = {
				type: 'string',
				description: 'For wait_for element_*: only controls of this role, such as Button or Edit.',
			}
			fields.timeout_ms = {
				type: 'integer',
				description: `For wait_for: how long to keep looking, at most ${settings.maxWaitMs}. Default ${Math.min(10_000, settings.maxWaitMs)}.`,
			}
		}
		if (present.includes('ui_act')) {
			fields.ref = {
				type: 'string',
				description: 'A ref shown by a ui_snapshot, such as e12.',
			}
			fields.action = {
				type: 'string',
				enum: [...UI_ACTIONS],
				description: 'What ui_act does to the control.',
			}
			fields.value = {
				type: 'string',
				description: 'The text set_value puts in the control.',
			}
			if (advisor)
				fields.intent = {
					type: 'string',
					description:
						'For ui_act: what this is for, in a few words ("save the file"). Optional; it only helps check the choice.',
				}
		}
		if (present.includes('ui_do')) {
			fields.target = {
				type: 'string',
				description:
					'For ui_do: the control in words, such as "the Save button" or "the name field". The tool picks the control from the latest ui_snapshot.',
			}
			if (!present.includes('ui_act')) {
				fields.action = {
					type: 'string',
					enum: [...UI_ACTIONS],
					description: 'What ui_do does to the control.',
				}
				fields.value = {
					type: 'string',
					description: 'The text set_value puts in the control.',
				}
			}
		}
		if (!forItems && present.includes('zoom'))
			fields.region = {
				type: 'object',
				description: 'Area of the screenshot to zoom into, in its pixels.',
				properties: {
					x: {
						type: 'integer',
						description: 'Left edge of the region, in screenshot pixels.',
					},
					y: {
						type: 'integer',
						description: 'Top edge of the region, in screenshot pixels.',
					},
					width: {
						type: 'integer',
						description: 'Width of the region, in screenshot pixels.',
					},
					height: {
						type: 'integer',
						description: 'Height of the region, in screenshot pixels.',
					},
				},
				required: ['x', 'y', 'width', 'height'],
				additionalProperties: false,
			}
		return fields
	}

	const properties: Record<string, unknown> = {
		type: {
			type: 'string',
			enum: actions,
			description: `Desktop action. ${actions.map((action) => actionRequirement(action, host, caps)).join('; ')}.`,
		},
		...fieldSchemas(false),
	}
	if (actions.includes('batch'))
		properties.actions = {
			type: 'array',
			minItems: 1,
			maxItems: settings.maxBatchActions,
			description: `For type batch: up to ${settings.maxBatchActions} actions run in order (no screenshot, zoom, ui_snapshot or batch inside).`,
			items: {
				type: 'object',
				properties: {
					type: {
						type: 'string',
						enum: items,
						description: 'This batched action.',
					},
					...fieldSchemas(true),
				},
				required: ['type'],
				additionalProperties: false,
			},
		}
	properties.screenshot_id = {
		type: 'string',
		description:
			'Optional id of the screenshot your coordinates were read from, such as s3. Defaults to the latest.',
	}
	return {
		type: 'object',
		properties,
		required: ['type'],
		additionalProperties: false,
	}
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

function pointLabel(point: { readonly x: number; readonly y: number }): string {
	return `(${point.x}, ${point.y})`
}

function deliveryLabel(mode: 'background' | 'foreground' | undefined): string {
	return mode === 'foreground' ? ' in foreground' : ''
}

function quotedText(value: string): string {
	const oneLine = value.replace(/\s+/g, ' ')
	const visible = oneLine.length > 64 ? `${oneLine.slice(0, 63)}…` : oneLine
	return JSON.stringify(visible)
}

function waitLabel(ms: number): string {
	return ms >= 1000 ? `Wait ${Number((ms / 1000).toFixed(1))} s` : `Wait ${ms} ms`
}

/** What a ui_act does, as a verb phrase over the control's description. */
function uiActLabel(
	input: {
		readonly ref: string
		readonly action: UiElementAction
		readonly value?: string
	},
	describe?: (ref: string) => string | undefined,
): string {
	const target = describe?.(input.ref) ?? input.ref
	switch (input.action) {
		case 'invoke':
			return `Press ${target}`
		case 'set_value':
			return `Set ${target} to ${quotedText(input.value ?? '')}`
		case 'toggle':
			return `Toggle ${target}`
		case 'select':
			return `Select ${target}`
		case 'expand':
			return `Expand ${target}`
		case 'collapse':
			return `Collapse ${target}`
		case 'focus':
			return `Focus ${target}`
		case 'scroll_into_view':
			return `Scroll to ${target}`
	}
}

/** What a ui_do does, over the words the model named the control with. */
function uiDoLabel(input: {
	readonly target: string
	readonly action: UiElementAction
	readonly value?: string
}): string {
	const target = quotedText(input.target)
	switch (input.action) {
		case 'invoke':
			return `Press the control for ${target}`
		case 'set_value':
			return `Set the control for ${target} to ${quotedText(input.value ?? '')}`
		case 'toggle':
			return `Toggle the control for ${target}`
		case 'select':
			return `Select the control for ${target}`
		case 'expand':
			return `Expand the control for ${target}`
		case 'collapse':
			return `Collapse the control for ${target}`
		case 'focus':
			return `Focus the control for ${target}`
		case 'scroll_into_view':
			return `Scroll to the control for ${target}`
	}
}

/**
 * Human activity text for one action; the raw input remains the model-facing
 * record. `describe` names a ui_act ref's control when the tool knows it.
 */
function itemLabel(
	input: BatchItem | ActionInput,
	describe?: (ref: string) => string | undefined,
): string {
	switch (input.type) {
		case 'screenshot':
			return input.window_id ? `Capture window ${input.window_id}` : 'Capture screenshot'
		case 'zoom':
			return `Zoom into ${input.region.width}x${input.region.height} at ${pointLabel(input.region)}`
		case 'cursor_position':
			return 'Read cursor position'
		case 'mouse_move':
			return `Move pointer to ${pointLabel(input.to)}`
		case 'mouse_click':
			return `${
				input.count === 2 ? 'Double-click' : input.count === 3 ? 'Triple-click' : 'Click'
			} ${input.button} at ${pointLabel(input.at)}`
		case 'mouse_drag':
			return `Drag ${input.button} from ${pointLabel(input.from)} to ${pointLabel(input.to)}`
		case 'scroll':
			return `Scroll ${input.direction} ${input.amount} at ${pointLabel(input.at)}`
		case 'type_text':
			return `Type ${quotedText(input.text)}${deliveryLabel(input.delivery_mode)}`
		case 'key':
			return `Press ${input.keys}${deliveryLabel(input.delivery_mode)}`
		case 'wait':
			return waitLabel(input.ms)
		case 'list_windows':
			return 'List windows'
		case 'focus_window':
			return `Focus window ${input.window_id}`
		case 'ui_snapshot':
			if (input.root)
				return `Open region ${input.root}${input.window_id ? ` of window ${input.window_id}` : ''}`
			return input.window_id
				? `Read the controls of window ${input.window_id}`
				: 'Read the controls of the front window'
		case 'wait_for':
			return `Wait until ${input.until.replace('_', ' ')} ${quotedText(input.match)}`
		case 'ui_act':
			return uiActLabel(input, describe)
		case 'ui_do':
			return uiDoLabel(input)
		case 'batch':
			return batchLabel(input.actions, describe)
	}
}

function batchLabel(
	actions: readonly BatchItem[],
	describe?: (ref: string) => string | undefined,
): string {
	const parts = actions.map((item) => itemLabel(item, describe))
	const head = `${actions.length} desktop action${actions.length === 1 ? '' : 's'}`
	const joined = parts.join(' · ')
	return joined.length > 240 ? `${head}: ${joined.slice(0, 239)}…` : `${head}: ${joined}`
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

interface ResolvedSettings {
	readonly limits: () => ScreenshotLimits
	readonly settleMs: number
	readonly screenshotAfterActions: boolean
	readonly maxBatchActions: number
	readonly maxWaitMs: number
}

function resolveSettings(options: ComputerUseToolOptions): ResolvedSettings {
	const count = (value: number | undefined, fallback: number, min: number, name: string) => {
		if (value === undefined) return fallback
		if (!Number.isSafeInteger(value) || value < min)
			throw new RangeError(`createComputerUseTool: ${name} must be an integer ≥ ${min}`)
		return value
	}
	const source = options.screenshotLimits ?? STANDARD_SCREENSHOT_LIMITS
	const check = (limits: ScreenshotLimits): ScreenshotLimits => {
		if (
			!Number.isSafeInteger(limits.maxLongEdge) ||
			!Number.isSafeInteger(limits.maxTiles) ||
			limits.maxLongEdge < 28 ||
			limits.maxTiles < 1
		)
			throw new RangeError(
				'createComputerUseTool: screenshotLimits needs an integer maxLongEdge ≥ 28 and maxTiles ≥ 1',
			)
		return limits
	}
	check(typeof source === 'function' ? source() : source)
	return {
		limits: () => check(typeof source === 'function' ? source() : source),
		settleMs: count(options.settleMs, DEFAULT_SETTLE_MS, 0, 'settleMs'),
		screenshotAfterActions: options.screenshotAfterActions ?? true,
		maxBatchActions: count(
			options.maxBatchActions,
			DEFAULT_MAX_BATCH_ACTIONS,
			1,
			'maxBatchActions',
		),
		maxWaitMs: count(options.maxWaitMs, DEFAULT_MAX_WAIT_MS, 0, 'maxWaitMs'),
	}
}

function isOutcomeUnknown(
	value: unknown,
	action: ComputerUseAction['type'],
): value is ComputerUseOutcomeUnknown {
	if (typeof value !== 'object' || value === null) return false
	const candidate = value as Partial<ComputerUseOutcomeUnknown>
	return (
		candidate.code === 'computer_use_outcome_unknown' &&
		candidate.action === action &&
		candidate.outcome === 'unknown' &&
		candidate.retrySafety === 'unsafe' &&
		typeof candidate.timedOut === 'boolean' &&
		typeof candidate.exitCode === 'number' &&
		Number.isInteger(candidate.exitCode) &&
		typeof candidate.message === 'string' &&
		candidate.message.length > 0
	)
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

/** Driver IDs are normally short opaque tokens; never put arbitrary host text in tool instructions. */
function visibleWindowId(id: string): string {
	return /^[A-Za-z0-9_.:-]{1,64}$/.test(id) ? id : '[window id]'
}

/** One planned step: validated, coordinates already mapped, ready to run. */
interface PlannedStep {
	readonly item: BatchItem
	readonly label: string
	readonly mutating: boolean
	run(signal: AbortSignal | undefined): Promise<string | StepOutcome>
}

/** What a step that ran says about itself, beyond "done". */
interface StepOutcome {
	readonly observedTree?: WindowInputResult['observedTree']
	readonly note: string
	readonly delivery?: ActionDelivery
	readonly retrySafety?: ActionRetrySafety
	readonly readBack?: {
		readonly expected?: string
		readonly observed?: string
	}
}

type StepRecord =
	| ({ readonly label: string; readonly status: 'done' } & StepOutcome)
	| {
			readonly label: string
			readonly status: 'failed'
			readonly error: string
			readonly unknown?: ComputerUseOutcomeUnknown
			readonly delivery?: ActionDelivery
			readonly retrySafety?: ActionRetrySafety
	  }
	| { readonly label: string; readonly status: 'not run' }

class StepFailure extends Error {
	constructor(
		message: string,
		readonly unknown?: ComputerUseOutcomeUnknown,
		readonly delivery?: ActionDelivery,
		readonly retrySafety?: ActionRetrySafety,
	) {
		super(message)
	}
}

/**
 * A host's verdict on an action, in the words the model reads. "Done" is
 * said only for a delivery the host checked; a call that merely returned is
 * "sent, not confirmed", and one that did not reach its target fails.
 */
function deliveryOutcome(
	verdict: {
		readonly delivery?: ActionDelivery
		readonly retrySafety?: ActionRetrySafety
		readonly detail?: string
		readonly readBack?: {
			readonly expected?: string
			readonly observed?: string
		}
	},
	extra?: string,
): StepOutcome {
	const detail = [verdict.detail, extra].filter((part) => part && part.length > 0).join(' ')
	const base = {
		...(verdict.delivery ? { delivery: verdict.delivery } : {}),
		...(verdict.retrySafety ? { retrySafety: verdict.retrySafety } : {}),
		...(verdict.readBack ? { readBack: verdict.readBack } : {}),
	}
	switch (verdict.delivery) {
		case 'delivered_verified': {
			const observed = verdict.readBack?.observed
			const seen = observed !== undefined ? ` (reads ${quotedText(observed)})` : ''
			return {
				...base,
				note: `done, verified${seen}${detail ? `. ${detail}` : ''}`,
			}
		}
		case 'delivered_unverified':
			// An input the window provably did not react to can be sent again; one nobody could check cannot.
			if (verdict.retrySafety === 'safe' && detail)
				return {
					...base,
					note: `sent, no effect seen. ${detail} It is safe to send it again if it is still needed.`,
				}
			return {
				...base,
				note: detail
					? `sent, not confirmed. ${detail} Do not repeat it before checking.`
					: 'sent, not confirmed',
			}
		default:
			return { ...base, note: detail ? `done (${detail})` : 'done' }
	}
}

/** The failure a verdict that did not take effect becomes. */
function deliveryFailure(verdict: {
	readonly delivery?: ActionDelivery
	readonly retrySafety?: ActionRetrySafety
	readonly detail?: string
}): StepFailure {
	const text = verdict.detail ?? 'the action did not take effect'
	const advice =
		verdict.delivery === 'not_delivered'
			? ' Not delivered: nothing reached the target, so trying again is safe once the cause is dealt with.'
			: verdict.delivery === 'delivered_unverified'
				? ' It may have taken effect: look at the window before repeating it.'
				: ''
	return new StepFailure(`${text}${advice}`, undefined, verdict.delivery, verdict.retrySafety)
}

/** A host's window or display verdict → a step outcome, or the failure it amounts to. */
function hostOutcome(
	verdict:
		| WindowInputResult
		| {
				readonly delivery?: ActionDelivery
				readonly retrySafety?: ActionRetrySafety
				readonly detail?: string
		  }
		| undefined,
): StepOutcome {
	if (!verdict || verdict.delivery === undefined) return { note: 'done' }
	if (verdict.delivery === 'not_delivered') throw deliveryFailure(verdict)
	return deliveryOutcome(verdict)
}

interface Capture {
	readonly frame: ScreenshotFrame
	readonly image: FittedImage
}

/** A control of the latest ui_snapshot: the host's ref and what it was. */
interface UiRef {
	readonly hostRef: string
	readonly element: UiElement
	/** The window the snapshot that showed it was of. */
	readonly windowId: string | undefined
}

/**
 * The `computer_use` tool, with one question a host's review screen can ask
 * of it.
 */
export interface ComputerUseTool extends ToolDefinition<ActionInput> {
	/**
	 * What a `ui_act` ref names in the latest `ui_snapshot` — `Button "Beş"
	 * (e30)` — or undefined for a ref it does not hold. For a host that shows
	 * a person the call before it runs; the words are the application's, so a
	 * host shows them as text and nothing more.
	 *
	 * @experimental Follows the UI-tree surface; see `ComputerUseCapabilities.uiTree`.
	 */
	describeUiRef(ref: string): string | undefined
	/**
	 * The application a call works on, as far as it can be told before the
	 * call runs: the window a window screenshot is bound to, or the window
	 * under a click on the display. Undefined when it cannot be told.
	 */
	appOf(input: unknown): Promise<string | undefined>
	/**
	 * Every application a call works on, in the order it reaches them: a batch
	 * can act in more than one. Empty when it cannot be told.
	 */
	appsOf(input: unknown): Promise<string[]>
	/**
	 * Why a call should be put to a person even where its application was
	 * allowed: it closes, deletes, sends or submits. Undefined for an
	 * ordinary action. A reading of the call's own words, not of the screen.
	 */
	consequence(input: unknown): string | undefined
	/** The browsers a person allowed Namzu to click and type in during this conversation, as named. */
	browserGrants(): string[]
	/** Takes a browser back (by any name the host gives it). Returns whether it was allowed. */
	revokeBrowserGrant(app: string): boolean
	/**
	 * Whether an action in this application would put the browser question to a person: it is a
	 * browser, the setting is `ask`, somebody can be asked, and nobody has allowed it yet. A host
	 * that draws its own application card uses it to ask once, in the browser's words, not twice.
	 */
	browserQuestionPending(app: string): boolean
	/**
	 * Of the applications a call works on, the browsers the engine will put its question about for
	 * THIS call. A call that only looks (a picture, a list of windows) puts no question, so it names
	 * none: its card would grant click-and-type, and a no would refuse a harmless look.
	 */
	browserAsk(input: unknown, apps: readonly string[]): string[]
}

const CONSEQUENTIAL_KEYS =
	/(^|\+)(alt\+f4|ctrl\+q|cmd\+q|super\+q|ctrl\+w|ctrl\+shift\+delete|shift\+delete|ctrl\+enter|cmd\+enter|delete)$/i
const CONSEQUENTIAL_WORDS =
	/(?<!\p{L})(delete|remove|erase|discard|don'?t save|do not save|close|quit|exit|send|submit|pay|purchase|buy|order|sign out|log ?out|empty|format|uninstall|accept|agree|post|publish|confirm|password|passcode|card number|cvv|iban|kaydetme|sil|gönder|kapat|çık|çıkış|satın al|öde)(?!\p{L})/iu

/** Browsers whose process name is not how a person says it. */
const KNOWN_BROWSER_NAMES: Record<string, string> = {
	'brave-browser': 'Brave',
	brave: 'Brave',
	'google-chrome': 'Chrome',
	chrome: 'Chrome',
	msedge: 'Microsoft Edge',
	'microsoft-edge': 'Microsoft Edge',
	firefox: 'Firefox',
}

/** An application as a person reads it: no `.exe`, and a lowercase process name starts with a capital. */
function applicationName(name: string): string {
	const bare = name.trim().replace(/\.exe$/i, '')
	const known = KNOWN_BROWSER_NAMES[bare.toLowerCase()]
	if (known) return known
	return bare && bare === bare.toLowerCase()
		? `${bare.charAt(0).toUpperCase()}${bare.slice(1)}`
		: bare
}

/** A control that takes a secret: a password field, by its state, role or name. */
function isSecretElement(element: UiElement): boolean {
	const states = (element.states ?? []).map((state) => state.toLowerCase())
	if (states.some((state) => state === 'password' || state === 'protected' || state === 'secure'))
		return true
	return /password|passcode|passwort|parola|şifre|sifre/i.test(`${element.role} ${element.name}`)
}

/** Words that make a control's name or an intent one a person should answer for. */
function consequentialWords(text: string | undefined): boolean {
	return text !== undefined && CONSEQUENTIAL_WORDS.test(text)
}

/** Whether a call sends the screen to the provider (see `ToolDefinition.capturesScreen`). */
function capturesScreenInput(input: unknown, screenshotAfterActions: boolean): boolean {
	const items = batchActions(input) ?? [input]
	return items.some((item) => {
		if (!isRecord(item)) return true
		const type = String(item.type)
		if (SCREEN_OBSERVATIONS.has(type)) return true
		if (type === 'cursor_position') return false
		// Everything else is followed by a screenshot unless that is switched off.
		return screenshotAfterActions
	})
}

function safeRole(role: string): string {
	return /^[A-Za-z][\w-]{0,39}$/.test(role) ? role : 'Element'
}

/** Ignore accelerator markers, keeping escaped ampersands and spaced conjunctions. */
function normalizeControlName(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/&&|&(?=\S)/g, (mark) => (mark === '&&' ? '&' : ''))
}

function matchesControlName(target: string, element: UiElement): boolean {
	const name = normalizeControlName(element.name)
	const role = element.role.trim().toLowerCase()
	return (
		name !== '' &&
		[target, target.replace(/^the\s+/, '')].some(
			(words) => words === name || words === `${name} ${role}`,
		)
	)
}

/** `Button "Beş"`: the control's role and name, one line, cut to fit. */
function uiElementText(element: UiElement): string {
	const name = element.name.trim()
	return name.length > 0 ? `${safeRole(element.role)} ${quotedText(name)}` : safeRole(element.role)
}

/**
 * One line of a ui_snapshot: `[e12] Button "Beş" (disabled) [invoke] @(212, 488)`.
 * The ref and position are the tool's; the rest is the application's, and
 * sits inside the untrusted frame.
 */
function uiElementLine(
	element: UiElement,
	ref: string | undefined,
	frame: ScreenshotFrame | undefined,
): string {
	const parts = [`${ref ? `[${ref}] ` : ''}${uiElementText(element)}`]
	if (element.value !== undefined && element.value !== element.name)
		parts.push(`value=${quotedText(element.value)}`)
	const states = (element.states ?? []).filter((state) => /^[a-z_]{1,24}$/.test(state))
	if (states.length > 0) parts.push(`(${states.join(', ')})`)
	if (ref) {
		const actions = (element.actions ?? []).filter((action) =>
			(UI_ACTIONS as readonly string[]).includes(action),
		)
		if (actions.length > 0) parts.push(`[${actions.join(', ')}]`)
		const at =
			frame && !frame.window && element.bounds ? centreOnImage(frame, element.bounds) : undefined
		if (at) parts.push(`@${pointLabel(at)}`)
	}
	return neutralizeEnvelopeDelimiter(parts.join(' '))
}

/** The centre of a virtual-desktop rectangle on a screenshot, or undefined when it is not on its display. */
function centreOnImage(frame: ScreenshotFrame, bounds: Rect): Point | undefined {
	const x = Math.floor(bounds.x + bounds.width / 2) - frame.display.x
	const y = Math.floor(bounds.y + bounds.height / 2) - frame.display.y
	if (x < 0 || y < 0 || x >= frame.display.width || y >= frame.display.height) return undefined
	return toImagePoint(frame, { x, y })
}

/**
 * Factory: given a ComputerUseHost (provided by the consumer — e.g.
 * @namzu/computer-use's SubprocessComputerUseHost), returns the
 * `computer_use` tool.
 *
 * Every screenshot is fitted to the model's image limits and numbered;
 * every coordinate the model sends is a pixel of one of those screenshots and
 * is mapped onto the host's display. Actions that change something return a
 * fresh screenshot after a short settle delay, and `batch` runs several in
 * one call. The description and schema reflect the host's frozen
 * capabilities, and any action targeting an unavailable capability is
 * rejected before the host is touched.
 *
 * @example
 * ```ts
 * import { SubprocessComputerUseHost } from '@namzu/computer-use'
 * import { createComputerUseTool } from '@namzu/sdk'
 *
 * const host = new SubprocessComputerUseHost()
 * await host.initialize?.()
 * registry.register(createComputerUseTool(host))
 * ```
 */
export function createComputerUseTool(
	host: ComputerUseHost,
	options: ComputerUseToolOptions = {},
): ComputerUseTool {
	const settings = resolveSettings(options)
	const caps: ComputerUseCapabilities = options.unavailableReason
		? {
				...host.capabilities,
				screenshot: false,
				mouse: false,
				keyboard: false,
				cursorPosition: false,
				clipboard: false,
				windows: false,
				regionCapture: false,
				uiTree: false,
				windowCapture: false,
				unavailableReason: options.unavailableReason,
			}
		: host.capabilities
	const frames = new ScreenshotFrames()
	const available = new Set<string>(availableActions(host, caps, options.advisor))
	const advisor = options.advisor
	// Browser windows: the setting, and the browsers a person allowed in this conversation. Only the
	// person's answer to `askBrowserWindow` adds one; `ask` with nobody to ask is `look`.
	const readBrowserSetting = (): BrowserWindowsSetting =>
		typeof options.browserWindows === 'function'
			? options.browserWindows()
			: (options.browserWindows ?? 'look')
	const browserSetting: BrowserWindowsSetting = readBrowserSetting()
	const browserGranted = new Map<string, string>()
	const browserDeclined = new Map<string, string>()
	const browserActionsAllowed = (app: string): boolean => {
		const setting = readBrowserSetting()
		if (setting === 'look') browserGranted.clear()
		return setting === 'act' || (setting === 'ask' && browserGranted.has(browserKey(app)))
	}
	// Whether the control in focus in the latest ui_snapshot is a secret field (a password).
	let focusedSecret = false

	// The controls of the latest ui_snapshot, by the ref the model was shown.
	// A ref names a control, not one reading of it: the same host ref keeps the
	// same number in every snapshot, and a number is never reused for another
	// control. Whether the control is still there is the host's answer.
	const uiRefs = new Map<string, UiRef>()
	const uiRefByHost = new Map<string, string>()
	// The refs the latest reading of each window showed, so an advisor is asked about what is there now.
	const shownRefs = new Map<string, Set<string>>()
	// The last whole-window read of each window, for showing only what changed next time.
	const uiSnapshotMemory = new Map<
		string,
		{
			readonly id: string
			readonly entries:
				| readonly {
						readonly hostRef: string | undefined
						readonly text: string
				  }[]
				| undefined
		}
	>()
	let uiSnapshots = 0
	let uiRefCount = 0
	let uiSnapshotWindowId: string | undefined
	let uiSnapshotFrame: ScreenshotFrame | undefined
	// Whether the latest ui_snapshot of a window had controls to act on, and which windows were
	// already pointed at them after a first coordinate click.
	const treeUsable = new Map<string, boolean>()
	const nudgedWindows = new Set<string>()
	const describeUiRef = (ref: string): string | undefined => {
		const entry = uiRefs.get(ref)
		return entry ? `${uiElementText(entry.element)} (${ref})` : undefined
	}
	const label = (input: BatchItem | ActionInput): string => itemLabel(input, describeUiRef)

	/** Controls from a window's latest reading that offer the requested action. */
	function* actionableRefs(windowId: string | undefined, action?: UiElementAction) {
		for (const ref of shownRefs.get(windowKey(windowId)) ?? []) {
			const entry = uiRefs.get(ref)
			const offered = entry?.element.actions
			if (entry && offered?.length && (action === undefined || offered.includes(action)))
				yield { ref, element: entry.element }
		}
	}

	const advisedCandidates = (
		windowId: string | undefined,
		action?: UiElementAction,
	): ComputerUseAdvisorCandidate[] => {
		const out: ComputerUseAdvisorCandidate[] = []
		for (const { ref, element } of actionableRefs(windowId, action)) {
			const text = uiElementText(element)
			out.push({
				ref,
				description: text.length > 80 ? `${text.slice(0, 79)}…` : text,
			})
			if (out.length >= MAX_ADVISED_CANDIDATES) break
		}
		return out
	}

	const exactControlRef = (
		windowId: string | undefined,
		action: UiElementAction,
		target: string,
	) => {
		const words = normalizeControlName(target)
		let match: string | undefined
		for (const { ref, element } of actionableRefs(windowId, action)) {
			if (!matchesControlName(words, element)) continue
			if (match !== undefined) return undefined
			match = ref
		}
		return match
	}

	const refusal = (type: string): string | null => {
		if (available.has(type)) return null
		const required = requiredCapability(type)
		const why = caps.unavailableReason
			? ` ${caps.unavailableReason} Do not retry; tell the user.`
			: ''
		if (required !== null && caps[required] !== true)
			return `computer_use: action "${type}" requires capability "${required}" which is not available on this host (displayServer=${caps.displayServer}).${why}`
		if (!available.has(type))
			return `computer_use: action "${type}" is not supported on this host.${why}`
		return null
	}

	// The cancellation of the call being served. A tool runs one call at a time
	// (`concurrencySafe: false`), so one variable is enough; every host call below
	// passes it so an interrupted turn stops waiting for the desktop.
	let callSignal: AbortSignal | undefined

	const timing = new AsyncLocalStorage<{
		stages: ComputerUseStageTimes
		steps: ComputerUseTimingRecord['steps'][number][]
	}>()
	const measure = async <T>(stage: ComputerUseTimingStage, run: () => Promise<T>): Promise<T> => {
		const store = timing.getStore()
		if (!store) return run()
		const start = performance.now()
		try {
			return await run()
		} finally {
			store.stages[stage] = (store.stages[stage] ?? 0) + performance.now() - start
		}
	}
	const timeStep = async <T>(action: string, run: () => Promise<T>): Promise<T> => {
		const store = timing.getStore()
		if (!store) return run()
		const stages: ComputerUseStageTimes = {}
		const start = performance.now()
		try {
			return await timing.run({ stages, steps: store.steps }, run)
		} finally {
			store.steps.push({ action, elapsedMs: performance.now() - start, stages })
		}
	}
	const settle = (window: string | undefined, signal?: AbortSignal) =>
		host.withTiming
			? settleAfterActions(host, window, settings.settleMs, signal, (wait) =>
					measure('settle_wait', wait),
				)
			: measure('settle_wait', () =>
					settleAfterActions(host, window, settings.settleMs, signal, (wait) => wait()),
				)

	/** Capture the display or one explicitly named window, fit it, and number it. */
	const capture = async (windowId?: string): Promise<Capture> => {
		if (windowId !== undefined) {
			if (!windowCaptureAvailable(host, caps))
				throw new StepFailure(
					'this host cannot capture a named window; no desktop screenshot was taken',
				)
			const shot = await (host.captureWindow as NonNullable<ComputerUseHost['captureWindow']>)(
				windowId,
				callSignal,
			)
			const image = await measure('capture_encode', () => fitPng(shot.data, settings.limits()))
			if (image.sourceWidth !== shot.width || image.sourceHeight !== shot.height)
				throw new StepFailure(
					'the window PNG dimensions changed during capture; take a new screenshot',
				)
			const frame = frames.recordWindow(image, shot)
			noteDigest(frame, image)
			return { frame, image }
		}
		if (!hostActionAvailable(caps, 'screenshot'))
			throw new StepFailure(
				'this host requires window_id for screenshots; no display screenshot was taken',
			)
		const result = await host.execute({ type: 'screenshot' }, callSignal)
		if (result.type !== 'screenshot')
			throw new Error(`computer_use: the host answered a screenshot with "${result.type}"`)
		const shot = result.result
		const image = await measure('capture_encode', () => fitPng(shot.data, settings.limits()))
		const display = shot.display ?? assumedDisplay(image.sourceWidth, image.sourceHeight)
		const frame = frames.record(image, display)
		noteDigest(frame, image)
		return { frame, image }
	}

	/**
	 * Before a click, drag or scroll on a window screenshot: the window must still be where that
	 * picture was taken. A moved or resized window turns every coordinate into a different control,
	 * and a closed one has nothing left to click. Nothing is sent. A host that cannot list windows
	 * leaves the check to its own.
	 */
	const refuseMovedWindow = async (frame: ScreenshotFrame): Promise<void> => {
		const shown = frame.window?.window
		if (!shown || typeof host.listWindows !== 'function') return
		let windows: readonly WindowInfo[]
		try {
			windows = rememberWindows(await host.listWindows(callSignal))
		} catch {
			if (callSignal?.aborted) throw new StepFailure('cancelled')
			return
		}
		const now = windows.find((window) => window.id === shown.id)
		const where = `window ${visibleWindowId(shown.id)}`
		let why: string | undefined
		if (!now) why = `${where} is no longer open`
		else if (now.minimized) why = `${where} is minimized now`
		else if (
			now.bounds.x !== shown.bounds.x ||
			now.bounds.y !== shown.bounds.y ||
			now.bounds.width !== shown.bounds.width ||
			now.bounds.height !== shown.bounds.height
		)
			why = `${where} moved or was resized since ${frame.id} was taken (${shown.bounds.width}x${shown.bounds.height} at ${shown.bounds.x},${shown.bounds.y}, now ${now.bounds.width}x${now.bounds.height} at ${now.bounds.x},${now.bounds.y})`
		if (why)
			throw deliveryFailure({
				delivery: 'not_delivered',
				retrySafety: 'safe',
				detail: `${why}, so nothing was clicked: the coordinates of ${frame.id} no longer point at what they did. Take a new window screenshot (or read its controls with ui_snapshot) and choose the target again.`,
			})
	}

	/** A fingerprint of each frame's picture, to tell a click that changed nothing from one that did. */
	const frameDigest = new Map<string, string>()
	const noteDigest = (frame: ScreenshotFrame, image: FittedImage): void => {
		frameDigest.set(frame.id, createHash('sha1').update(image.data).digest('hex'))
		// Only the few newest are ever compared.
		if (frameDigest.size > 16)
			for (const key of [...frameDigest.keys()].slice(0, frameDigest.size - 16))
				frameDigest.delete(key)
	}

	const frameFor = (id: string | undefined): ScreenshotFrame => {
		if (id !== undefined) {
			const frame = frames.get(id)
			if (!frame)
				throw new StepFailure(
					`there is no screenshot ${id} (the latest is ${frames.latest()?.id ?? 'none'}); take a screenshot and use its coordinates`,
				)
			if (frame.window && frames.latest() !== frame)
				throw new StepFailure(
					`window screenshot ${id} is stale; take a new window screenshot before acting`,
				)
			return frame
		}
		const latest = frames.latest()
		if (!latest)
			throw new StepFailure(
				'no screenshot has been taken yet, so there is nothing for coordinates to refer to; take a screenshot first',
			)
		return latest
	}

	/**
	 * Keys go to whichever window has focus, and a model that has not looked
	 * does not know which one that is — the terminal running this agent is
	 * the usual answer. When the host can show the screen, look first.
	 */
	const requireLook = (): void => {
		if (available.has('screenshot') && !frames.latest())
			throw new StepFailure(
				'no screenshot has been taken yet, so nothing shows which window has focus and would receive the keys; take a screenshot first',
			)
	}

	const mapPoint = (frame: ScreenshotFrame, point: Point, field: string): Point => {
		if (!pointOnImage(frame, point))
			throw new StepFailure(
				`${field} ${pointLabel(point)} is outside screenshot ${frame.id}, which is ${frame.imageWidth}x${frame.imageHeight} (x 0–${frame.imageWidth - 1}, y 0–${frame.imageHeight - 1}); coordinates are pixels of the screenshot, not of the screen`,
			)
		return frame.window ? toWindowPoint(frame, point) : toDisplayPoint(frame, point)
	}

	const runHost = async (
		action: ComputerUseAction | WindowInputAction,
		frame?: ScreenshotFrame,
	): Promise<string | StepOutcome> => {
		try {
			if (frame?.window) {
				if (
					action.type === 'screenshot' ||
					action.type === 'cursor_position' ||
					action.type === 'mouse_move'
				)
					throw new StepFailure(
						`${action.type} has no window-scoped input path; use a display screenshot`,
					)
				if (frames.latest() !== frame)
					throw new StepFailure(`window screenshot ${frame.id} is stale; capture the window again`)
				const verdict = await (host.executeWindow as NonNullable<ComputerUseHost['executeWindow']>)(
					frame.window.captureId,
					action as WindowInputAction,
					callSignal,
				)
				const outcome = hostOutcome(verdict ?? undefined)
				const observedTree =
					verdict?.delivery === 'delivered_verified' &&
					(!('delivery_mode' in action) || action.delivery_mode !== 'foreground')
						? verdict.observedTree
						: undefined
				return observedTree ? { ...outcome, observedTree } : outcome
			}
			const result = await host.execute(action, callSignal)
			if (result.type === 'cursor_position') {
				const selected = frame ?? frames.latest()
				if (!selected) return `at display pixel ${pointLabel(result.point)}`
				return `at ${pointLabel(toImagePoint(selected, result.point))} in ${selected.id}`
			}
			return result.type === 'ok' ? hostOutcome(result) : 'done'
		} catch (error) {
			if (error instanceof StepFailure) throw error
			if (isOutcomeUnknown(error, action.type)) throw new StepFailure(error.message, error)
			throw new StepFailure(errorText(error))
		}
	}

	const plan = (item: BatchItem, frameId: string | undefined): PlannedStep => {
		const denied = refusal(item.type)
		if (denied) throw new StepFailure(denied)
		const mutating = !READ_ONLY_ACTIONS.has(item.type)
		const step = (run: PlannedStep['run']): PlannedStep => ({
			item,
			label: label(item),
			mutating,
			run,
		})
		switch (item.type) {
			case 'cursor_position': {
				const frame = frameFor(frameId)
				if (frame.window)
					throw new StepFailure(
						'cursor_position is display-relative; take a display screenshot first',
					)
				return step(() => runHost({ type: 'cursor_position' }, frame))
			}
			case 'mouse_move': {
				const frame = frameFor(frameId)
				if (frame.window)
					throw new StepFailure(
						'mouse_move cannot move the OS pointer in window scope; use a click or a display screenshot',
					)
				const to = mapPoint(frame, item.to, 'to')
				return step(() => runHost({ type: 'mouse_move', to }))
			}
			case 'mouse_click': {
				if (item.delivery_mode)
					throw new StepFailure(
						'window pointer delivery_mode is unavailable; foreground input cannot verify which window is under the cursor',
					)
				const buttons = caps.mouseClickButtons
				if (buttons && !buttons.includes(item.button))
					throw new StepFailure(
						`computer_use: action "mouse_click" does not support button "${item.button}" on this host.`,
					)
				const count = item.count ?? 1
				if (count > maxClickCount(caps))
					throw new StepFailure(
						maxClickCount(caps) === 1
							? `computer_use: action "mouse_click" does not support count ${count} on this host; it clicks once per action. Click once, or repeat the click.`
							: `computer_use: action "mouse_click" does not support count ${count} on this host; it clicks at most ${maxClickCount(caps)} times in a row.`,
					)
				if (count > 1 && item.button !== 'left')
					throw new StepFailure(
						`computer_use: action "mouse_click" with count ${count} needs the left button; "${item.button}" can only be clicked once.`,
					)
				const frame = frameFor(frameId)
				const at = mapPoint(frame, item.at, 'at')
				return step(async () => {
					await refuseMovedWindow(frame)
					const outcome = await runHost(
						{
							type: 'mouse_click',
							at,
							button: item.button,
							...(count > 1 ? { count: count as 2 | 3 } : {}),
						},
						frame,
					)
					const nudge = coordinateNudge(frame)
					if (!nudge) return outcome
					return typeof outcome === 'string'
						? `${outcome}. ${nudge}`
						: { ...outcome, note: `${outcome.note}. ${nudge}` }
				})
			}
			case 'mouse_drag': {
				if (item.delivery_mode)
					throw new StepFailure(
						'window pointer delivery_mode is unavailable; foreground input cannot verify which window is under the cursor',
					)
				const buttons = caps.mouseDragButtons
				if (buttons && !buttons.includes(item.button))
					throw new StepFailure(
						`computer_use: action "mouse_drag" does not support button "${item.button}" on this host.`,
					)
				const frame = frameFor(frameId)
				const from = mapPoint(frame, item.from, 'from')
				const to = mapPoint(frame, item.to, 'to')
				return step(async () => {
					await refuseMovedWindow(frame)
					return runHost({ type: 'mouse_drag', from, to, button: item.button }, frame)
				})
			}
			case 'scroll': {
				const frame = frameFor(frameId)
				if (item.delivery_mode)
					throw new StepFailure(
						'window pointer delivery_mode is unavailable; foreground scrolling cannot verify which window receives the wheel',
					)
				if (frame.window && caps.windowScroll === false)
					throw new StepFailure(
						'window pixel scrolling is unavailable on this host; take a deliberate display screenshot before display scrolling, or use the browser tool for a page',
					)
				const at = mapPoint(frame, item.at, 'at')
				return step(async () => {
					await refuseMovedWindow(frame)
					return runHost(
						{
							type: 'scroll',
							at,
							direction: item.direction,
							amount: item.amount,
						},
						frame,
					)
				})
			}
			case 'type_text': {
				if (item.at)
					throw new StepFailure(
						'type_text at is unavailable: a foreground focus click cannot verify which window is under the point; click the field first, then type',
					)
				requireLook()
				const frame = frameFor(frameId)
				if (item.delivery_mode && !frame.window)
					throw new StepFailure('type_text delivery_mode requires a window screenshot')
				if (frame.window && appIs(TERMINAL_APPS, frame.window.window.app))
					throw new StepFailure(
						'computer_use never types into a terminal window; use the shell tool for a command',
					)
				return step(() =>
					runHost(
						{
							type: 'type_text',
							text: item.text,
							...(item.delivery_mode ? { delivery_mode: item.delivery_mode } : {}),
						},
						frame,
					),
				)
			}
			case 'key': {
				if (item.at)
					throw new StepFailure(
						'key at is unavailable: a foreground focus click cannot verify which window is under the point; click the field first, then send the key',
					)
				requireLook()
				const frame = frameFor(frameId)
				if (item.delivery_mode && !frame.window)
					throw new StepFailure(
						'key delivery_mode requires a window screenshot; take one with screenshot {window_id}',
					)
				if (frame.window && appIs(TERMINAL_APPS, frame.window.window.app))
					throw new StepFailure(
						'computer_use never sends keys to a terminal window; use the shell tool for a command',
					)
				return step(() =>
					runHost(
						{
							type: 'key',
							keys: item.keys,
							...(item.delivery_mode ? { delivery_mode: item.delivery_mode } : {}),
						},
						frame,
					),
				)
			}
			case 'wait':
				if (!hostActionAvailable(caps, 'screenshot') && !frames.latest() && !uiSnapshotWindowId)
					throw new StepFailure(
						'this host has no display screenshot; capture or inspect a named window before waiting',
					)
				return step(async (signal) => {
					await sleep(item.ms, signal)
					return 'done'
				})
			case 'list_windows':
				return step(() => listWindows())
			case 'focus_window':
				return step(async () => {
					let outcome: Awaited<ReturnType<NonNullable<ComputerUseHost['focusWindow']>>>
					try {
						outcome = await (host.focusWindow as NonNullable<ComputerUseHost['focusWindow']>)(
							item.window_id,
							callSignal,
						)
					} catch (error) {
						throw new StepFailure(errorText(error))
					}
					if (!outcome.ok && outcome.delivery === 'not_delivered')
						throw deliveryFailure({
							delivery: outcome.delivery,
							retrySafety: outcome.retrySafety ?? 'safe',
							detail: outcome.detail,
						})
					if (!outcome.ok)
						throw new StepFailure(
							`window ${item.window_id} could not be brought to the front; ${outcome.focusedId ? `window ${outcome.focusedId} is in front` : 'the window in front could not be read'}${outcome.detail ? `. ${outcome.detail}` : ''}`,
						)
					if (outcome.detail) return { note: `done. ${outcome.detail}` }
					return 'done'
				})
			case 'ui_act': {
				const entry = uiRefs.get(item.ref)
				if (!entry)
					throw new StepFailure(
						uiSnapshots === 0
							? `there is no ${item.ref}: no ui_snapshot has been taken yet; take one and use its refs`
							: `${item.ref} is not a ref any ui_snapshot showed; use a ref from a snapshot`,
					)
				if ((entry.element.hiddenChildren ?? 0) > 0 && (entry.element.actions ?? []).length === 0)
					throw new StepFailure(
						`${describeUiRef(item.ref)} is a region with ${entry.element.hiddenChildren} controls not shown, not a control. Open it with ui_snapshot {root: "${item.ref}"} and act on a control inside it.`,
					)
				const offered = entry.element.actions
				if (offered && offered.length > 0 && !offered.includes(item.action))
					throw new StepFailure(
						`${describeUiRef(item.ref)} offers ${offered.join(', ')}, not ${item.action}`,
					)
				if (item.action === 'set_value' && item.value === undefined)
					throw new StepFailure('set_value needs value, the text to put in the control')
				return step(async () => {
					// A second opinion on the model's own choice: asked beside the action, never waited for.
					if (advisor && item.intent !== undefined) {
						const candidates = advisedCandidates(entry.windowId)
						if (candidates.length >= 2)
							void advisor
								.pick({ intent: item.intent, candidates, chosen: item.ref })
								.catch(() => undefined)
					}
					let outcome: UiActResult
					try {
						outcome = await (host.uiAct as NonNullable<ComputerUseHost['uiAct']>)(
							entry.hostRef,
							item.action,
							item.value,
							callSignal,
						)
					} catch (error) {
						throw new StepFailure(errorText(error))
					}
					if (!outcome.ok)
						throw deliveryFailure({
							...outcome,
							detail:
								outcome.code !== undefined
									? `${outcome.code}: ${outcome.detail ?? `${describeUiRef(item.ref)} could not be resolved`}`
									: (outcome.detail ??
										`${item.action} did not take effect on ${describeUiRef(item.ref)}`),
						})
					return deliveryOutcome(outcome)
				})
			}
			case 'ui_do': {
				if (!advisor?.acts)
					throw new StepFailure('ui_do is not available here; use ui_act with a ref')
				if (item.action === 'set_value' && item.value === undefined)
					throw new StepFailure('set_value needs value, the text to put in the control')
				if (uiSnapshots === 0)
					throw new StepFailure(
						'no ui_snapshot has been taken yet; take one, because ui_do chooses among the controls it showed',
					)
				const windowId = item.window_id ?? uiSnapshotWindowId
				const target = item.target
				const exact = exactControlRef(windowId, item.action, target)
				const candidates = exact === undefined ? advisedCandidates(windowId, item.action) : []
				if (exact === undefined && candidates.length === 0)
					throw new StepFailure(
						`no control in the latest ui_snapshot${windowId ? ` of window ${windowId}` : ''} offers ${item.action}; take a ui_snapshot and act with ui_act on a ref`,
					)
				return step(async (signal) => {
					let ref: string
					let prefix: string
					if (exact !== undefined) {
						ref = exact
						prefix = `ui_do chose ${ref} by exact name`
					} else {
						let advice: ComputerUseAdvice | undefined
						try {
							advice = await advisor.pick({ intent: target, candidates }, signal)
						} catch {
							if (signal?.aborted) throw new StepFailure('cancelled')
						}
						const [best, next] = advice?.ranked ?? []
						const sure =
							best !== undefined &&
							best.confidence >= ADVICE_MIN_CONFIDENCE &&
							best.confidence - (next?.confidence ?? 0) >= ADVICE_MIN_MARGIN &&
							uiRefs.has(best.ref)
						if (!best || !sure) {
							const close = (advice?.ranked ?? [])
								.filter((entry) => uiRefs.has(entry.ref))
								.slice(0, 3)
								.map((entry) => describeUiRef(entry.ref))
							throw deliveryFailure({
								delivery: 'not_delivered',
								retrySafety: 'safe',
								detail: `ui_do was not sure which control is ${quotedText(target)}, so it acted on nothing.${close.length > 0 ? ` Closest: ${close.join('; ')}.` : ''} Use ui_act on one of the refs, or ui_snapshot {query: ...} to find it.`,
							})
						}
						ref = best.ref
						const chosen = describeUiRef(ref) ?? ref
						prefix = `chose ${chosen} for ${quotedText(target)} (${Math.round(best.confidence * 100)}% sure)`
					}
					const ran = await plan(
						{
							type: 'ui_act',
							ref,
							action: item.action,
							...(item.value !== undefined ? { value: item.value } : {}),
						},
						undefined,
					).run(signal)
					return typeof ran === 'string'
						? `${prefix}: ${ran}`
						: { ...ran, note: `${prefix}: ${ran.note}` }
				})
			}
		}
	}

	/** Read one window's controls, number the ones the model can act on, and show them. */
	const uiSnapshot = async (
		input: Extract<ActionInput, { type: 'ui_snapshot' }>,
		observedTreeSequence?: number,
	): Promise<ToolResult> => {
		let snapshot: UiSnapshot
		let rootRef: UiRef | undefined
		if (input.root !== undefined) {
			rootRef = uiRefs.get(input.root)
			if (!rootRef)
				throw new StepFailure(
					`${input.root} is not a ref any ui_snapshot showed; take a ui_snapshot of the window and open a region it marks`,
				)
		}
		const windowId = input.window_id ?? rootRef?.windowId
		const options: UiSnapshotOptions = {
			...(observedTreeSequence !== undefined ? { observedTreeSequence } : {}),
			...(rootRef ? { root: rootRef.hostRef } : {}),
			...(rootRef && input.offset !== undefined ? { offset: input.offset } : {}),
			...(input.query !== undefined ? { query: input.query } : {}),
			...(input.role !== undefined ? { role: input.role } : {}),
		}
		try {
			snapshot = await (host.uiSnapshot as NonNullable<ComputerUseHost['uiSnapshot']>)(
				windowId,
				options,
				callSignal,
			)
		} catch (error) {
			throw new StepFailure(errorText(error))
		}
		return showUiSnapshot(snapshot, windowId, [], input.root, {
			...(input.full === true ? { full: true } : {}),
			...(input.query !== undefined || input.role !== undefined
				? {
						filter: [
							...(input.role !== undefined ? [`role ${quotedText(input.role)}`] : []),
							...(input.query !== undefined ? [`text ${quotedText(input.query)}`] : []),
						].join(' and '),
					}
				: {}),
		})
	}

	/** Number a read tree's controls and show it; this snapshot's refs replace the last one's. */
	const showUiSnapshot = (
		snapshot: UiSnapshot,
		requestedWindowId: string | undefined,
		preface: readonly string[] = [],
		openedRef?: string,
		mode: { readonly full?: boolean; readonly filter?: string } = {},
	): ToolResult => {
		uiSnapshots += 1
		const id = `u${uiSnapshots}`
		const refs = new Map<string, UiRef>()
		const windowId = snapshot.windowId ?? requestedWindowId
		const latest = frames.latest()
		const frame = latest?.window ? undefined : latest
		const lines: string[] = []
		let chars = 0
		let shown = 0
		let total = 0
		let cut = false
		// What was listed, for the diff against the next read of this window.
		const entries: {
			readonly hostRef: string | undefined
			readonly text: string
		}[] = []
		let focusedLine: string | undefined
		let focusedSecretNow = false
		const visit = (element: UiElement, depth: number): void => {
			total += 1
			const actionable = element.ref.length > 0
			const children = element.children ?? []
			// A nameless control nobody can act on says nothing by itself; its
			// children still stand, one level up.
			const silent = !actionable && element.name.trim().length === 0 && element.value === undefined
			if (!silent && !cut) {
				// The same host ref keeps its number; a new one takes the next.
				const known = actionable ? uiRefByHost.get(element.ref) : undefined
				const ref = actionable ? (known ?? `e${uiRefCount + 1}`) : undefined
				const hidden = element.hiddenChildren ?? 0
				const line = `${'  '.repeat(depth)}${uiElementLine(element, ref, frame)}${hidden > 0 ? ` (+${hidden} more inside)` : ''}`
				if (chars + line.length + 1 > MAX_UI_SNAPSHOT_CHARS) {
					cut = true
				} else {
					lines.push(line)
					entries.push({
						hostRef: actionable ? element.ref : undefined,
						text: line.trim(),
					})
					if (focusedLine === undefined && element.states?.includes('focused') === true) {
						focusedLine = line.trim()
						focusedSecretNow = isSecretElement(element)
					}
					chars += line.length + 1
					shown += 1
					if (ref) {
						if (known === undefined) {
							uiRefCount += 1
							uiRefByHost.set(element.ref, ref)
						}
						refs.set(ref, { hostRef: element.ref, element, windowId })
					}
				}
			}
			for (const child of children) visit(child, silent ? depth : depth + 1)
		}
		visit(snapshot.root, 0)
		// Refs shown now replace what they name; the rest stay as they were, so a
		// region opened by itself leaves the refs outside it usable.
		for (const [ref, entry] of refs) uiRefs.set(ref, entry)
		focusedSecret = focusedSecretNow
		if (uiRefs.size > MAX_HELD_UI_REFS) {
			for (const ref of [...uiRefs.keys()].slice(0, uiRefs.size - MAX_HELD_UI_REFS)) {
				const gone = uiRefs.get(ref)
				uiRefs.delete(ref)
				if (gone) uiRefByHost.delete(gone.hostRef)
			}
		}
		uiSnapshotWindowId = snapshot.windowId ?? requestedWindowId
		{
			const key = windowKey(uiSnapshotWindowId)
			const now = new Set(refs.keys())
			shownRefs.set(key, snapshot.region ? new Set([...(shownRefs.get(key) ?? []), ...now]) : now)
		}
		if (uiSnapshotWindowId !== undefined)
			treeUsable.set(windowKey(uiSnapshotWindowId), refs.size > 0)
		uiSnapshotFrame = frames.latest()
		const window =
			snapshot.windowId && /^[\w.:-]{1,64}$/.test(snapshot.windowId) ? snapshot.windowId : undefined
		const opened = openedRef !== undefined && /^e\d{1,6}$/.test(openedRef) ? openedRef : undefined
		// The window's title and application, when the tree's own root does not
		// already say them; inside the frame, since an application sets both.
		const about = [
			...(snapshot.app !== undefined ? [`Application ${quotedText(snapshot.app)}`] : []),
			...(snapshot.title !== undefined && snapshot.title !== snapshot.root.name
				? [`Window title ${quotedText(snapshot.title)}`]
				: []),
		]
		// A window read before shows what changed since, unless the whole tree is
		// asked for, the read is a region or a filtered one, or either read was cut.
		const whole = !snapshot.region && mode.filter === undefined
		const key = windowKey(uiSnapshotWindowId)
		const before = whole ? uiSnapshotMemory.get(key) : undefined
		if (whole) uiSnapshotMemory.set(key, { id, entries: cut ? undefined : entries })
		let changes: { added: string[]; changed: string[]; removed: string[] } | undefined
		if (before?.entries && !cut && mode.full !== true) {
			const prevByRef = new Map<string, string>()
			const prevCounts = new Map<string, number>()
			for (const entry of before.entries) {
				if (entry.hostRef) prevByRef.set(entry.hostRef, entry.text)
				else prevCounts.set(entry.text, (prevCounts.get(entry.text) ?? 0) + 1)
			}
			const added: string[] = []
			const changed: string[] = []
			const seenRefs = new Set<string>()
			const left = new Map(prevCounts)
			for (const entry of entries) {
				if (entry.hostRef) {
					seenRefs.add(entry.hostRef)
					const was = prevByRef.get(entry.hostRef)
					if (was === undefined) added.push(entry.text)
					else if (was !== entry.text) changed.push(entry.text)
				} else {
					const count = left.get(entry.text) ?? 0
					if (count > 0) left.set(entry.text, count - 1)
					else added.push(entry.text)
				}
			}
			const removed: string[] = []
			for (const [hostRef, text] of prevByRef) if (!seenRefs.has(hostRef)) removed.push(text)
			for (const [text, count] of left) for (let i = 0; i < count; i++) removed.push(text)
			// A window that mostly changed is shorter, and clearer, read whole.
			if (added.length + changed.length + removed.length < entries.length)
				changes = { added, changed, removed }
		}
		const trailer = [
			...(focusedLine !== undefined ? [`Focused: ${focusedLine}`] : []),
			...(snapshot.selectedText !== undefined
				? [
						`Selected text: ${neutralizeEnvelopeDelimiter(JSON.stringify(snapshot.selectedText.slice(0, 500)))}`,
					]
				: []),
		]
		const body = changes
			? [
					...about,
					...changes.added.map((line) => `+ ${line}`),
					...changes.changed.map((line) => `~ ${line}`),
					...changes.removed.map((line) => `- ${line}`),
					...trailer,
				].join('\n')
			: [...about, ...lines, ...trailer].join('\n')
		const noChange =
			changes !== undefined &&
			changes.added.length + changes.changed.length + changes.removed.length === 0
		const where = `${window ? ` of window ${window}` : ''}${snapshot.region ? `${opened ? `, region ${opened}` : ', one region'}` : ''}${mode.filter ? `, only ${mode.filter}` : ''}`
		const counts = `${shown} controls shown${snapshot.total !== undefined ? ` of the ${snapshot.total} the window holds` : ''}, ${refs.size} with a ref you can pass to ui_act`
		const summaryLine = changes
			? noChange
				? `UI snapshot ${id}${where}: no change since ${before ? before.id : 'the last read'} (${counts}). Refs from that read are used while the host still has them.`
				: `UI snapshot ${id}${where}: ${changes.added.length} added (+), ${changes.changed.length} changed (~), ${changes.removed.length} gone (-) since ${before ? before.id : 'the last read'}; ${counts}. Refs from that read are used while the host still has them. ui_snapshot {full: true} lists the whole tree.`
			: `UI snapshot ${id}${where}: ${counts}. A ref names its control and stays usable after later snapshots; if the control has gone or several fit, ui_act says so (STALE_REF, AMBIGUOUS_TARGET) and nothing is sent.${mode.filter && shown <= 1 ? ' Nothing matched the filter.' : ''}`
		const header = [
			...preface,
			summaryLine,
			...(frame && !frame.window
				? [
						`@(x, y) is a control's centre on screenshot ${frame.id}, for a click when ui_act cannot reach it.`,
					]
				: []),
		]
		const drill =
			'Open a region with ui_snapshot {root: <its ref>}, or find a control by its text with ui_snapshot {query}.'
		const footer = changes
			? []
			: [
					...(snapshot.next !== undefined && opened
						? [
								`This is one page of a long region. Next page: ui_snapshot {root: "${opened}", offset: ${snapshot.next}}.`,
							]
						: []),
					...(snapshot.outline
						? [
								`This is an outline: regions marked "(+N more inside)" hold controls that are not listed. ${drill}`,
							]
						: []),
					...(cut
						? [
								`The listing was cut at ${MAX_UI_SNAPSHOT_CHARS} characters after ${shown} of ${total} controls. Drill into the region you need: ${drill}`,
							]
						: []),
					...(snapshot.truncated
						? [
								`The host stopped reading the tree before it ended, so some controls are missing. Drill into the region you need: ${drill} A window screenshot shows the rest.`,
							]
						: []),
				]
		const text = [
			...header,
			...(noChange && body.length === 0
				? []
				: [
						wrapUntrusted(
							{
								kind: 'desktop-ui',
								...(window ? { attributes: { window } } : {}),
								provenance:
									"The accessibility tree of a window on the user's desktop, as the host read it. Names and values are whatever the application shows, which can include text anyone wrote.",
							},
							body,
						),
					]),
			...footer,
		].join('\n')
		return {
			success: true,
			output: summaryLine,
			content: [{ type: 'text', text }],
			data: {
				uiSnapshot: {
					id,
					...(window ? { windowId: window } : {}),
					controls: shown,
					refs: refs.size,
					truncated: cut || snapshot.truncated === true,
					...(snapshot.outline ? { outline: true } : {}),
					...(changes ? { diff: noChange ? ('none' as const) : ('changes' as const) } : {}),
					...(snapshot.total !== undefined ? { total: snapshot.total } : {}),
				},
			},
		}
	}

	const WAIT_FOR_POLL_MS = 500

	/** Whether a wait_for condition holds in what the host just showed. */
	const treeHolds = (
		input: Extract<ActionInput, { type: 'wait_for' }>,
		snapshot: UiSnapshot,
	): boolean => {
		const needle = input.match.toLowerCase()
		const role = input.role?.toLowerCase()
		let found = false
		const visit = (element: UiElement): void => {
			if (found) return
			const name = element.name.toLowerCase()
			const value = (element.value ?? '').toLowerCase()
			if (input.until.startsWith('text_')) {
				if (name.includes(needle) || value.includes(needle)) found = true
			} else if (
				name.includes(needle) &&
				(role === undefined || element.role.toLowerCase() === role)
			) {
				found = true
			}
			for (const child of element.children ?? []) visit(child)
		}
		let nodes = 0
		const count = (element: UiElement): void => {
			nodes++
			for (const child of element.children ?? []) count(child)
		}
		count(snapshot.root)
		visit(snapshot.root)
		if (input.until.endsWith('appears')) return found
		// "Gone" is only proof on a complete read of a tree that has content: a
		// cut-off tree or a bare root (a web view whose tree has not woken yet)
		// may simply not show the element.
		return !found && snapshot.truncated !== true && nodes > 1
	}

	/**
	 * Look until a condition holds or the time is up. It replaces a fixed
	 * wait: the model says what it is waiting for and gets the screen the
	 * moment that is true. A read that fails is not an answer, so it is tried
	 * again; only the last failure is reported if time runs out.
	 */
	const waitFor = async (
		input: Extract<ActionInput, { type: 'wait_for' }>,
		context: ToolContext | undefined,
	): Promise<ToolResult> => {
		const windowCondition = input.until.startsWith('window_')
		if (windowCondition && !available.has('list_windows'))
			throw new StepFailure('window conditions need list_windows, which this host does not offer')
		if (!windowCondition && input.window_id === undefined && uiSnapshotWindowId === undefined)
			throw new StepFailure(
				'wait_for on a control or text needs window_id (or a ui_snapshot of the window first)',
			)
		const timeout = Math.min(
			input.timeout_ms ?? Math.min(DEFAULT_WAIT_FOR_MS, settings.maxWaitMs),
			settings.maxWaitMs,
		)
		const signal = context?.abortSignal
		const started = Date.now()
		const needle = input.match.toLowerCase()
		const what = `${input.until.replace('_', ' ')} ${quotedText(input.match)}`
		let lastError: string | undefined
		let lastSnapshot: UiSnapshot | undefined
		for (;;) {
			if (signal?.aborted) throw new StepFailure('cancelled')
			try {
				if (windowCondition) {
					const windows = rememberWindows(
						await (host.listWindows as NonNullable<ComputerUseHost['listWindows']>)(callSignal),
					)
					const open = windows.some((window) => window.title.toLowerCase().includes(needle))
					if (open === input.until.endsWith('appears')) {
						const seconds = ((Date.now() - started) / 1000).toFixed(1)
						return {
							success: true,
							output: `wait_for ${what}: satisfied after ${seconds} s.`,
							content: [
								{
									type: 'text',
									text: `wait_for ${what}: satisfied after ${seconds} s.`,
								},
							],
						}
					}
				} else {
					const snapshot = await (host.uiSnapshot as NonNullable<ComputerUseHost['uiSnapshot']>)(
						input.window_id ?? uiSnapshotWindowId,
						undefined,
						callSignal,
					)
					lastSnapshot = snapshot
					if (treeHolds(input, snapshot)) {
						const seconds = ((Date.now() - started) / 1000).toFixed(1)
						return showUiSnapshot(snapshot, input.window_id, [
							`wait_for ${what}: satisfied after ${seconds} s.`,
						])
					}
				}
				lastError = undefined
			} catch (error) {
				lastError = errorText(error)
			}
			if (Date.now() - started >= timeout) break
			await sleep(WAIT_FOR_POLL_MS, signal)
		}
		const message = `wait_for ${what}: not satisfied within ${Number((timeout / 1000).toFixed(1))} s${lastError ? `; the last read failed: ${lastError}` : ''}. Nothing was changed. Look at the window (ui_snapshot or a window screenshot) to see where it stands before waiting longer or trying something else.`
		if (lastSnapshot && !lastError) {
			const shown = showUiSnapshot(lastSnapshot, input.window_id, [message])
			return { ...shown, success: false, error: message }
		}
		return { success: false, output: '', error: message }
	}

	/** Said once per window, after its first coordinate click: the tree is the surer way in. */
	const coordinateNudge = (frame: ScreenshotFrame): string | undefined => {
		if (!frame.window || !available.has('ui_snapshot')) return undefined
		const id = windowKey(frame.window.window.id)
		if (nudgedWindows.has(id)) return undefined
		const usable = treeUsable.get(id)
		if (usable === false) return undefined
		nudgedWindows.add(id)
		return usable === true
			? 'This window has controls with refs: use ui_act on a ref where one fits; it does not depend on where the window is or what is in front.'
			: 'Read this window with ui_snapshot before clicking more pixels: if it has controls, ui_act by ref is surer than coordinates. Click pixels only where the window has no usable tree.'
	}

	/**
	 * Keys and text go to the window in front, and a terminal there — the
	 * one running this agent, or the user's own — turns a model's typing into
	 * a command line: ENTER runs it or sends it. A session had a WIN+R that
	 * did not open the Run dialog type "notepad" and ENTER into the user's
	 * terminal, and submitted their half-typed message. So with a window list
	 * the tool reads what is in front before typing, and refuses a terminal.
	 * Without one it cannot tell, and the description's advice stands alone.
	 */
	const refuseTerminalInFront = async (): Promise<void> => {
		if (!available.has('list_windows')) return
		let windows: readonly WindowInfo[]
		try {
			windows = rememberWindows(
				await (host.listWindows as NonNullable<ComputerUseHost['listWindows']>)(callSignal),
			)
		} catch (error) {
			throw new StepFailure(
				`the window in front could not be read, so nothing was typed: ${errorText(error)}`,
			)
		}
		const front = windows.find((window) => window.focused)
		if (front && appTier(front.app) === 'view' && !browserActionsAllowed(front.app))
			throw new StepFailure(
				`a browser is in front (${front.app}, window ${front.id}), so nothing was typed: computer_use does not type in a browser unless the person allowed it. Use the browser tool to act on a page, or bring the window you mean to the front (focus_window, or click it) and try again. ${browserWaysForward(applicationName(front.app), readBrowserSetting())}`,
			)
		if (front && appIs(IDE_APPS, front.app))
			throw new StepFailure(
				`an editor is in front (${front.app}, window ${front.id}), so nothing was typed: computer_use clicks in an editor but does not type there. Use the edit tools for a file and the shell tool for a command, or bring the window you mean to the front (focus_window, or click it) and try again`,
			)
		if (front && appIs(TERMINAL_APPS, front.app))
			throw new StepFailure(
				`a terminal is in front (${front.app}, window ${front.id}), so nothing was typed: computer_use never sends keys or text to a terminal. Bring the window you mean to the front (focus_window, or click it) and try again; for a command, use a shell tool instead`,
			)
	}

	const listWindows = async (): Promise<string> => {
		let windows: readonly WindowInfo[]
		try {
			windows = rememberWindows(
				await (host.listWindows as NonNullable<ComputerUseHost['listWindows']>)(callSignal),
			)
		} catch (error) {
			throw new StepFailure(errorText(error))
		}
		if (windows.length === 0) return 'no windows are open'
		const latest = frames.latest()
		const frame = latest?.window ? undefined : latest
		const lines = windows.slice(0, MAX_LISTED_WINDOWS).map((window) => {
			const where = frame
				? (() => {
						const rect = window.minimized ? null : desktopRectOnImage(frame, window.bounds)
						return rect
							? `at ${pointLabel(rect)} ${rect.width}x${rect.height} in ${frame.id}`
							: window.minimized
								? 'minimized'
								: `not on the display of ${frame.id}`
					})()
				: window.minimized
					? 'minimized'
					: ''
			return [
				`- ${window.id}`,
				JSON.stringify(window.title),
				`${window.app} (pid ${window.pid})`,
				...(window.focused ? ['focused'] : []),
				...(where ? [where] : []),
			].join(' · ')
		})
		const more =
			windows.length > MAX_LISTED_WINDOWS
				? [`… and ${windows.length - MAX_LISTED_WINDOWS} more`]
				: []
		// Titles are whatever an application puts there — a web page's title in
		// a browser window — so the list is framed as material, not direction.
		return `${windows.length} window${windows.length === 1 ? '' : 's'}, front to back:\n${wrapUntrusted(
			{
				kind: 'desktop-windows',
				provenance:
					"The open windows on the user's desktop, as the host listed them. Titles are whatever each application shows, which can include text anyone wrote.",
			},
			[...lines, ...more].join('\n'),
		)}`
	}

	const describeFrame = (frame: ScreenshotFrame): string => {
		if (frame.window) {
			const { window } = frame.window
			const focusWarning = window.focused
				? ''
				: ' This window was not first in the host window list when captured. The driver may have used a screen-region fallback containing another window; focus this window and recapture before pixel actions if the image looks covered.'
			const coverage =
				frame.window.captureCoverage === 'not_observable_in_window_scope'
					? ' Browser permission bubbles outside the window may be absent.'
					: ''
			return `Screenshot ${frame.id}: ${frame.imageWidth}x${frame.imageHeight} pixels captured for window ${visibleWindowId(window.id)}. Send coordinates in this image's pixels (x 0–${frame.imageWidth - 1}, y 0–${frame.imageHeight - 1}); actions target this window. Take a new window screenshot if it moves or changes size. If the image is blank or shows another window, do not click it; focus the target and capture it again.${focusWarning}${coverage}`
		}
		const { display } = frame
		const scaled = frame.imageWidth !== display.width || frame.imageHeight !== display.height
		// A display much larger than the image makes small text unreadable in it; say so, and say
		// what to do, rather than let the model guess at blurred pixels.
		const shrink = display.width / frame.imageWidth
		const shrunkNote =
			shrink >= 2
				? ` The display is ${Math.round(shrink * 10) / 10} times larger than this image, so small text is hard to read here.${
						windowCaptureAvailable(host, caps)
							? ' For the application you are working in, take a window screenshot (list_windows, then screenshot with its window_id): it is close to full size.'
							: ''
					}`
				: ''
		return scaled
			? `Screenshot ${frame.id}: ${frame.imageWidth}x${frame.imageHeight} pixels, showing the ${display.width}x${display.height} display. Send coordinates in this image's pixels (x 0–${frame.imageWidth - 1}, y 0–${frame.imageHeight - 1}); the tool maps them onto the display.${shrunkNote}`
			: `Screenshot ${frame.id}: ${frame.imageWidth}x${frame.imageHeight} pixels, the display at full size. Send coordinates in this image's pixels (x 0–${frame.imageWidth - 1}, y 0–${frame.imageHeight - 1}).`
	}

	const frameData = (frame: ScreenshotFrame) => ({
		id: frame.id,
		width: frame.imageWidth,
		height: frame.imageHeight,
		...(frame.window
			? {
					window: {
						id: visibleWindowId(frame.window.window.id),
						pid: frame.window.window.pid,
						bounds: frame.window.window.bounds,
					},
					captureCoverage: frame.window.captureCoverage,
				}
			: { display: frame.display }),
		mimeType: 'image/png' as const,
		encoding: 'base64' as const,
	})

	const pin = (frame: ScreenshotFrame): NonNullable<ToolResult['workingState']> => [
		{
			key: 'computer_use.screenshot',
			text: `computer_use coordinates are pixels of screenshot ${frame.id} (${frame.imageWidth}x${frame.imageHeight}), origin top-left${frame.window ? `, bound to window ${visibleWindowId(frame.window.window.id)}` : ''}.`,
		},
	]

	const imageBlock = (image: FittedImage): ToolResultBlock => ({
		type: 'image',
		data: image.data.toString('base64'),
		mediaType: 'image/png',
	})

	// Said once, beside the first screenshot, where it is read: a model that
	// has just seen the screen reaches for pixels unless told the host can
	// name the controls.
	const firstLookHint = (frame: ScreenshotFrame): string[] =>
		frame.id === 's1' && available.has('ui_snapshot')
			? [
					'This host can read a window’s controls: list_windows, then ui_snapshot {window_id}, then ui_act by ref (a batch of them for several buttons). Prefer that to clicking pixels wherever the window has a tree; it works in the background.',
				]
			: []

	const screenshotResult = (shot: Capture): ToolResult => ({
		success: true,
		output: shot.frame.window
			? `Screenshot ${shot.frame.id} captured (${shot.frame.imageWidth}x${shot.frame.imageHeight} of window ${visibleWindowId(shot.frame.window.window.id)}).`
			: `Screenshot ${shot.frame.id} captured (${shot.frame.imageWidth}x${shot.frame.imageHeight} of the ${shot.frame.display.width}x${shot.frame.display.height} display).`,
		content: [
			{
				type: 'text',
				text: [describeFrame(shot.frame), ...firstLookHint(shot.frame)].join('\n'),
			},
			imageBlock(shot.image),
		],
		data: { screenshot: frameData(shot.frame) },
		workingState: pin(shot.frame),
	})

	/**
	 * The first look at a window carries its controls with the picture, so the
	 * model starts from names, not pixels. Later looks are the picture alone
	 * (ui_snapshot shows what changed). A host that cannot read the tree, or a
	 * read that fails, leaves the screenshot as it was.
	 */
	const firstLookWithTree = async (
		shot: Capture,
		windowId: string | undefined,
	): Promise<ToolResult> => {
		const result = screenshotResult(shot)
		if (
			!shot.frame.window ||
			windowId === undefined ||
			!available.has('ui_snapshot') ||
			uiSnapshotMemory.has(windowKey(windowId))
		)
			return result
		try {
			const snapshot = await (host.uiSnapshot as NonNullable<ComputerUseHost['uiSnapshot']>)(
				windowId,
				undefined,
				callSignal,
			)
			const tree = showUiSnapshot(snapshot, windowId)
			const treeBlocks = Array.isArray(tree.content) ? tree.content : []
			const treeText = treeBlocks.find((block) => block.type === 'text')
			if (!treeText || treeText.type !== 'text') return result
			const [head, ...rest] = Array.isArray(result.content) ? result.content : []
			return {
				...result,
				content: [
					...(head ? [head] : []),
					{
						type: 'text',
						text: `The window's controls, read with this screenshot (ui_act on a ref; pixels only for what the controls do not name):\n${treeText.text}`,
					},
					...rest,
				],
				data: { ...(result.data as object), ...(tree.data as object) },
			}
		} catch (error) {
			if (callSignal?.aborted) throw error
			return result
		}
	}

	const zoom = async (input: Extract<ActionInput, { type: 'zoom' }>): Promise<ToolResult> => {
		const frame = frameFor(input.screenshot_id)
		const { region } = input
		const onImage = {
			x: Math.max(0, region.x),
			y: Math.max(0, region.y),
			width: Math.min(region.x + region.width, frame.imageWidth) - Math.max(0, region.x),
			height: Math.min(region.y + region.height, frame.imageHeight) - Math.max(0, region.y),
		}
		if (onImage.width <= 0 || onImage.height <= 0)
			throw new StepFailure(
				`region ${region.width}x${region.height} at ${pointLabel(region)} is outside screenshot ${frame.id} (${frame.imageWidth}x${frame.imageHeight})`,
			)
		const rect = toDisplayRect(frame, onImage) as Rect
		let fitted: FittedImage
		if (frame.window) {
			if (!frame.window.data)
				throw new StepFailure(`window screenshot ${frame.id} is stale; capture the window again`)
			fitted = await cropAndFitPng(frame.window.data, rect, settings.limits())
		} else if (caps.regionCapture === true && typeof host.captureRegion === 'function') {
			const piece = await host.captureRegion(rect, callSignal)
			fitted = await measure('capture_encode', () => fitPng(piece.data, settings.limits()))
		} else {
			const result = await host.execute({ type: 'screenshot' }, callSignal)
			if (result.type !== 'screenshot')
				throw new Error(`computer_use: the host answered a screenshot with "${result.type}"`)
			const full: ScreenshotResult = result.result
			const size = pngSize(full.data)
			const display = full.display ?? assumedDisplay(size.width, size.height)
			if (display.width !== frame.display.width || display.height !== frame.display.height)
				throw new StepFailure(
					`the display is now ${display.width}x${display.height}, not what ${frame.id} showed; take a new screenshot`,
				)
			// The capture's own pixels, in case a host captures at another scale than it reports.
			const sx = size.width / display.width
			const sy = size.height / display.height
			const left = Math.floor(rect.x * sx)
			const top = Math.floor(rect.y * sy)
			fitted = await cropAndFitPng(
				full.data,
				{
					x: left,
					y: top,
					width: Math.max(1, Math.min(size.width, Math.ceil((rect.x + rect.width) * sx)) - left),
					height: Math.max(1, Math.min(size.height, Math.ceil((rect.y + rect.height) * sy)) - top),
				},
				settings.limits(),
			)
		}
		const detail = fitted.width / onImage.width
		const text = `Zoom of ${onImage.width}x${onImage.height} at ${pointLabel(onImage)} in ${frame.id}, shown at ${fitted.width}x${fitted.height} (${detail.toFixed(1)}x the detail of ${frame.id}). Coordinates for actions still refer to ${frame.id} (${frame.imageWidth}x${frame.imageHeight}), not to this image.`
		return {
			success: true,
			output: `Zoomed into ${onImage.width}x${onImage.height} at ${pointLabel(onImage)} of ${frame.id} (shown at ${fitted.width}x${fitted.height}).`,
			content: [{ type: 'text', text }, imageBlock(fitted)],
			data: {
				zoom: {
					screenshot: frame.id,
					region: onImage,
					width: fitted.width,
					height: fitted.height,
					mimeType: 'image/png',
					encoding: 'base64',
				},
			},
		}
	}

	/** Run actions in order, stop at the first failure, then show the screen once. */
	const runSteps = async (
		items: readonly BatchItem[],
		frameId: string | undefined,
		context: ToolContext | undefined,
		single: boolean,
	): Promise<ToolResult> => {
		if (items.length > settings.maxBatchActions)
			return {
				success: false,
				output: '',
				error: `computer_use: a batch carries at most ${settings.maxBatchActions} actions; got ${items.length}. Nothing was run.`,
			}
		// Waits share one budget, so a batch stays well inside the tool's
		// deadline however its waits are split.
		const waited = items.reduce((total, item) => total + (item.type === 'wait' ? item.ms : 0), 0)
		if (waited > settings.maxWaitMs)
			return {
				success: false,
				output: '',
				error: `computer_use: ${single ? 'wait is' : "a batch's waits add up to"} at most ${settings.maxWaitMs} ms; got ${waited}. Nothing was run.`,
			}
		// Plan everything before doing anything: a refusal or a coordinate off
		// the screenshot in step 5 should not arrive after steps 1–4 changed
		// the desktop.
		const planned: PlannedStep[] = []
		// An input that reads its place off a screenshot, when none was ever taken: it is not sent. The
		// tool takes the display screenshot and returns it, so the model chooses its target on a frame it
		// has seen. Actions before that input still run; it and everything after it do not.
		const blockedAt =
			frameId === undefined &&
			!frames.latest() &&
			available.has('screenshot') &&
			hostActionAvailable(caps, 'screenshot')
				? items.findIndex((item) => NEEDS_FRAME.has(item.type))
				: -1
		const unsent: readonly BatchItem[] = blockedAt >= 0 ? items.slice(blockedAt) : []
		const toPlan: readonly BatchItem[] = blockedAt >= 0 ? items.slice(0, blockedAt) : items
		const actionFrame = frameId ? frames.get(frameId) : frames.latest()
		// What the model last saw, to tell afterwards whether a pixel action changed it.
		const frameBefore = frames.latest()
		// The baseline for "a new window opened" is the host's list right now, never the last list the
		// model asked for, which may be old. A list that fails leaves no baseline, so no note.
		let windowsBefore: readonly WindowInfo[] = []
		if (
			typeof host.listWindows === 'function' &&
			typeof host.uiSnapshot === 'function' &&
			toPlan.length > 0 &&
			toPlan.every((item) => TREE_ENDING_STEPS.has(item.type)) &&
			[...treeUsable.values()].includes(true)
		) {
			try {
				windowsBefore = rememberWindows(await host.listWindows(callSignal))
			} catch {
				if (callSignal?.aborted) throw new Error('cancelled')
			}
		}
		const explicitDisplayFrame =
			frameId !== undefined && actionFrame !== undefined && !actionFrame.window
		if (
			actionFrame?.window &&
			items.some(
				(item, index) =>
					item.type === 'focus_window' &&
					items
						.slice(index + 1)
						.some((later) =>
							['mouse_click', 'mouse_drag', 'scroll', 'type_text', 'key'].includes(later.type),
						),
			)
		)
			return {
				success: false,
				output: '',
				error:
					'computer_use: a window-scoped batch cannot act after focus_window changes its target; focus first, then take a new window screenshot. Nothing was run.',
			}
		let postWindowId =
			actionFrame?.window?.window.id ??
			(!hostActionAvailable(caps, 'screenshot') ? uiSnapshotWindowId : undefined)
		for (const [index, item] of toPlan.entries()) {
			try {
				planned.push(plan(item, frameId))
			} catch (error) {
				const message = errorText(error)
				return {
					success: false,
					output: '',
					error: single
						? message
						: `computer_use: action ${index + 1} of ${items.length} (${label(item)}) cannot run: ${message}. Nothing was run.`,
				}
			}
		}

		const signal = context?.abortSignal
		const records: StepRecord[] = []
		let changed = false
		let failure: { index: number; error: string; unknown?: ComputerUseOutcomeUnknown } | undefined
		// Whether the window in front was checked since the last step that could
		// have changed it. Typing does not move focus; everything else may.
		let frontChecked = false
		for (const [index, step] of planned.entries()) {
			if (signal?.aborted) {
				failure = { index, error: 'cancelled before it started' }
				records.push({
					label: step.label,
					status: 'failed',
					error: failure.error,
				})
				break
			}
			try {
				await timeStep(step.item.type, runStep)
			} catch (error) {
				const unknown = error instanceof StepFailure ? error.unknown : undefined
				const delivery = error instanceof StepFailure ? error.delivery : undefined
				const retrySafety = error instanceof StepFailure ? error.retrySafety : undefined
				const message = signal?.aborted ? 'cancelled' : errorText(error)
				failure = { index, error: message, ...(unknown ? { unknown } : {}) }
				records.push({
					label: step.label,
					status: 'failed',
					error: message,
					...(unknown ? { unknown } : {}),
					...(delivery ? { delivery } : {}),
					...(retrySafety ? { retrySafety } : {}),
				})
				if (delivery === 'delivered_unverified' || unknown) changed = true
				break
			}

			async function runStep(): Promise<void> {
				const keyboard = step.item.type === 'type_text' || step.item.type === 'key'
				if (keyboard && !actionFrame?.window && !frontChecked) {
					await refuseTerminalInFront()
					frontChecked = true
				}
				if (step.item.type !== 'type_text') frontChecked = false
				const ran = await step.run(signal)
				const outcome: StepOutcome = typeof ran === 'string' ? { note: ran } : ran
				if (step.item.type === 'focus_window' && windowCaptureAvailable(host, caps))
					postWindowId = step.item.window_id
				else if (
					(step.item.type === 'ui_act' || step.item.type === 'ui_do') &&
					uiSnapshotWindowId &&
					!explicitDisplayFrame &&
					windowCaptureAvailable(host, caps)
				)
					postWindowId = uiSnapshotWindowId
				else if (
					step.item.type === 'wait' &&
					!changed &&
					uiSnapshotWindowId &&
					uiSnapshotFrame === frames.latest() &&
					frameId === undefined &&
					windowCaptureAvailable(host, caps)
				)
					postWindowId = uiSnapshotWindowId
				else if (
					actionFrame?.window &&
					['mouse_click', 'mouse_drag', 'scroll', 'type_text', 'key'].includes(step.item.type)
				)
					postWindowId = actionFrame.window.window.id
				records.push({ label: step.label, status: 'done', ...outcome })
				if (step.mutating) changed = true
			}
		}
		for (const step of planned.slice(records.length))
			records.push({ label: step.label, status: 'not run' })
		for (const item of unsent) records.push({ label: label(item), status: 'not run' })
		const total = planned.length + unsent.length

		// The frame the unsent input needed, taken after the actions that did run.
		let framePrelude: string | undefined
		let frameShot: Capture | undefined
		if (unsent.length > 0 && !failure && !signal?.aborted) {
			try {
				if (changed) await settle(undefined, signal)
				frameShot = await capture()
				const before = single
					? ''
					: planned.length === 0
						? ' Nothing in the batch ran.'
						: ` Actions 1-${planned.length} ran; action ${planned.length + 1}${unsent.length > 1 ? ' and the ones after it' : ''} did not.`
				framePrelude = `No screenshot had been taken yet, so nothing was clicked or typed: the ${single ? 'action' : 'input'} was not sent.${before} The display screenshot follows (${frameShot.frame.id}, ${frameShot.frame.imageWidth}x${frameShot.frame.imageHeight}); choose the target on it and send the action again.`
			} catch (error) {
				const why = signal?.aborted ? 'cancelled' : errorText(error)
				const reason = `no screenshot has been taken yet, so nothing was clicked or typed, and the display screenshot could not be taken: ${why}`
				failure = { index: planned.length, error: reason }
				records[planned.length] = {
					label: records[planned.length]?.label ?? '',
					status: 'failed',
					error: reason,
				}
			}
		}

		// The screen after the batch: after anything that may have changed it,
		// and after a wait, whose whole point is to look again.
		const looks =
			settings.screenshotAfterActions &&
			available.has('screenshot') &&
			(hostActionAvailable(caps, 'screenshot') || postWindowId !== undefined) &&
			(changed || planned.some((step) => step.item.type === 'wait')) &&
			unsent.length === 0 &&
			!signal?.aborted
		let shot: Capture | undefined = frameShot
		let shotError: string | undefined
		// A batch of element and keyboard steps on a window whose controls were read ends with what
		// changed there, not a picture: the model acts on the next refs, and the text is far cheaper.
		const executed = planned.filter((_, index) => records[index]?.status === 'done')
		let treeText: string | undefined
		let treeData: unknown
		let windowClosed: string | undefined
		let newWindows: readonly WindowInfo[] = []
		const treeEnding =
			looks &&
			!failure &&
			frameShot === undefined &&
			frameId === undefined &&
			postWindowId !== undefined &&
			available.has('ui_snapshot') &&
			typeof host.uiSnapshot === 'function' &&
			treeUsable.get(windowKey(postWindowId)) === true &&
			executed.length > 0 &&
			executed.every((step) => TREE_ENDING_STEPS.has(step.item.type))
		/** Whether a window is gone from the host's list: the action closed it. */
		const isGone = async (id: string): Promise<boolean> => {
			if (typeof host.listWindows !== 'function') return false
			try {
				const listed = rememberWindows(await host.listWindows(callSignal))
				return !listed.some((window) => window.id === id)
			} catch {
				return false
			}
		}
		if (treeEnding && postWindowId !== undefined) {
			try {
				const input = { type: 'ui_snapshot', window_id: postWindowId } as const
				const last = records.at(-1)
				const observed = last?.status === 'done' ? last.observedTree : undefined
				let read: ToolResult | undefined
				if (observed && windowKey(observed.windowId) === windowKey(postWindowId)) {
					try {
						read = await uiSnapshot(input, observed.sequence)
					} catch (error) {
						if (signal?.aborted) throw error
						// A newer operation invalidated the host's observation.
					}
				}
				if (!read) {
					await settle(postWindowId, signal)
					read = await uiSnapshot(input)
				}
				const block = Array.isArray(read.content)
					? read.content.find((entry) => entry.type === 'text')
					: undefined
				treeText = block?.type === 'text' ? block.text : read.output
				treeData = read.data
				if (windowsBefore.length > 0 && typeof host.listWindows === 'function') {
					try {
						const listed = rememberWindows(await host.listWindows(callSignal))
						newWindows = listed.filter(
							(window) =>
								!windowsBefore.some((old) => old.id === window.id) &&
								!deniedKeys.has(deniedAppKey(window.app)),
						)
					} catch {
						// A list that fails says nothing; the tree above stands.
					}
				}
			} catch {
				// Fall back to the picture below; a cancelled call stops there too.
				if (signal?.aborted) shotError = 'cancelled'
				else if (await isGone(postWindowId)) windowClosed = postWindowId
			}
		}
		if (looks && treeText === undefined && windowClosed === undefined) {
			try {
				await settle(postWindowId, signal)
				shot = await capture(postWindowId)
			} catch (error) {
				shotError = signal?.aborted ? 'cancelled' : errorText(error)
				if (!signal?.aborted && postWindowId !== undefined && (await isGone(postWindowId)))
					windowClosed = postWindowId
			}
		}
		// The window is gone: show what is left of the screen, when the host can.
		if (
			windowClosed !== undefined &&
			shot === undefined &&
			!signal?.aborted &&
			hostActionAvailable(caps, 'screenshot')
		) {
			try {
				shot = await capture()
				shotError = undefined
			} catch (error) {
				shotError = errorText(error)
			}
		}
		const closedLine =
			windowClosed !== undefined
				? `Window ${visibleWindowId(windowClosed)} is no longer open: the action closed it (or the application did). This is a result, not a failure of the tool; list_windows shows what is open now.${shot ? ' The display screenshot follows.' : ''}`
				: undefined
		// A pixel action after which the picture is identical to the one before it did nothing visible.
		const pixelActed = executed.some((step) => PIXEL_STEPS.has(step.item.type))
		const noVisibleChange =
			pixelActed &&
			shot !== undefined &&
			frameShot === undefined &&
			frameBefore !== undefined &&
			shot.frame !== frameBefore &&
			(frameBefore.window?.window.id ?? null) === (shot.frame.window?.window.id ?? null) &&
			frameBefore.imageWidth === shot.frame.imageWidth &&
			frameBefore.imageHeight === shot.frame.imageHeight &&
			frameDigest.get(frameBefore.id) !== undefined &&
			frameDigest.get(frameBefore.id) === frameDigest.get(shot.frame.id)
		const noChangeLine = noVisibleChange
			? `No visible change: the screen looks the same after the settle wait as in ${frameBefore?.id}. The click may have landed without showing it, or it may have missed; check with a fresh look or a control by ref.`
			: undefined

		const summary = (record: StepRecord, index: number): string => {
			const n = single ? '' : `${index + 1}. `
			switch (record.status) {
				case 'done':
					return `${n}${record.label}: ${record.note}`
				case 'failed':
					return `${n}${record.label}: failed — ${record.error}`
				case 'not run':
					return `${n}${record.label}: not run`
			}
		}
		const header = [
			...(framePrelude ? [framePrelude] : []),
			...(single
				? []
				: failure
					? [
							`Batch stopped at action ${failure.index + 1} of ${total}; ${total - failure.index - 1} not run.`,
						]
					: unsent.length > 0
						? []
						: [`Batch: all ${total} actions done.`]),
		]
		const stepLines = records.map(summary)
		const shotLines = shot
			? [describeFrame(shot.frame)]
			: shotError
				? [`The screenshot after acting failed: ${shotError}. Take one before acting again.`]
				: []
		const unknownLines = failure?.unknown ? [failure.unknown.message] : []
		const afterLines = [
			...(closedLine ? [closedLine] : []),
			...(noChangeLine ? [noChangeLine] : []),
			...(treeText !== undefined ? [treeText] : []),
			...(newWindows.length > 0
				? [
						`A new window opened during the batch; read it with ui_snapshot {window_id}:\n${wrapUntrusted(
							{
								kind: 'desktop-windows',
								provenance:
									"Windows that opened on the user's desktop during the batch, as the host listed them. Titles are whatever each application shows, which can include text anyone wrote.",
							},
							newWindows
								.slice(0, 5)
								.map((window) => `- ${window.id} · ${JSON.stringify(window.title)} · ${window.app}`)
								.join('\n'),
						)}`,
					]
				: []),
		]
		const text = [...header, ...stepLines, ...unknownLines, ...afterLines, ...shotLines].join('\n')
		const output = [
			...header,
			...stepLines,
			...(closedLine ? [closedLine] : []),
			...(noChangeLine ? [noChangeLine] : []),
			...(treeText !== undefined ? ['Window controls after the batch follow.'] : []),
			...(shot
				? [`Screenshot ${shot.frame.id} (${shot.frame.imageWidth}x${shot.frame.imageHeight}).`]
				: []),
		].join('\n')
		const data = {
			steps: records.map((record) =>
				record.status === 'failed'
					? {
							label: record.label,
							status: record.status,
							error: record.error,
							...(record.delivery ? { delivery: record.delivery } : {}),
							...(record.retrySafety ? { retrySafety: record.retrySafety } : {}),
						}
					: record.status === 'done'
						? {
								label: record.label,
								status: record.status,
								...(record.delivery ? { delivery: record.delivery } : {}),
								...(record.retrySafety ? { retrySafety: record.retrySafety } : {}),
								...(record.readBack ? { readBack: record.readBack } : {}),
							}
						: { label: record.label, status: record.status },
			),
			...(shot ? { screenshot: frameData(shot.frame) } : {}),
			...(treeData && typeof treeData === 'object' ? treeData : {}),
			...(windowClosed !== undefined ? { windowClosed } : {}),
			...(noVisibleChange ? { noVisibleChange: true } : {}),
			...(failure?.unknown
				? {
						code: failure.unknown.code,
						action: failure.unknown.action,
						outcome: failure.unknown.outcome,
						retrySafety: failure.unknown.retrySafety,
						timedOut: failure.unknown.timedOut,
						exitCode: failure.unknown.exitCode,
					}
				: {}),
		}
		const content: ToolResultBlock[] = [{ type: 'text', text }]
		if (shot) content.push(imageBlock(shot.image))
		const result: ToolResult = {
			success: failure === undefined,
			output,
			content,
			data,
			...(shot ? { workingState: pin(shot.frame) } : {}),
		}
		if (failure)
			result.error = failure.unknown
				? failure.unknown.message
				: single
					? `computer_use failed: ${failure.error}`
					: `Batch stopped at action ${failure.index + 1} of ${total} (${planned[failure.index]?.label}): ${failure.error}`
		return result
	}

	// Whether a call sends the screen to the provider: an observation, or an
	// action that returns a screenshot afterwards. A diagnostic tool that can
	// reach nothing captures nothing.
	const observes =
		available.has('screenshot') || available.has('list_windows') || available.has('ui_snapshot')
	const capturesScreen = (input: ActionInput): boolean =>
		observes && capturesScreenInput(input, settings.screenshotAfterActions)

	/** The newest window list this tool read, so naming an application costs the host no call of its own. */
	let knownWindows: readonly WindowInfo[] = []
	function rememberWindows(listed: readonly WindowInfo[]): readonly WindowInfo[] {
		knownWindows = listed
		return listed
	}

	/**
	 * The application a call works on, from what is already known: the window a call names, the
	 * window a window screenshot is bound to, and on a display screenshot the window under the
	 * click or the one in front, as the newest list this tool read has them.
	 */
	/** A tree read or a wait on a control or text with no window named: it reads a window the tool already bound, or else the one in front. */
	const readsFrontWindow = (item: Record<string, unknown>): boolean =>
		item.type === 'ui_snapshot' ||
		(item.type === 'wait_for' && !String(item.until ?? '').startsWith('window_'))
	/** The window such a call is bound to by a ref or an earlier tree read, when it names none. */
	const boundWindowId = (item: Record<string, unknown>): string | undefined => {
		if (typeof item.window_id === 'string') return item.window_id
		if (item.type === 'ui_snapshot' && typeof item.root === 'string')
			return uiRefs.get(item.root)?.windowId
		if (item.type === 'wait_for' && readsFrontWindow(item)) return uiSnapshotWindowId
		return undefined
	}
	const appsKnown = (input: unknown, namedOnly = false): string[] => {
		const found: string[] = []
		const add = (app: string | undefined): void => {
			if (app && !found.includes(app)) found.push(app)
		}
		const items = batchActions(input) ?? [input]
		for (const item of items) {
			if (!isRecord(item)) continue
			if (typeof item.window_id === 'string') {
				add(knownWindows.find((window) => window.id === item.window_id)?.app)
				continue
			}
			const bound = boundWindowId(item)
			if (bound !== undefined) {
				add(knownWindows.find((window) => window.id === bound)?.app)
				continue
			}
			if (readsFrontWindow(item)) {
				add(knownWindows.find((window) => window.focused && !window.minimized)?.app)
				continue
			}
			const shotId =
				typeof item.screenshot_id === 'string'
					? item.screenshot_id
					: isRecord(input) && typeof input.screenshot_id === 'string'
						? input.screenshot_id
						: undefined
			const frame = shotId ? frames.get(shotId) : frames.latest()
			if (frame?.window) {
				add(frame.window.window.app)
				continue
			}
			// A look at the whole display names no application.
			if (namedOnly) continue
			const listed = knownWindows.filter((window) => !window.minimized)
			const at = isRecord(item.at) ? item.at : undefined
			if (frame && at && typeof at.x === 'number' && typeof at.y === 'number') {
				const point = toDisplayPoint(frame, { x: at.x, y: at.y })
				const x = frame.display.x + point.x
				const y = frame.display.y + point.y
				const hit = listed.filter(
					(window) =>
						x >= window.bounds.x &&
						y >= window.bounds.y &&
						x < window.bounds.x + window.bounds.width &&
						y < window.bounds.y + window.bounds.height,
				)
				const best = hit.find((window) => window.focused) ?? hit[0]
				if (best) {
					add(best.app)
					continue
				}
			}
			add(listed.find((window) => window.focused)?.app)
		}
		return found
	}
	/** The first application a call works on; see {@link appsKnown} for every one. */
	const appKnown = (input: unknown): string | undefined => appsKnown(input)[0]

	/**
	 * The application a call works on, before it runs. It reads the windows afresh when the host can
	 * list them, so a review screen names the application as it is now.
	 */
	const appsOf = async (input: unknown): Promise<string[]> => {
		if (typeof host.listWindows === 'function') {
			try {
				rememberWindows(await host.listWindows(callSignal))
			} catch {
				/* The application is a nicety; a host that cannot list windows says nothing. */
			}
		}
		return appsKnown(input)
	}
	const appOf = async (input: unknown): Promise<string | undefined> => (await appsOf(input))[0]

	/** Why one call must be answered for even in an allowed application; see {@link ComputerUseTool.consequence}. */
	const consequence = (input: unknown): string | undefined => {
		const items = batchActions(input) ?? [input]
		for (const item of items) {
			if (!isRecord(item)) continue
			if (
				item.type === 'key' &&
				typeof item.keys === 'string' &&
				CONSEQUENTIAL_KEYS.test(item.keys.trim())
			)
				return `presses ${item.keys}`
			if (item.type === 'ui_act' || item.type === 'ui_do') {
				const named =
					typeof item.ref === 'string'
						? describeUiRef(item.ref)
						: typeof item.target === 'string'
							? item.target
							: undefined
				const intent = typeof item.intent === 'string' ? item.intent : undefined
				if (consequentialWords(named) || consequentialWords(intent))
					return `acts on ${named ?? intent}`
			}
		}
		return undefined
	}

	// The applications this conversation's calls have worked on, so the first use of each is listed.
	const appsUsed = new Set<string>()

	/** What the person gets of the picture the model received: small, with where a click landed. */
	const observe = async (
		input: ActionInput,
		before: ScreenshotFrame | undefined,
		result: ToolResult,
		toolUseId: string | undefined,
		app: string | undefined,
	): Promise<void> => {
		if (!options.onObservation) return
		try {
			const data = result.data as { screenshot?: { id?: string } } | undefined
			const image = Array.isArray(result.content)
				? result.content.find((block) => block.type === 'image')
				: undefined
			const frameId = data?.screenshot?.id
			if (!image || image.type !== 'image' || typeof frameId !== 'string') return
			const small = await fitPng(Buffer.from(image.data, 'base64'), {
				maxLongEdge: OBSERVATION_LONG_EDGE,
				maxTiles: 600,
			})
			const items = batchActions(input) ?? [input]
			const click = [...items]
				.reverse()
				.find((item) => isRecord(item) && item.type === 'mouse_click' && isRecord(item.at))
			const at = isRecord(click) && isRecord(click.at) ? click.at : undefined
			const point =
				before && at && typeof at.x === 'number' && typeof at.y === 'number'
					? {
							x: Math.min(1, Math.max(0, at.x / Math.max(1, before.imageWidth))),
							y: Math.min(1, Math.max(0, at.y / Math.max(1, before.imageHeight))),
						}
					: undefined
			options.onObservation({
				...(toolUseId ? { toolUseId } : {}),
				frameId,
				action: label(input),
				...(app ? { app } : {}),
				mimeType: 'image/png',
				data: small.data.toString('base64'),
				width: small.width,
				height: small.height,
				...(point ? { point } : {}),
			})
		} catch {
			/* What the person is shown never changes what the model gets. */
		}
	}

	const deniedKeys = new Set(
		(options.deniedApps ?? []).map(deniedAppKey).filter((key) => key !== ''),
	)
	/**
	 * Why this call may not run because of the denied-application list, or undefined. Checked
	 * before the host is touched, so no look, click or key reaches a window of a listed application.
	 */
	const deniedAppRefusal = async (
		input: ActionInput,
		context: ToolContext,
	): Promise<string | undefined> => {
		if (deniedKeys.size === 0) return undefined
		const readOnly = isReadOnlyInput(input)
		let refreshFailed = false
		if (typeof host.listWindows === 'function') {
			try {
				rememberWindows(await host.listWindows(context.abortSignal))
			} catch (error) {
				refreshFailed = true
				if (!readOnly)
					return `computer_use could not read which application this would act in (${errorText(error)}), and some applications are off limits, so nothing was done.`
			}
		} else if (!readOnly) {
			return 'computer_use cannot tell which application this would act in on this computer, and some applications are off limits, so nothing was done.'
		}
		// A window the list cannot place may belong to a listed application: refuse it.
		const stale = refreshFailed
		for (const item of batchActions(input) ?? [input]) {
			if (!isRecord(item)) continue
			const id = boundWindowId(item)
			const placeable = id === undefined || knownWindows.some((window) => window.id === id)
			if (!placeable || (stale && (id !== undefined || readsFrontWindow(item))))
				return 'computer_use cannot tell which application that window belongs to, and some applications are off limits, so nothing was done.'
		}
		const app = appsKnown(input, readOnly).find((name) => deniedKeys.has(deniedAppKey(name)))
		if (app === undefined) return undefined
		return `computer_use does not act in ${applicationName(app)}: the person put it off limits. Nothing was done. Use another application, or tell the person you need it and let them change the list.`
	}

	/**
	 * Why an action aimed at a browser window may not run, or undefined when it may. `act` allows
	 * it; `ask` allows it once a person has said yes for this browser in this conversation, asking
	 * them the first time. Nobody to ask, or a no, leaves the window look-only and says what the
	 * person can do instead. A no holds for the rest of the turn so one turn does not ask twice.
	 */
	const browserWindowRefusal = async (
		app: string,
		name: string,
		context: ToolContext,
	): Promise<string | undefined> => {
		if (browserActionsAllowed(app)) return undefined
		const key = browserKey(app)
		const ways = (setting: BrowserWindowsSetting) => browserWaysForward(name, setting)
		if (readBrowserSetting() === 'look')
			return `computer_use only looks at ${name}, a browser: it does not click, type or press keys there. Use the browser tool to act on a page; take a screenshot to see what the window shows. Nothing was done. ${ways('look')}`
		if (!options.askBrowserWindow)
			return `computer_use only looks at ${name}, a browser, in this session: acting there needs a person's yes and nobody can be asked here. Nothing was done. Use the browser tool, or tell the person what is left for them. ${ways('ask')}`
		if (browserDeclined.get(key) === String(context.turnId))
			return `The person said not now to clicking and typing in ${name} in this turn. Nothing was done. Do not ask again this turn. ${ways('ask')}`
		let answer: BrowserWindowAnswer
		try {
			answer = await options.askBrowserWindow({ app, name }, context.abortSignal)
		} catch {
			answer = 'unavailable'
		}
		if (answer === 'allow') {
			browserGranted.set(key, name)
			browserDeclined.delete(key)
			return undefined
		}
		if (answer === 'deny') {
			browserDeclined.set(key, String(context.turnId))
			return `The person said not now to clicking and typing in ${name}. Nothing was done. ${ways('ask')}`
		}
		return `The question to allow clicking and typing in ${name} was not answered. The approval card may not have been shown. Nothing was done. If the person still wants this, try again on the next turn so they can answer the card. ${ways('ask')}`
	}

	/**
	 * Why this call may not run because of the kind of application it would act in, or undefined:
	 * a browser window is only looked at, a terminal or an editor is clicked but not typed into.
	 * It places the call from what the tool already knows (a window screenshot, the last window list)
	 * and never reads the host for it: acting must not cost a call it would not make. A call it
	 * cannot place is left to the checks that follow, and a terminal's typing is refused by them.
	 * The person's denied list is checked first and stands on top of this.
	 */
	const appTierRefusal = async (
		input: ActionInput,
		context: ToolContext,
	): Promise<string | undefined> => {
		if (isReadOnlyInput(input)) return undefined
		// A call with no window of its own is placed by the focused window or by bounds: read a fresh list.
		const loose0: unknown = input
		const shot0 =
			isRecord(loose0) && typeof loose0.screenshot_id === 'string'
				? loose0.screenshot_id
				: undefined
		const unbound = (batchActions(input) ?? [input]).some((item) => {
			if (!isRecord(item) || boundWindowId(item) !== undefined) return false
			if (!TYPING_ACTIONS.has(String(item.type)) && !POINTING_ACTIONS.has(String(item.type)))
				return false
			const id = typeof item.screenshot_id === 'string' ? item.screenshot_id : shot0
			const frame = id ? frames.get(id) : frames.latest()
			return !frame?.window
		})
		if (unbound && typeof host.listWindows === 'function') {
			try {
				rememberWindows(await host.listWindows(context.abortSignal))
			} catch {
				// The checks that follow read the front window before typing.
			}
		}
		const loose: unknown = input
		const shotId =
			isRecord(loose) && typeof loose.screenshot_id === 'string' ? loose.screenshot_id : undefined
		const withShot = (item: Record<string, unknown>): Record<string, unknown> =>
			shotId && item.screenshot_id === undefined ? { ...item, screenshot_id: shotId } : item
		for (const item of batchActions(input) ?? [input]) {
			if (!isRecord(item)) continue
			const type = String(item.type)
			const setsValue =
				(type === 'ui_act' || type === 'ui_do') &&
				(item.action === 'set_value' || typeof item.value === 'string')
			if (!TYPING_ACTIONS.has(type) && !POINTING_ACTIONS.has(type)) continue
			const placed = appsKnown(withShot(item))
			for (const app of placed) {
				const tier = appTier(app)
				const name = applicationName(app)
				if (tier === 'view' && type === 'key' && onlyScrollKeys(item.keys)) continue
				if (tier === 'view') {
					const refused = await browserWindowRefusal(app, name, context)
					if (refused) return refused
					// A granted browser still never gets a secret typed by the tool: the person types it.
					const ref = typeof item.ref === 'string' ? uiRefs.get(item.ref) : undefined
					if (
						(type === 'type_text' && focusedSecret) ||
						(setsValue && ref !== undefined && isSecretElement(ref.element))
					)
						return `computer_use does not type into a password field in ${name}. Nothing was done. Ask the person to type it themselves, then continue.`
				}
				if (
					tier === 'click' &&
					!appIs(TERMINAL_APPS, app) &&
					(TYPING_ACTIONS.has(type) || setsValue)
				)
					return `computer_use clicks in ${name} but does not type or press keys there. Use the shell tool for a command and the edit tools for a file. Nothing was done.`
			}
		}
		return undefined
	}

	const runAction = async (input: ActionInput, context: ToolContext): Promise<ToolResult> => {
		const denied = refusal(input.type)
		if (denied) return { success: false, output: '', error: denied }
		// The host keeps per-turn state (an Escape stop, refused permissions); it
		// is told which turn this is and released when the turn is cut short.
		host.beginTurn?.(context.turnId)
		callSignal = context.abortSignal
		if (host.endTurn) {
			const release = () => void Promise.resolve(host.endTurn?.()).catch(() => undefined)
			if (context.abortSignal.aborted) release()
			else
				context.abortSignal.addEventListener('abort', release, {
					once: true,
				})
		}
		try {
			switch (input.type) {
				case 'screenshot':
					return await timeStep(input.type, async () =>
						firstLookWithTree(await capture(input.window_id), input.window_id),
					)
				case 'zoom':
					return await timeStep(input.type, () => zoom(input))
				case 'ui_snapshot':
					return await timeStep(input.type, () => uiSnapshot(input))
				case 'wait_for':
					return await timeStep(input.type, () => waitFor(input, context))
				case 'batch':
					return await runSteps(input.actions, input.screenshot_id, context, false)
				default: {
					const { screenshot_id: frameId, ...item } = input
					return await runSteps([item as BatchItem], frameId, context, true)
				}
			}
		} catch (error) {
			if (error instanceof StepFailure)
				return {
					success: false,
					output: '',
					error: `computer_use failed: ${error.message}`,
				}
			throw error
		} finally {
			callSignal = undefined
		}
	}

	const tool = defineTool({
		name: COMPUTER_USE_TOOL_NAME,
		description: buildDescription(host, caps, settings, options.advisor, browserSetting),
		inputSchema: actionSchema,
		modelInputSchema: hostModelSchema(host, caps, settings, options.advisor),
		validationErrorHint: `Action requirements: ${ALL_ACTIONS.map((action) => actionRequirement(action, host, caps)).join('; ')}. A batch is {"type":"batch","actions":[...]} with at most ${settings.maxBatchActions} actions and no screenshot, zoom, ui_snapshot or batch inside.`,
		category: 'custom',
		permissions: [],
		readOnly: (input: ActionInput) => isReadOnlyInput(input),
		destructive: (input: ActionInput) => isDestructiveInput(input),
		capturesScreen,
		concurrencySafe: false,
		presentCall: (input) => ({
			kind: 'generic',
			label: label(input),
			presentation: 'activity',
		}),
		// Decided from the result alone: a host may present a finished call
		// without its input (the CLI passes `{}`). An action that only reports
		// "done" — and the screenshot that followed it, which is for the model —
		// adds nothing to the call row; observations, batches and failures do.
		presentResult: (_input, result) => {
			// The first call to work on an application says so, so a person reading the
			// conversation can see which applications this conversation has used.
			const data = isRecord(result.data) ? result.data : undefined
			const first = data?.firstUseOf
			const tail = typeof data?.timingTail === 'string' ? data.timingTail : undefined
			if (result.success && typeof first === 'string')
				return {
					kind: 'generic',
					label: `Using ${applicationName(first)}${tail ? ` · ${tail}` : ''}`,
					presentation: 'activity',
				}
			if (tail)
				return {
					kind: 'terminal',
					output: [result.success ? result.output : (result.error ?? result.output), tail]
						.filter(Boolean)
						.join('\n'),
				}
			return result.success && ACKNOWLEDGEMENT.test(result.output)
				? { kind: 'generic', label: result.output, visibility: 'hidden' }
				: undefined
		},

		async execute(input, context): Promise<ToolResult> {
			const show =
				typeof options.timings === 'function' ? options.timings() : options.timings !== false
			if (!options.onTiming && (!show || !host.withTiming)) return execute()
			const stages: ComputerUseStageTimes = {}
			const steps: ComputerUseTimingRecord['steps'][number][] = []
			const start = performance.now()
			let elapsedMs: number
			let result: ToolResult
			try {
				result = await timing.run(
					{ stages, steps },
					() =>
						host.withTiming?.((stage, ms) => {
							const current = timing.getStore()?.stages
							if (current) current[stage] = (current[stage] ?? 0) + ms
						}, execute) ?? execute(),
				)
			} finally {
				elapsedMs = performance.now() - start
				const record = { app: appKnown(input), elapsedMs, stages, steps }
				try {
					await options.onTiming?.(
						{
							...(record.app ? { app: record.app } : {}),
							elapsedMs,
							stages,
							steps,
						},
						context,
					)
				} catch {
					// Diagnostics must never change an input's outcome.
				}
			}
			if (show) {
				result.data = {
					...(isRecord(result.data) ? result.data : {}),
					timingTail: timingTail(elapsedMs, stages, steps),
				}
			}
			return result

			async function execute(): Promise<ToolResult> {
				const keptOut = await deniedAppRefusal(input, context)
				if (keptOut) return { success: false, output: '', error: keptOut }
				const tiered = await appTierRefusal(input, context)
				if (tiered) return { success: false, output: '', error: tiered }
				const shotId = 'screenshot_id' in input ? input.screenshot_id : undefined
				const before = shotId ? frames.get(shotId) : frames.latest()
				// Only what is already known: acting must not cost the host a call it would not make.
				const app = appKnown(input)
				const result = await runAction(input, context)
				if (app && result.success !== false && !appsUsed.has(app) && !isReadOnlyInput(input)) {
					appsUsed.add(app)
					result.data = {
						...(isRecord(result.data) ? result.data : {}),
						firstUseOf: app,
					}
				}
				await observe(input, before, result, context.toolUseId, app)
				return result
			}
		},
	})
	const browserQuestionPending = (app: string): boolean =>
		appTier(app) === 'view' &&
		readBrowserSetting() === 'ask' &&
		options.askBrowserWindow !== undefined &&
		!browserGranted.has(browserKey(app))
	return Object.assign(tool, {
		describeUiRef,
		appOf,
		appsOf,
		consequence,
		browserGrants: (): string[] => [...browserGranted.values()],
		revokeBrowserGrant: (app: string): boolean => browserGranted.delete(browserKey(app)),
		browserQuestionPending,
		browserAsk: (input: unknown, apps: readonly string[]): string[] =>
			isReadOnlyInput(input) ? [] : apps.filter((app) => browserQuestionPending(app)),
	})
}
