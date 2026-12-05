import type { ScheduleSpec } from '@namzu/sdk'

export function storedScheduleTimeZone(spec: ScheduleSpec | undefined): string | undefined {
	return spec?.kind === 'cron' || spec?.kind === 'at' ? spec.tz : undefined
}
