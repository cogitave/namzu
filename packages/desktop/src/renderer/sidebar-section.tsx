import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { DesktopApi } from '../shared/protocol.js'
import {
	type SidebarFilter,
	type SidebarSectionId,
	collapsedSectionsFrom,
	sidebarFilterFrom,
} from '../shared/sidebar-sections.js'
import { ChevronDownIcon } from './icons.js'
import { rememberSidebar, sidebarSeed } from './startup-restore.js'
import './sidebar-section.css'

/**
 * One foldable group in the sidebar. The heading is a button (label and chevron) that opens and
 * closes the body; `actions` sit beside it and never fold the section. While folded, `attention`
 * puts a small dot on the heading so something that needs the person is not missed. The body is
 * hidden, not unmounted, so folding never closes a tab or changes the open conversation.
 */
export function SidebarSection({
	label,
	collapsed,
	onCollapsedChange,
	attention,
	onAttention,
	actions,
	className,
	headingClassName,
	titleClassName = 'sidebar-section-title',
	ariaLabel,
	children,
}: {
	label: string
	/** Absent: the section keeps its own state and is not remembered. */
	collapsed?: boolean
	onCollapsedChange?: (collapsed: boolean) => void
	attention?: string
	onAttention?: () => void
	actions?: ReactNode
	className?: string
	headingClassName?: string
	titleClassName?: string
	ariaLabel?: string
	children: ReactNode
}) {
	const [local, setLocal] = useState(false)
	const folded = collapsed ?? local
	const bodyId = useId()
	const toggle = () => {
		if (onCollapsedChange) onCollapsedChange(!folded)
		else setLocal(!folded)
	}
	return (
		<section className={className} aria-label={ariaLabel ?? label} data-sidebar-section={label}>
			<div
				className={`sidebar-section-head ${headingClassName ?? ''}`.trim()}
				data-sidebar-key={`heading:${label.toLowerCase()}`}
			>
				<h2 className={titleClassName}>
					<button
						type="button"
						className="sidebar-section-toggle"
						aria-expanded={!folded}
						aria-controls={bodyId}
						onClick={toggle}
					>
						<span>{label}</span>
						<ChevronDownIcon className="sidebar-section-chevron" aria-hidden="true" />
						{folded && attention && !onAttention && (
							<i className="sidebar-section-attention" title={attention} data-attention>
								<span className="sr-only">{attention}</span>
							</i>
						)}
					</button>
				</h2>
				{folded && attention && onAttention && (
					<button
						type="button"
						className="sidebar-attention-button"
						title={attention}
						aria-label="Show conversations that need you"
						onClick={onAttention}
					>
						<i className="sidebar-section-attention" data-attention />
					</button>
				)}
				{actions}
			</div>
			<div id={bodyId} className="sidebar-section-body" hidden={folded}>
				{children}
			</div>
		</section>
	)
}

/**
 * Which sidebar sections are folded. Main keeps the answer, so a restart brings it back. The
 * first frame already has it (main hands it over with the page), so a folded section never
 * paints open first; the read then confirms it. A failed read keeps what the page started with,
 * and a failed save keeps the choice for this window.
 */
export function useSidebarSections(
	api: Pick<DesktopApi, 'sidebarCollapsed' | 'setSidebarSectionCollapsed' | 'setSidebarFilter'>,
) {
	const [collapsed, setCollapsed] = useState<ReadonlySet<SidebarSectionId>>(
		() => new Set(collapsedSectionsFrom(sidebarSeed()?.collapsedSections)),
	)
	// The set as last chosen, so a quick second toggle builds on the first before a render.
	const latest = useRef(collapsed)
	latest.current = collapsed
	useEffect(() => {
		if (!api.sidebarCollapsed) return
		let current = true
		void api
			.sidebarCollapsed()
			.then((ids) => {
				if (!current) return
				const next = collapsedSectionsFrom(ids)
				rememberSidebar({ collapsedSections: next })
				latest.current = new Set(next)
				setCollapsed(latest.current)
			})
			.catch(() => {})
		return () => {
			current = false
		}
	}, [api])
	const setSectionCollapsed = useCallback(
		(id: SidebarSectionId, next: boolean) => {
			const copy = new Set(latest.current)
			if (next) copy.add(id)
			else copy.delete(id)
			latest.current = copy
			rememberSidebar({ collapsedSections: [...copy] })
			setCollapsed(copy)
			void api.setSidebarSectionCollapsed?.(id, next).catch(() => {})
		},
		[api],
	)
	const [filter, setFilter] = useState(() => sidebarFilterFrom(sidebarSeed()?.sidebarFilter))
	const setRecentsFilter = (next: SidebarFilter) => {
		setFilter(next)
		rememberSidebar({ sidebarFilter: next })
		void api.setSidebarFilter?.(next).catch(() => {})
	}
	return { collapsed, setSectionCollapsed, filter, setRecentsFilter }
}
