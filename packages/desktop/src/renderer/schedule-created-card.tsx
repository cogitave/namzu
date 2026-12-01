import { ClockIcon } from './icons.js'
import { OPEN_SCHEDULED_EVENT } from './schedule-open.js'
import { refreshSchedule } from './schedule-store.js'
import './composer-skill-save.css'

/**
 * The line a confirmed task leaves in the conversation: its name, whether it was created paused,
 * and a link to the task in the Scheduled page. The task is saved by the host before this line
 * exists; opening the page reads the list again so the new task is there.
 */
export function ScheduleCreatedCard({
	name,
	paused,
}: { name: string; paused?: boolean | undefined }) {
	return (
		<section
			className="skill-saved-card"
			aria-label={`Scheduled task ${name}`}
			data-kind="schedule-created"
		>
			<ClockIcon aria-hidden="true" className="skill-saved-icon" />
			<span className="skill-saved-text">
				<span className="skill-saved-title">Scheduled task "{name}"</span>
				<span className="skill-saved-note">
					{paused === undefined
						? 'Created. Its page shows when it runs next.'
						: paused
							? 'Created paused. Resume it from the Scheduled page when you want it to run.'
							: 'Created. It runs on its schedule with the permissions you confirmed.'}
				</span>
			</span>
			<button
				type="button"
				className="skill-saved-link"
				onClick={() => {
					void refreshSchedule(window.namzu)
					window.dispatchEvent(new CustomEvent(OPEN_SCHEDULED_EVENT, { detail: { name } }))
				}}
			>
				Open in Scheduled
			</button>
		</section>
	)
}
