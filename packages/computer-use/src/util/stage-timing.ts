import { AsyncLocalStorage } from 'node:async_hooks'
import type { ComputerUseTimingStage } from '@namzu/sdk'

type TimingScope = {
	record: (stage: ComputerUseTimingStage, ms: number) => void
	nestedMs: number
}
const timing = new AsyncLocalStorage<TimingScope>()

export function withTiming<T>(record: TimingScope['record'], run: () => Promise<T>): Promise<T> {
	return timing.run({ record, nestedMs: 0 }, run)
}

export async function timeStage<T>(
	stage: ComputerUseTimingStage,
	run: () => Promise<T>,
): Promise<T> {
	const parent = timing.getStore()
	if (!parent) return run()
	const child = { record: parent.record, nestedMs: 0 }
	const start = performance.now()
	try {
		return await timing.run(child, run)
	} finally {
		const elapsed = performance.now() - start
		parent.nestedMs += elapsed
		parent.record(stage, Math.max(0, elapsed - child.nestedMs))
	}
}
