/**
 * What can be done about an update for the copy that is running: one answer, read by
 * `namzu update`, `namzu update --check`, the background updater's notice and
 * `namzu doctor`, so they never disagree. Every answer that is not "Namzu updates itself"
 * carries the reason and the exact command to run instead.
 */

import { posix, win32 } from 'node:path'

import type { InstallKind } from './install-kind.js'

/** Where the installation steps are written down; the commands in a message come first. */
export const INSTALL_DOC_URL =
	'https://github.com/bahadirarda/namzu/blob/main/docs/cli/installation.md'

export type InstallKindName = InstallKind['kind']

export interface InstallPlan {
	readonly kind: InstallKindName
	readonly root: string
	/** `namzu update` replaces this copy by itself. */
	readonly canSelfUpdate: boolean
	/** The exact command that brings this copy to `version`; null when none applies. */
	readonly command: string | null
	/** Why Namzu does not update this copy itself, or what it is; one or two sentences. */
	readonly why: string
	/** The Namzu command that moves this copy to a supported install, or null. */
	readonly migrate: string | null
}

export interface DescribeInstallInput {
	readonly install: InstallKind
	/** The version the command should bring the copy to. */
	readonly version: string
	readonly platform: NodeJS.Platform
	/** The Namzu home, which holds the installer's own prefix. */
	readonly home?: string
}

export const MIGRATE_COMMAND = 'namzu update --migrate'

function quote(value: string): string {
	if (!/[\s"'$`\\]/.test(value) || /^[A-Za-z]:\\[^\s"']*$/.test(value)) return value
	return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Where a source checkout's workspace root is: two folders above `packages/<name>`, else the root itself. */
function checkoutRoot(root: string, platform: NodeJS.Platform): string {
	const paths = platform === 'win32' ? win32 : posix
	const parent = paths.dirname(root)
	return paths.basename(parent) === 'packages' ? paths.dirname(parent) : root
}

/** The global npm command with a prefix when one is known, else the plain form. */
function npmGlobal(version: string, prefix?: string): string {
	return `npm install --global${prefix ? ` --prefix ${quote(prefix)}` : ''} @namzu/cli@${version}`
}

export function describeInstall(input: DescribeInstallInput): InstallPlan {
	const { install, version, platform, home } = input
	const root = install.root
	switch (install.kind) {
		case 'npm-global': {
			const base = npmGlobal(version, install.prefix)
			const command = install.writable
				? 'namzu update'
				: platform === 'win32'
					? base
					: `sudo ${base}`
			return {
				kind: install.kind,
				root,
				canSelfUpdate: true,
				command,
				why: install.writable
					? 'This copy was installed with npm and Namzu updates it itself.'
					: 'This copy was installed with npm in a folder Namzu cannot write to.',
				migrate: null,
			}
		}
		case 'pnpm-global': {
			// pnpm is a shell shim on Windows and cannot be started from here.
			const canSelfUpdate = platform !== 'win32'
			return {
				kind: install.kind,
				root,
				canSelfUpdate,
				command:
					canSelfUpdate && install.writable
						? 'namzu update'
						: `pnpm add --global @namzu/cli@${version}`,
				why: canSelfUpdate
					? 'This copy was installed with pnpm and Namzu updates it itself.'
					: 'This copy was installed with pnpm, which Namzu cannot start on Windows.',
				migrate: null,
			}
		}
		case 'wrapper': {
			const target = home ? npmGlobal(version, home) : npmGlobal(version)
			if (install.spec === 'local') {
				return {
					kind: install.kind,
					root,
					canSelfUpdate: false,
					command: target,
					why: `This copy was installed from local files in ${install.wrapperDir}, by a script rather than by a package manager, so Namzu cannot fetch ${version} into it.`,
					migrate: MIGRATE_COMMAND,
				}
			}
			return {
				kind: install.kind,
				root,
				canSelfUpdate: false,
				command: `npm install --prefix ${quote(install.wrapperDir)} @namzu/cli@${version}`,
				why: `This copy sits in the private folder ${install.wrapperDir}, which is not a global npm or pnpm installation, so Namzu leaves it to whoever set that folder up.`,
				migrate: MIGRATE_COMMAND,
			}
		}
		case 'development': {
			const repo = checkoutRoot(root, platform)
			return {
				kind: install.kind,
				root,
				canSelfUpdate: false,
				command: `git -C ${quote(repo)} pull && pnpm --dir ${quote(repo)} install && pnpm --dir ${quote(repo)} -r build`,
				why: `This copy runs from a source checkout at ${repo} and is never replaced by Namzu.`,
				migrate: null,
			}
		}
		case 'desktop':
			return {
				kind: install.kind,
				root,
				canSelfUpdate: false,
				command: npmGlobal(version),
				why: 'This copy belongs to Namzu Desktop and moves only when Desktop updates (Settings, About, Check for updates).',
				migrate: null,
			}
		case 'ephemeral':
			return {
				kind: install.kind,
				root,
				canSelfUpdate: false,
				command: npmGlobal(version),
				why: 'This is a one-off run from npx or a similar runner; the next run already fetches the newest version.',
				migrate: null,
			}
		case 'unknown':
			return {
				kind: install.kind,
				root,
				canSelfUpdate: false,
				command: home ? npmGlobal(version, home) : npmGlobal(version),
				why: `This copy runs from ${root}, which is not a global npm or pnpm installation or a source checkout, so it does not guess which program installed it and will not replace files it does not own.`,
				migrate: MIGRATE_COMMAND,
			}
	}
}

const KIND_LABEL: Record<InstallKindName, string> = {
	'npm-global': 'npm global',
	'pnpm-global': 'pnpm global',
	wrapper: 'private folder',
	development: 'source checkout',
	desktop: 'Desktop copy',
	ephemeral: 'one-off run',
	unknown: 'unrecognized install',
}

/** The first line of the doctor's update check: what this copy is and where it lives. */
export function installLine(install: InstallKind, version: string): string {
	return `Running: ${KIND_LABEL[install.kind]} (Namzu ${version}) from ${install.root}.`
}

/**
 * The words for a copy Namzu will not replace by itself: the reason, then the command, then
 * the way to a supported install, then where it is written down. The command comes before the link.
 */
export function describeRefusal(plan: InstallPlan, latest: string, newer = true): string {
	const lines = [
		newer
			? `Namzu ${latest} is available, but ${lowerFirst(plan.why)}`
			: `Namzu cannot install ${latest} over this copy. ${plan.why}`,
	]
	if (plan.command) lines.push(`To get it, run: ${plan.command}`)
	if (plan.migrate)
		lines.push(
			`To move this copy to a global npm installation that \`namzu update\` can keep current, run: ${plan.migrate}`,
		)
	lines.push(`Installation steps: ${INSTALL_DOC_URL}`)
	return lines.join('\n')
}

function lowerFirst(text: string): string {
	return `${text.charAt(0).toLowerCase()}${text.slice(1)}`
}
