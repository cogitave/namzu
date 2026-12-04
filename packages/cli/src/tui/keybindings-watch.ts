import { type FSWatcher, watch as fsWatch } from 'node:fs'
import { basename, dirname } from 'node:path'

import { type KeybindingsResult, loadKeybindings } from './keybindings.js'
import { setKeyOverrides } from './keymap.js'

export type WatchFn = (dir: string, onChange: (name: string | null) => void) => { close(): void }

const defaultWatch: WatchFn = (dir, onChange) => {
	const w: FSWatcher = fsWatch(dir, (_event, name) => onChange(name === null ? null : String(name)))
	w.on('error', () => {})
	return w
}

export interface KeybindingsWatchOptions {
	readonly file: string
	/** Called after the first load and after every reload, with what the file said. */
	readonly onLoad: (result: KeybindingsResult) => void
	readonly watch?: WatchFn
	/** How long a burst of saves settles before one reload. */
	readonly debounceMs?: number
}

/** Load the file now, apply it, and apply it again whenever it is saved. Returns a stop function. */
export function startKeybindings(opts: KeybindingsWatchOptions): { reload(): void; stop(): void } {
	const reload = (): void => {
		const result = loadKeybindings(opts.file)
		setKeyOverrides(result.overrides)
		opts.onLoad(result)
	}
	reload()
	let timer: ReturnType<typeof setTimeout> | undefined
	let watcher: { close(): void } | undefined
	try {
		watcher = (opts.watch ?? defaultWatch)(dirname(opts.file), (name) => {
			if (name !== null && name !== basename(opts.file)) return
			if (timer) clearTimeout(timer)
			timer = setTimeout(reload, opts.debounceMs ?? 100)
		})
	} catch {
		// A home that cannot be watched still gets the load at start and /keybindings.
	}
	return {
		reload,
		stop() {
			if (timer) clearTimeout(timer)
			try {
				watcher?.close()
			} catch {}
		},
	}
}
