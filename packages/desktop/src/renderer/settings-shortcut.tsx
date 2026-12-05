import { useEffect, useRef, useState } from 'react'
import {
	COMMANDS,
	COMMAND_IDS,
	type CommandId,
	type CommandShortcuts,
	commandBindings,
	commandHint,
	commandKeyAllowed,
	shortcutConflict,
} from '../shared/commands.js'
import { acceleratorFromPress, commandAccelerator, shortcutLabel } from '../shared/shortcuts.js'
import { foldSearchText } from './text-fold.js'
import { Button } from './ui/button.js'
import type { DesktopSettingsControls } from './use-desktop-settings.js'

/**
 * A box that records a key combination. Press it, then press the keys; Escape cancels. A combination
 * needs a key and at least one of Ctrl, Alt or the Windows/Command key. Clear removes the shortcut.
 */
export function ShortcutBox({
	label,
	value,
	emptyText,
	disabled,
	onChange,
	commandId,
	hint,
}: {
	label: string
	value: string
	/** What the box says while no shortcut is set. */
	emptyText: string
	disabled?: boolean
	commandId?: CommandId
	hint?: string
	onChange: (value: string) => void
}) {
	const [recording, setRecording] = useState(false)
	const box = useRef<HTMLButtonElement>(null)
	const shown =
		hint || shortcutLabel(value, /Mac/.test(globalThis.navigator?.platform ?? '')) || emptyText
	useEffect(() => {
		if (!recording) return
		const onKey = (event: KeyboardEvent) => {
			if (!commandKeyAllowed(event)) return
			event.preventDefault()
			event.stopPropagation()
			if (
				event.code === 'Escape' &&
				!event.ctrlKey &&
				!event.altKey &&
				!event.metaKey &&
				!event.shiftKey
			) {
				setRecording(false)
				box.current?.focus()
				return
			}
			const pressed = commandId ? commandAccelerator(event) : acceleratorFromPress(event)
			if (!pressed) return
			setRecording(false)
			box.current?.focus()
			if (commandId || pressed !== value) onChange(pressed)
		}
		window.addEventListener('keydown', onKey, true)
		return () => window.removeEventListener('keydown', onKey, true)
	}, [recording, value, onChange, commandId])
	return (
		<span className="settings-shortcut">
			<button
				ref={box}
				type="button"
				className="settings-config-input settings-shortcut-box"
				aria-label={`${label}: ${shown}. Press to change.`}
				data-recording={recording || undefined}
				disabled={disabled}
				onClick={() => setRecording(true)}
				onBlur={() => setRecording(false)}
			>
				{recording ? 'Press the keys…' : shown}
			</button>
			{value && (
				<Button
					type="button"
					size="sm"
					variant="ghost"
					aria-label={`Clear ${label}`}
					disabled={disabled}
					onClick={() => onChange('')}
				>
					Clear
				</Button>
			)}
		</span>
	)
}

export function CommandShortcutsSection({ settings }: { settings: DesktopSettingsControls }) {
	const [query, setQuery] = useState('')
	const [problem, setProblem] = useState<{ id: CommandId; message: string }>()
	const [saving, setSaving] = useState(false)
	const saved = settings.settings?.commandShortcuts ?? {}
	const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
	const disabled = !settings.settings || saving
	const save = async (next: CommandShortcuts) => {
		setProblem(undefined)
		setSaving(true)
		try {
			await settings.change({ commandShortcuts: next })
		} finally {
			setSaving(false)
		}
	}
	const change = (id: CommandId, value?: string) => {
		const next = { ...saved }
		if (value === undefined) delete next[id]
		else next[id] = value
		const other = shortcutConflict(id, next, mac)
		if (other) {
			setProblem({ id, message: `This shortcut is already used by ${COMMANDS[other].label}.` })
			return
		}
		void save(next)
	}
	const words = foldSearchText(query.trim()).split(/\s+/u)
	const matches = COMMAND_IDS.filter((id) => {
		const { label, scope } = COMMANDS[id]
		const text = foldSearchText(`${label} ${scope} ${commandBindings(id, mac, saved).join(' ')}`)
		return words.every((word) => text.includes(word))
	})
	return (
		<section id="setting-command-shortcuts" aria-label="Command shortcuts">
			<div className="command-shortcuts-controls">
				<input
					type="search"
					className="settings-config-input"
					aria-label="Search command shortcuts"
					placeholder="Search commands"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
				/>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					disabled={disabled || !Object.keys(saved).length}
					onClick={() => void save({})}
				>
					Reset all shortcuts
				</Button>
			</div>
			<p className="settings-help">Changes apply at once. Press Escape to cancel recording.</p>
			{matches.length === 0 && <p className="settings-help">No matching commands.</p>}
			{matches.map((id) => {
				const { label, scope } = COMMANDS[id]
				const bindings = commandBindings(id, mac, saved, true)
				const value = bindings[0] ?? ''
				return (
					<div className="command-shortcut-row" key={id} data-command={id}>
						<div>
							<div>{label}</div>
							<small>{scope}</small>
							{bindings.length > 1 && (
								<small className="command-shortcut-aliases">
									Also{' '}
									{bindings
										.slice(1)
										.map((binding) => (mac ? binding.replace('Super', 'Cmd') : binding))
										.join(', ')}
								</small>
							)}
						</div>
						<div className="command-shortcuts-controls">
							<ShortcutBox
								label={label}
								value={value}
								hint={commandHint(id, mac, saved)}
								emptyText="Unbound"
								disabled={disabled}
								commandId={id}
								onChange={(binding) => change(id, binding)}
							/>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								aria-label={`Reset ${label}`}
								disabled={disabled || saved[id] === undefined}
								onClick={() => change(id)}
							>
								Reset
							</Button>
						</div>
						{problem?.id === id && <p role="alert">{problem.message}</p>}
					</div>
				)
			})}
		</section>
	)
}
