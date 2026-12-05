import type { ReactNode } from 'react'
import { CopyButton } from './copy-button.js'
import { GitForkIcon, RefreshIcon } from './icons.js'
import './message-actions.css'
import { Button } from './ui/button.js'
import { Tooltip, TooltipPopup, TooltipTrigger } from './ui/tooltip.js'

export function ForkMessageAction({ onFork, reason }: { onFork: () => void; reason?: string }) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						size="icon-xs"
						variant="ghost-muted"
						aria-label="Fork from here"
						aria-disabled={reason ? true : undefined}
						onClick={() => {
							if (!reason) onFork()
						}}
					/>
				}
			>
				<GitForkIcon aria-hidden="true" />
			</TooltipTrigger>
			<TooltipPopup>{reason ?? 'Fork from here'}</TooltipPopup>
		</Tooltip>
	)
}

/** Settled answer actions share one quiet, stable row. */
export function MessageActions({
	text,
	children,
	onRetry,
	retryLabel = 'Retry',
	retryTooltip = 'Retry: ask the same thing again',
	retryDisabled,
	copyLabel,
	after,
	lead,
	className,
}: {
	text: string
	children?: ReactNode
	/** Present only on the newest reply once it has settled: asks the same thing again. */
	onRetry?: () => void
	/** The accessible name of the retry icon; a failed reply names the model it will use. */
	retryLabel?: string
	retryTooltip?: string
	retryDisabled?: boolean
	/** The accessible name of the copy icon. */
	copyLabel?: string
	/** Quiet items that follow Copy on the same row and share its baseline. */
	after?: ReactNode
	/** Leads the row, as a settled reply's time does. */
	lead?: ReactNode
	className?: string
}) {
	return (
		<div className={className ? `message-actions ${className}` : 'message-actions'}>
			{lead}
			{children}
			{onRetry && (
				<Tooltip>
					<TooltipTrigger
						render={
							<Button
								size="icon-xs"
								variant="ghost-muted"
								className="message-retry-button size-6"
								aria-label={retryLabel}
								disabled={retryDisabled}
								onClick={onRetry}
							/>
						}
					>
						<RefreshIcon aria-hidden="true" />
					</TooltipTrigger>
					<TooltipPopup>{retryTooltip}</TooltipPopup>
				</Tooltip>
			)}
			<CopyButton text={text} label={copyLabel} />
			{after}
		</div>
	)
}
