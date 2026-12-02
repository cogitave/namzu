import { useEffect, useSyncExternalStore } from 'react'
import type { DesktopApi } from '../shared/protocol.js'
import type {
	ScheduleActionName,
	ScheduleJobsView,
	ScheduleServiceAnswer,
} from '../shared/schedule-protocol.js'
import { plainErrorText } from './plain-error.js'
import { railMark } from './schedule-model.js'
import { viewState } from './view-state.js'

/**
 * The renderer's one view of the schedule: the job list and the service state. The sidebar's mark and
 * the Scheduled page read the same snapshot, so a pause on the page clears the mark at once. It reads
 * only (`scheduleJobs`, `scheduleService`); the actions go through `runScheduleAction`, which asks the
 * engine and then reads again. Nothing here starts a scheduler.
 */

type Bridge = Pick<DesktopApi, 'scheduleJobs' | 'scheduleService' | 'scheduleAction'>

export interface ScheduleSnapshot {
	/** Undefined until the first answer; false when the engine cannot say (no screen, no mark). */
	supported: boolean | undefined
	jobs: ScheduleJobsView | undefined
	service: ScheduleServiceAnswer | null | undefined
	error: string | undefined
	loaded: boolean
}

/**
 * Whether the engine answered last time, kept for the next start. The sidebar draws its Scheduled row on the
 * first frame from this, so the rows under it do not move down when the first answer arrives.
 */
const REMEMBERED_KEY = 'namzu.schedule-supported'
function rememberedSupport(): boolean | undefined {
	try {
		const value = viewState.getItem(REMEMBERED_KEY)
		return value === 'true' ? true : value === 'false' ? false : undefined
	} catch {
		return undefined
	}
}
function remember(supported: boolean | undefined): void {
	if (supported === undefined) return
	try {
		viewState.setItem(REMEMBERED_KEY, String(supported))
	} catch {}
}

let snapshot: ScheduleSnapshot = {
	supported: rememberedSupport(),
	jobs: undefined,
	service: undefined,
	error: undefined,
	loaded: false,
}
const listeners = new Set<() => void>()
const set = (next: Partial<ScheduleSnapshot>) => {
	snapshot = { ...snapshot, ...next }
	if ('supported' in next) remember(next.supported)
	for (const l of listeners) l()
}

let latest = 0
/** Reads the list and the service again; only the newest read may answer. */
export async function refreshSchedule(bridge: Partial<Bridge> | undefined): Promise<void> {
	if (!bridge?.scheduleJobs) return set({ supported: false, loaded: true })
	const mine = ++latest
	try {
		const [jobs, service] = await Promise.all([
			bridge.scheduleJobs(),
			bridge.scheduleService ? bridge.scheduleService().catch(() => null) : Promise.resolve(null),
		])
		if (mine !== latest) return
		if (jobs === null)
			return set({ supported: false, jobs: undefined, loaded: true, error: undefined })
		set({ supported: true, jobs, service, loaded: true, error: undefined })
	} catch (failure) {
		if (mine !== latest) return
		// An answer that fails keeps what was shown; the page says why it could not be refreshed.
		set({
			supported: snapshot.supported ?? true,
			loaded: true,
			error: plainErrorText(failure, 'read the scheduled tasks'),
		})
	}
}

/** The sidebar's mark: a run waits for the person, or a task failed. Drawn only where the engine answers. */
export const scheduleMark = (s: ScheduleSnapshot): boolean =>
	s.supported === true && railMark(s.jobs?.jobs)

export interface ActionResult {
	ok: boolean
	message: string
}

/** One action on one job through the engine's own rules, then a fresh read. A refusal is a result, not a throw. */
export async function runScheduleAction(
	bridge: Partial<Bridge> | undefined,
	action: ScheduleActionName,
	id: string,
): Promise<ActionResult> {
	if (!bridge?.scheduleAction)
		return { ok: false, message: 'This version of Namzu cannot change scheduled tasks from here.' }
	try {
		const answer = await bridge.scheduleAction(action, id)
		if (!answer)
			return {
				ok: false,
				message: 'This version of Namzu cannot change scheduled tasks from here.',
			}
		await refreshSchedule(bridge)
		return { ok: answer.ok, message: answer.message }
	} catch (failure) {
		return { ok: false, message: plainErrorText(failure, 'change the scheduled task') }
	}
}

const subscribe = (l: () => void) => {
	listeners.add(l)
	return () => listeners.delete(l)
}
const read = () => snapshot

/** Slow while only the sidebar's mark needs it, quick while the page is open. */
const IDLE_MS = 30_000
const OPEN_MS = 5_000

/**
 * The snapshot, kept fresh while a component uses it. The first user reads at once, and the window
 * coming back into focus reads again.
 */
export function useSchedule(bridge: Partial<Bridge> | undefined, open = false): ScheduleSnapshot {
	const value = useSyncExternalStore(subscribe, read)
	useEffect(() => {
		void refreshSchedule(bridge)
		const timer = setInterval(() => void refreshSchedule(bridge), open ? OPEN_MS : IDLE_MS)
		const focus = () => void refreshSchedule(bridge)
		window.addEventListener('focus', focus)
		return () => {
			clearInterval(timer)
			window.removeEventListener('focus', focus)
		}
	}, [bridge, open])
	return value
}

/** For tests: forget everything read. */
export function resetScheduleStore(): void {
	latest++
	snapshot = {
		supported: undefined,
		jobs: undefined,
		service: undefined,
		error: undefined,
		loaded: false,
	}
	for (const l of listeners) l()
}
