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
	preferred?: string
	create(): void
}): T | undefined {
	const live = options.windows.filter(
		([id, window]) => !window.isDestroyed() && !options.pending.includes(id),
	)
	const target = (live.find(([id]) => id === options.preferred) ?? live[0])?.[1]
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
