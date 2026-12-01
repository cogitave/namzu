/**
 * A script job records its shell (bash, sh or powershell). These tests hold
 * the parts that do not need a Windows host: the reason a missing shell
 * gives, the digest that binds the shell, the check a PowerShell script gets,
 * and the refusal to run under another shell. Windows resolution itself is
 * covered with injected probes in the SDK's command-shell tests.
 */
import { describe, expect, it } from 'vitest'
import { compileScriptCheckPolicy, expandPermissions } from '../policy.js'
import { verifyScheduledScript } from '../script-check.js'
import { isScriptShellName, scriptShellUnavailableReason } from '../script-shell.js'
import { jobSecurityDigest } from '../store/jobs.js'
import type { ScheduleJob } from '../types.js'

const policy = compileScriptCheckPolicy(expandPermissions({ rules: {}, unmatched: 'deny' }), {
	layers: [],
	namzuHome: '/home/u/.namzu',
})

describe('the reason a recorded shell is missing', () => {
	it('names Git Bash and the variable on Windows, and promises no substitution', () => {
		const text = scriptShellUnavailableReason('bash', { platform: 'win32', env: {} })
		expect(text).toMatch(/Git for Windows/)
		expect(text).toMatch(/NAMZU_BASH_SHELL/)
		expect(text).toMatch(/will not run under another shell/)
	})

	it('says an override that is not bash or sh is refused', () => {
		const text = scriptShellUnavailableReason('sh', {
			platform: 'win32',
			env: { NAMZU_BASH_SHELL: 'C:\\Windows\\System32\\cmd.exe' },
		})
		expect(text).toMatch(/names cmd, which is not bash or sh/)
	})

	it('says powershell is not on this machine, or runs only on Windows', () => {
		expect(scriptShellUnavailableReason('powershell', { platform: 'win32' })).toMatch(
			/neither pwsh nor Windows PowerShell/,
		)
		expect(scriptShellUnavailableReason('powershell', { platform: 'linux' })).toMatch(
			/only on Windows/,
		)
	})

	it('keeps the POSIX wording', () => {
		expect(scriptShellUnavailableReason('sh', { platform: 'linux' })).toMatch(
			/requested sh shell is not executable/,
		)
	})

	it('knows the three names and nothing else', () => {
		expect(['bash', 'sh', 'powershell'].every(isScriptShellName)).toBe(true)
		expect(['cmd', 'pwsh', '', undefined].some(isScriptShellName)).toBe(false)
	})
})

describe('the confirmation digest binds the shell', () => {
	function job(shell: 'bash' | 'sh' | 'powershell'): ScheduleJob {
		return {
			v: 3,
			kind: 'schedule-job',
			id: 'j',
			name: 'j',
			revision: 0,
			createdAt: 'x',
			updatedAt: 'x',
			createdBy: { surface: 'cli' },
			prompt: '',
			runKind: 'script',
			script: { body: 'echo hi', shell, timeoutMs: 1000 },
			folder: { canonical: '/p' },
			permissions: { rules: {}, unmatched: 'deny' },
			schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'UTC' },
			budget: {},
			projectDigest: 'd',
		} as unknown as ScheduleJob
	}

	it('changes when only the shell changes, so the job needs confirming again', () => {
		const digests = new Set(
			['bash', 'sh', 'powershell'].map((s) => jobSecurityDigest(job(s as 'bash'))),
		)
		expect(digests.size).toBe(3)
	})
})

describe('a PowerShell script is checked as text', () => {
	it('is accepted when nothing in it trips the floor or a deny rule', () => {
		const typical = [
			'$x = Get-Date',
			'Write-Output "now: $x"',
			'if ($x -gt 0) { Write-Output "yes" } else { Write-Output "no" }',
			'Get-Content .\\log.txt | Where-Object { $_ -match "ERR" } | ForEach-Object { $_.Trim() }',
			'$env:FOO = "bar"; (Get-Item .).FullName',
		].join('\n')
		expect(verifyScheduledScript(typical, 'powershell', policy)).toEqual({ ok: true })
		expect(
			verifyScheduledScript('Get-ChildItem | Select-Object -First 3', 'powershell', policy).ok,
		).toBe(true)
	})

	it('is refused when a line trips the scheduled-run floor', () => {
		const result = verifyScheduledScript('Write-Output hi\nrm -rf /\n', 'powershell', policy)
		expect(result.ok).toBe(false)
	})

	it('is refused when a line matches a deny rule, naming the line', () => {
		const denying = compileScriptCheckPolicy(
			expandPermissions({ rules: { bash: { 'npm publish*': 'deny' } }, unmatched: 'deny' }),
			{ layers: [], namzuHome: '/home/u/.namzu' },
		)
		const result = verifyScheduledScript(
			'Write-Output hi\nnpm publish --tag x\n',
			'powershell',
			denying,
		)
		expect(result.ok).toBe(false)
		expect(result.reason).toContain('npm publish')
	})
})
