import { Slider } from '@base-ui/react/slider'
import type { ReasoningEffort } from '@namzu/sdk'
import { ChevronRight } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import type { HarnessView } from '../shared/protocol.js'
import {
	EngineChip,
	type EngineSurfaceControl,
	SurfaceCaption,
	SurfaceSwitch,
} from './harness-picker.js'
import { LoaderCircleIcon } from './icons.js'
import { effortLabel } from './model-choice.js'
import { Switch } from './settings-row.js'
import './composer-effort-panel.css'

/** The stop that is the model's own default, or -1 when it has none among the offered levels. */
export function defaultStop(
	levels: readonly ReasoningEffort[],
	defaultValue: ReasoningEffort | undefined,
): number {
	return defaultValue ? levels.indexOf(defaultValue) : -1
}

export interface ScaleLabel {
	level: ReasoningEffort
	text: string
	/** Position along the slider, 0 to 100. */
	at: number
	current: boolean
}

/**
 * The names printed under the slider. A short scale names every stop; a long one would run its names
 * together, so it names the two ends and the stop in force.
 */
export function effortScale(levels: readonly ReasoningEffort[], position: number): ScaleLabel[] {
	const last = levels.length - 1
	return levels.flatMap((level, stop) =>
		levels.length <= 5 ||
		stop === position ||
		((stop === 0 || stop === last) && Math.abs(stop - position) > 1)
			? [
					{
						level,
						text: effortLabel(level),
						at: last <= 0 ? 0 : (stop / last) * 100,
						current: stop === position,
					},
				]
			: [],
	)
}

/** What a screen reader hears at a stop; the default stop says so, as the reset icon once did. */
export function effortValueText(
	levels: readonly ReasoningEffort[],
	position: number,
	defaultValue: ReasoningEffort | undefined,
	fallback: string,
): string {
	const level = levels[position]
	if (!level) return fallback
	return position === defaultStop(levels, defaultValue)
		? `${effortLabel(level)} (default)`
		: effortLabel(level)
}

/**
 * The effort popover body: a stop per level the model offers, and a way into the model list.
 * Every move commits at once, like the menus around it. Double-clicking the slider returns to the
 * model's default.
 */
export function ComposerEffortPanel({
	variant = 'panel',
	scope,
	modelLabel,
	levels,
	value,
	defaultValue,
	loading,
	disabled,
	onChange,
	onShowModels,
	onUnavailable,
	engine,
	hypermode,
}: {
	/**
	 * `inline` is the control under the model list: a name, the level in force and the slider, with
	 * no way into the model list or the engine of its own, and it never takes the keyboard.
	 */
	variant?: 'panel' | 'inline'
	/** Identifies the model and conversation the levels belong to. */
	scope: string
	modelLabel: string
	/** Offered levels, easiest first. */
	levels: readonly ReasoningEffort[]
	/** The level in force: the saved one, else the model's default. */
	value?: ReasoningEffort
	defaultValue?: ReasoningEffort
	/** The model's settings are still being read. */
	loading: boolean
	disabled: boolean
	onChange: (effort: ReasoningEffort | undefined) => void
	onShowModels?: () => void
	/** The model turned out to offer no choice of effort. */
	onUnavailable?: () => void
	/**
	 * Hypermode, for this conversation and at any level. Absent where the composer offers none.
	 * `blocked` says why the switch cannot be turned on (dynamic workflows are off in Settings).
	 */
	hypermode?: { on: boolean; onChange: (on: boolean) => void; blocked?: string }
	/** The engine in force and the way into the engine view; absent where engines are not offered. */
	engine?: {
		id: HarnessView['selected']
		label: string
		disabled: boolean
		onOpen: () => void
		surface?: EngineSurfaceControl
	}
}) {
	const slider = useRef<HTMLDivElement>(null)
	const inline = variant === 'inline'
	const unavailable = !loading && levels.length < 2
	useEffect(() => {
		if (unavailable) onUnavailable?.()
	}, [unavailable, onUnavailable])
	// The slider takes the keyboard whenever it appears, so arrows work straight away; it is absent
	// while the levels are still being read. The popup reclaims focus when the control that was
	// clicked to get here unmounts, so focus is placed again once that has settled.
	useEffect(() => {
		if (loading || inline) return
		const input = slider.current?.querySelector<HTMLElement>('input[type="range"]')
		input?.focus({ preventScroll: true })
		const frame = requestAnimationFrame(() => {
			if (document.activeElement !== input) input?.focus({ preventScroll: true })
		})
		return () => cancelAnimationFrame(frame)
	}, [loading, inline])
	const index = value ? Math.max(0, levels.indexOf(value)) : 0
	const label = value ? effortLabel(value) : 'Model default'
	const defaultIndex = defaultStop(levels, defaultValue)
	const helpId = `${useId()}-mode-help`
	const modeRow = hypermode && (
		<div className="composer-effort-mode">
			<span className="composer-effort-mode-text">
				<span className="composer-effort-mode-name">Hypermode</span>
				{/* The name says enough; a line under it appears only when the switch cannot be turned on. */}
				{hypermode.blocked && (
					<span className="composer-effort-mode-help" id={helpId}>
						{hypermode.blocked}
					</span>
				)}
			</span>
			<Switch
				label="Hypermode"
				checked={hypermode.on && !hypermode.blocked}
				disabled={disabled || (hypermode.blocked !== undefined && !hypermode.on)}
				describedBy={hypermode.blocked ? helpId : undefined}
				// While blocked the switch reads off, so a click can only clear a stored yes.
				onChange={(value) => hypermode.onChange(hypermode.blocked ? false : value)}
			/>
		</div>
	)
	// A model with no choice of effort has no slider, but the mode is still offered.
	if (inline && unavailable) {
		return modeRow ? (
			<div className="composer-effort-panel" data-variant="inline" data-scope={scope}>
				{modeRow}
			</div>
		) : null
	}
	return (
		<div
			className="composer-effort-panel"
			data-variant={inline ? 'inline' : undefined}
			data-scope={scope}
			data-unset={!value || undefined}
		>
			<div className="composer-effort-header">
				{inline ? (
					<div className="composer-effort-title">
						<span
							className="composer-effort-heading"
							title="Lower is faster. Higher thinks longer."
						>
							Reasoning effort
						</span>
						<output className="composer-effort-value" aria-live="polite">
							{label}
						</output>
					</div>
				) : (
					<div className="composer-effort-title">
						<output className="composer-effort-value" aria-live="polite">
							{label}
						</output>
						<button type="button" className="composer-effort-model" onClick={onShowModels}>
							<span>{modelLabel}</span>
							<ChevronRight aria-hidden="true" />
							<span className="sr-only">, change model</span>
						</button>
					</div>
				)}
				{!inline && engine && (
					<span className="engine-controls">
						<EngineChip
							engine={engine.id}
							label={engine.label}
							disabled={engine.disabled}
							onClick={engine.onOpen}
						/>
						{engine.surface && (
							<SurfaceSwitch
								value={engine.surface.value}
								onChange={engine.surface.onChange}
								disabled={engine.surface.disabled}
								reason={engine.surface.reason}
							/>
						)}
					</span>
				)}
			</div>
			{!inline && engine?.surface && (
				<SurfaceCaption
					reason={engine.surface.reason}
					opensImmediately={engine.surface.opensImmediately}
				/>
			)}
			{loading ? (
				<output className="composer-effort-status">
					<LoaderCircleIcon className="composer-effort-spinner" aria-hidden="true" />
					Loading effort levels…
				</output>
			) : (
				<>
					<Slider.Root
						ref={slider}
						className="composer-effort-slider"
						min={0}
						max={Math.max(1, levels.length - 1)}
						step={1}
						value={index}
						disabled={disabled}
						onValueChange={(next) => {
							const level = levels[next]
							if (level && level !== value) onChange(level)
						}}
					>
						<Slider.Control
							className="composer-effort-control"
							onDoubleClick={() => {
								if (!disabled) onChange(undefined)
							}}
							// Keyboard users have no double-click, so Backspace or Delete resets as well.
							onKeyDown={(event) => {
								if (disabled || (event.key !== 'Backspace' && event.key !== 'Delete')) return
								event.preventDefault()
								onChange(undefined)
							}}
						>
							<Slider.Track className="composer-effort-track">
								<Slider.Indicator className="composer-effort-fill" />
								<span className="composer-effort-stops" aria-hidden="true">
									{levels.map((level, stop) => (
										<i
											key={level}
											className="composer-effort-stop"
											data-passed={stop <= index || undefined}
											data-default={stop === defaultIndex || undefined}
											style={{ left: `${(stop / Math.max(1, levels.length - 1)) * 100}%` }}
										/>
									))}
								</span>
								<Slider.Thumb
									className="composer-effort-thumb"
									aria-label="Effort"
									getAriaValueText={(_formatted, position) =>
										effortValueText(levels, position, defaultValue, label)
									}
								/>
							</Slider.Track>
						</Slider.Control>
					</Slider.Root>
					<div className="composer-effort-scale" aria-hidden="true">
						{effortScale(levels, index).map((item, order, all) => (
							<span
								key={item.level}
								className="composer-effort-scale-name"
								data-current={item.current || undefined}
								data-edge={order === 0 ? 'start' : order === all.length - 1 ? 'end' : undefined}
								style={{ left: `${item.at}%` }}
							>
								{item.text}
							</span>
						))}
					</div>
					{!inline && (
						<p className="composer-effort-hint">Lower is faster. Higher thinks longer.</p>
					)}
				</>
			)}
			{modeRow}
		</div>
	)
}
