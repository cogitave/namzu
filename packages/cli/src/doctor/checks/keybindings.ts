import { existsSync } from 'node:fs'
import type { DoctorCheck, DoctorCheckResult } from '@namzu/sdk'

import { keybindingsPath, loadKeybindings } from '../../tui/keybindings.js'

/** Whether the keybindings file reads cleanly; entries it cannot use are listed. */
export function describeKeybindings(file: string): DoctorCheckResult {
	if (!existsSync(file)) {
		return {
			status: 'pass',
			message: 'No keybindings file; every key has its default. /keybindings makes one.',
		}
	}
	const { overrides, warnings } = loadKeybindings(file)
	if (warnings.length === 0) {
		return {
			status: 'pass',
			message: `Keybindings file ${file} changes ${overrides.size} shortcut(s).`,
		}
	}
	return {
		status: 'warn',
		message: `Keybindings file ${file} has entries that are ignored: ${warnings.join(' ')}`,
		remediation:
			'Run /keybindings, fix or remove those entries and save. The defaults work meanwhile.',
	}
}

export function keybindingsCheck(): DoctorCheck {
	return {
		id: 'runtime.keybindings-file',
		category: 'runtime',
		run: async (): Promise<DoctorCheckResult> => describeKeybindings(keybindingsPath()),
	}
}
