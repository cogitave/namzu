import { windowsShellOverrideProblem } from '@namzu/sdk'
import type { ScriptShellName } from '@namzu/sdk'

export type { ScriptShellName }

/** Every interpreter a script job can record, in the order they are listed to a person. */
export const SCRIPT_SHELLS: readonly ScriptShellName[] = ['bash', 'sh', 'powershell']

export function isScriptShellName(value: unknown): value is ScriptShellName {
	return value === 'bash' || value === 'sh' || value === 'powershell'
}

/**
 * The same diagnostic at creation, confirmation and fire when a chosen
 * interpreter is absent. A job recorded with one shell never runs under
 * another, so the message says what to install or set instead.
 */
export function scriptShellUnavailableReason(
	shell: ScriptShellName,
	host: { readonly platform?: NodeJS.Platform; readonly env?: NodeJS.ProcessEnv } = {},
): string {
	const platform = host.platform ?? process.platform
	const env = host.env ?? process.env
	const never = 'this job will not run under another shell'
	if (shell === 'powershell') {
		return platform === 'win32'
			? `the requested powershell shell was not found (neither pwsh nor Windows PowerShell is installed in a standard place); install PowerShell or choose another shell before confirming this job; ${never}`
			: `the requested powershell shell runs only on Windows; choose bash or sh for this machine; ${never}`
	}
	if (platform === 'win32') {
		const other = windowsShellOverrideProblem(env)
		if (other !== undefined) {
			return `NAMZU_BASH_SHELL names ${other}, which is not bash or sh, so the requested ${shell} shell is refused; point it at the full path of bash.exe or sh.exe, or unset it; ${never}`
		}
		return `the requested ${shell} shell was not found: Git Bash is not installed in a standard place (install Git for Windows, or set NAMZU_BASH_SHELL to the full path of bash.exe or sh.exe); ${never}`
	}
	return `the requested ${shell} shell is not executable on this host; install it or choose an installed shell before confirming this job`
}

/**
 * Said wherever a script is shown for confirmation when it is PowerShell: the
 * shell checker reads POSIX shells, so this text is matched only against the
 * floor and deny patterns, and the person's reading is the real check.
 */
export const POWERSHELL_REVIEW_NOTE =
	'PowerShell is not parsed by the shell checker: only the floor and deny patterns are matched against its text, so read every line before you confirm'
