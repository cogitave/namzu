/**
 * The worktree behind `namzu --worktree [name]`: the managed worktree the interactive session
 * starts in. A name that already has a worktree reuses it, so the same flag comes back to the same
 * checkout; otherwise one is made the way `namzu worktree create` makes it (hooks, branch prefix,
 * base ref, sparse and linked folders).
 */

import { decideHeadlessTrust } from '../../permissions/headless-trust.js'
import { terminalDisplayText } from '../../tui/terminal-display.js'
import { openWorktreeHookRuntime } from './hook-host.js'
import { openManagedWorktrees } from './managed.js'
import { projectFilesDeclaringWorktreeCreate } from './untrusted-hook.js'

export interface LaunchWorktree {
	readonly label: string
	readonly path: string
	readonly branch: string
	/** False when the name already had a worktree and it was reused. */
	readonly created: boolean
	readonly discardIfUnused?: () => Promise<boolean>
}

export class LaunchWorktreeError extends Error {}

/** Find or make the worktree for a launch. `name` absent asks for a generated one. */
export async function prepareLaunchWorktree(
	cwd: string,
	name: string | undefined,
	say: (line: string) => void,
): Promise<LaunchWorktree> {
	const trust = decideHeadlessTrust({ cwd, trustFlag: false })
	if (!trust.allowed) {
		const declaring = projectFilesDeclaringWorktreeCreate(cwd)
		if (declaring.length > 0) {
			throw new LaunchWorktreeError(
				terminalDisplayText(
					`${declaring.join(' and ')} declares a worktree_create hook, and this folder is not trusted, so the hook would not run and Namzu would make a Git worktree instead of it. Nothing was created.\nRun \`namzu\` here once and accept the trust prompt, then run this command again.`,
				),
			)
		}
	}
	const { loadBootstrapConfigWithProvenance, loadConfigWithProvenance } = await import(
		'../../config/load.js'
	)
	const config = trust.allowed
		? loadConfigWithProvenance({ cwd: trust.cwd }).config
		: loadBootstrapConfigWithProvenance({}).config
	const notice = (line: string): void => say(terminalDisplayText(line))
	const hookRuntime = await openWorktreeHookRuntime(config, cwd, notice)
	try {
		const manager = await openManagedWorktrees(cwd, {
			...(hookRuntime.hooks
				? { hooks: hookRuntime.hooks.host, onNotice: hookRuntime.hooks.onNotice }
				: { onNotice: notice }),
		})
		if (name !== undefined) {
			const existing = await manager.inspect(name)
			if (existing) return { ...existing, created: false }
		}
		try {
			const made = await manager.create(name)
			return {
				label: made.label,
				path: made.path,
				branch: made.branch,
				created: true,
				...(made.discardIfUnused ? { discardIfUnused: made.discardIfUnused } : {}),
			}
		} catch (cause) {
			// Another launch with the same name won the race: use what it made.
			if (name !== undefined && /already exists|already being created/.test(String(cause))) {
				// The other launch may still be making it: look again for a while.
				for (let attempt = 0; attempt < 300; attempt++) {
					const existing = await manager.inspect(name)
					if (existing) return { ...existing, created: false }
					await new Promise((resolve) => setTimeout(resolve, 100))
				}
			}
			throw cause
		}
	} finally {
		await hookRuntime.close().catch(() => undefined)
	}
}
