import { pickWindowTarget } from './window-target.js'

interface MainWindow {
	isDestroyed(): boolean
	isMinimized(): boolean
	restore(): void
	show(): void
	focus(): void
}

export function openMainWindow<T extends MainWindow>(options: {
	windows: [string, T][]
	pending: string[]
	focusOrder: ReadonlyMap<string, number>
	create(): void
}): T | undefined {
	const target = pickWindowTarget(options.windows, options.focusOrder, options.pending)
	if (!target) {
		options.create()
		return
	}
	if (target.isMinimized()) target.restore()
	target.show()
	target.focus()
	return target
}

export function secondInstance(
	argv: string[],
	continueFlag: string,
	continueSetup: () => void,
	open: () => void,
): void {
	if (argv.includes(continueFlag)) continueSetup()
	open()
}
