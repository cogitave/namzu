import type { DoctorCheck, DoctorCheckContext, DoctorCheckResult } from '@namzu/sdk'

import { describeInstall, installLine } from '../../integrations/auto-update/install-plan.js'
import { currentInstall } from '../../integrations/auto-update/start.js'
import { type UpdateStatusInput, readUpdateStatus } from '../../integrations/auto-update/status.js'
import { CLI_VERSION } from '../../version.js'

/** The check's answer for one install; separate from the check so tests can hand it any layout. */
export function describeUpdates(input: UpdateStatusInput): DoctorCheckResult {
	const result = describeStatus(input)
	// The first thing the report says is what this copy is, so every later line has its context.
	return {
		...result,
		message: `${installLine(input.install, input.currentVersion)} ${result.message}`,
	}
}

/** A copy Namzu never replaces (source checkout, Desktop copy, npx run): the reason and the exact command. */
function describeNotApplicable(input: UpdateStatusInput): DoctorCheckResult {
	const plan = describeInstall({
		install: input.install,
		version: 'latest',
		platform: input.platform,
		home: input.home,
	})
	const lead = plan.command
		? plan.kind === 'desktop'
			? 'Update the Desktop app, or install a terminal copy with'
			: 'Run'
		: undefined
	return {
		status: 'skipped',
		message: plan.why,
		...(plan.command && lead ? { remediation: `${lead}: ${plan.command}` } : {}),
	}
}

function describeStatus(input: UpdateStatusInput): DoctorCheckResult {
	const status = readUpdateStatus(input)
	switch (status.state) {
		case 'not-applicable':
			return describeNotApplicable(input)
		case 'current':
			return { status: 'pass', message: `no newer version known (Namzu ${status.version})` }
		case 'installed':
			return {
				status: 'pass',
				message: `Namzu ${status.version} is installed; this window runs ${status.running}`,
				remediation: 'Restart Namzu to use it',
			}
		case 'available':
			return {
				status: 'pass',
				message: `Namzu ${status.latest} is available`,
				...(status.command ? { remediation: `Run: ${status.command}` } : {}),
			}
		case 'cannot-install':
			return {
				status: 'warn',
				message: `Namzu ${status.latest} is available, but ${status.reason.charAt(0).toLowerCase()}${status.reason.slice(1)} (${status.folder})${
					status.log ? ` What the installer printed is in ${status.log}` : ''
				}`,
				...(status.command ? { remediation: `Run: ${status.command}` } : {}),
			}
		case 'unmanaged':
			return {
				status: 'warn',
				message: `Namzu ${status.latest} is available, but ${status.why.charAt(0).toLowerCase()}${status.why.slice(1)}`,
				remediation: [
					status.command ? `Run: ${status.command}` : undefined,
					status.migrate ? `or move to a supported install with: ${status.migrate}` : undefined,
				]
					.filter((line): line is string => line !== undefined)
					.join(', '),
			}
		case 'failed-version':
			return {
				status: 'warn',
				message: `Namzu ${status.latest} did not work on this install. ${status.reason}${
					status.log ? ` What the installer printed is in ${status.log}` : ''
				}`,
			}
	}
}

export const updatesCheck: DoctorCheck = {
	id: 'updates.install',
	category: 'runtime',
	run: (ctx: DoctorCheckContext): Promise<DoctorCheckResult> => {
		const found = currentInstall(ctx.env as NodeJS.ProcessEnv)
		if (!found) return Promise.resolve({ status: 'skipped', message: 'no Namzu home to look in' })
		return Promise.resolve(
			describeUpdates({
				currentVersion: CLI_VERSION,
				install: found.install,
				home: found.home,
				platform: process.platform,
			}),
		)
	},
}
