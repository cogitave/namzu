import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import { platform, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	CredentialStoreError,
	assertOwnerOnlyMode,
	assertSoleOwnerSddl,
	clearAllStoredCredentials,
	clearStoredCodexCredential,
	clearStoredGeminiApiKey,
	clearStoredSubscriptionCredential,
	createDirectoryProofCache,
	credentialsPath,
	currentUserSid,
	googleApiKeyPath,
	icaclsPrivateArgs,
	readAclSddl,
	readStoredCodexCredential,
	readStoredGeminiApiKey,
	readStoredSubscriptionCredential,
	replaceStoredSubscriptionCredential,
	restrictToOwnerWindowsWith,
	strayFileTrustees,
	writeStoredCodexCredential,
	writeStoredGeminiApiKey,
	writeStoredSubscriptionCredential,
} from './credential-store.js'

const SECRET = 'oat-secret-access-value'
const REFRESH = 'oat-secret-refresh-value'

let home: string

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-cred-'))
})
afterEach(() => {
	removeTempDir(home)
})

describe('round trip', () => {
	it.skipIf(platform() !== 'win32')(
		'secures and verifies a credential beyond the Windows ordinary path limit',
		() => {
			const longHome = join(home, 'a'.repeat(80), 'b'.repeat(80), 'c'.repeat(80))
			const path = writeStoredGeminiApiKey('fixture-long-path', longHome)
			expect(path.length).toBeGreaterThan(260)
			expect(readStoredGeminiApiKey(longHome)).toBe('fixture-long-path')
			const sid = currentUserSid()
			expect(sid).not.toBeNull()
			const sddl = readAclSddl(path)
			expect(sddl).not.toBeNull()
			assertSoleOwnerSddl(sddl ?? '', sid ?? '', path)
		},
	)
	it('stores Gemini separately, privately, and removes only its key', () => {
		writeStoredSubscriptionCredential({ accessToken: SECRET }, home)
		const path = writeStoredGeminiApiKey('gemini-key', home)
		expect(path).toBe(googleApiKeyPath(home))
		expect(readStoredGeminiApiKey(home)).toBe('gemini-key')
		expect(readFileSync(credentialsPath(home), 'utf8')).not.toContain('gemini-key')
		if (platform() !== 'win32') expect(statSync(path).mode & 0o077).toBe(0)
		writeStoredSubscriptionCredential({ accessToken: 'later-subscription' }, home)
		expect(readStoredGeminiApiKey(home)).toBe('gemini-key')
		clearStoredGeminiApiKey(home)
		expect(readStoredGeminiApiKey(home)).toBeNull()
		expect(readStoredSubscriptionCredential(home)?.accessToken).toBe('later-subscription')
	})

	it('refuses an occupied Gemini lock without changing the saved key', () => {
		writeStoredGeminiApiKey('first-key', home)
		const lockPath = `${googleApiKeyPath(home)}.lock`
		writeFileSync(lockPath, 'another-owner', { mode: 0o600 })
		expect(() => writeStoredGeminiApiKey('second-key', home)).toThrow(CredentialStoreError)
		expect(() => clearStoredGeminiApiKey(home)).toThrow(CredentialStoreError)
		expect(readStoredGeminiApiKey(home)).toBe('first-key')
	})

	it('logout removes exact Gemini crash leftovers only after acquiring its lock', () => {
		writeStoredGeminiApiKey('canonical-key', home)
		const path = googleApiKeyPath(home)
		const orphan = `${path}.tmp.123.abcdef123456`
		const unrelated = `${path}.tmp.123.not-a-generated-id`
		writeFileSync(orphan, 'orphan-secret', { mode: 0o600 })
		writeFileSync(unrelated, 'leave-this-file', { mode: 0o600 })
		const lockPath = `${path}.lock`
		writeFileSync(lockPath, 'another-owner', { mode: 0o600 })
		expect(() => clearStoredGeminiApiKey(home)).toThrow(CredentialStoreError)
		expect(readFileSync(orphan, 'utf8')).toBe('orphan-secret')
		rmSync(lockPath)
		clearStoredGeminiApiKey(home)
		expect(existsSync(path)).toBe(false)
		expect(existsSync(orphan)).toBe(false)
		expect(readFileSync(unrelated, 'utf8')).toBe('leave-this-file')
	})

	it('all-subscription logout removes its own exact crash leftovers', () => {
		writeStoredSubscriptionCredential({ accessToken: SECRET }, home)
		const orphan = `${credentialsPath(home)}.tmp.456.abcdef123456`
		writeFileSync(orphan, 'orphan-subscription-secret', { mode: 0o600 })
		clearAllStoredCredentials(home)
		expect(existsSync(credentialsPath(home))).toBe(false)
		expect(existsSync(orphan)).toBe(false)
	})

	it.skipIf(platform() === 'win32')('ignores a Gemini file whose mode is not private', () => {
		const path = googleApiKeyPath(home)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, JSON.stringify({ version: 1, apiKey: 'exposed-key' }), { mode: 0o644 })
		expect(readStoredGeminiApiKey(home)).toBeNull()
	})

	it('reads back exactly what was written', () => {
		const at = writeStoredSubscriptionCredential(
			{
				accessToken: SECRET,
				refreshToken: REFRESH,
				expiresAt: 1234,
				scopes: ['a', 'b'],
			},
			home,
		)
		expect(at).toBe(credentialsPath(home))
		expect(readStoredSubscriptionCredential(home)).toEqual({
			accessToken: SECRET,
			refreshToken: REFRESH,
			expiresAt: 1234,
			scopes: ['a', 'b'],
		})
	})

	it('is absent, not thrown, when nothing was ever stored', () => {
		expect(readStoredSubscriptionCredential(home)).toBeNull()
	})

	it('is absent when the file is not JSON', () => {
		const path = credentialsPath(home)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, 'not json at all')
		expect(readStoredSubscriptionCredential(home)).toBeNull()
	})

	it('is absent when the envelope carries no access token', () => {
		const path = credentialsPath(home)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, JSON.stringify({ version: 1, subscription: { refreshToken: REFRESH } }))
		expect(readStoredSubscriptionCredential(home)).toBeNull()
	})

	it('clears, and clearing something absent is still success', () => {
		writeStoredSubscriptionCredential({ accessToken: SECRET }, home)
		clearStoredSubscriptionCredential(home)
		expect(existsSync(credentialsPath(home))).toBe(false)
		expect(() => clearStoredSubscriptionCredential(home)).not.toThrow()
	})

	it('overwrites a previous credential rather than accumulating', () => {
		writeStoredSubscriptionCredential({ accessToken: 'first' }, home)
		writeStoredSubscriptionCredential({ accessToken: 'second' }, home)
		expect(readStoredSubscriptionCredential(home)?.accessToken).toBe('second')
		const raw = readFileSync(credentialsPath(home), 'utf8')
		expect(raw).not.toContain('first')
	})

	it('keeps Claude and Codex subscriptions independent in the same private file', () => {
		writeStoredSubscriptionCredential({ accessToken: 'claude-access' }, home)
		writeStoredCodexCredential(
			{
				accessToken: 'codex-access',
				refreshToken: 'codex-refresh',
				accountId: 'account-1',
			},
			home,
		)
		expect(readStoredSubscriptionCredential(home)?.accessToken).toBe('claude-access')
		expect(readStoredCodexCredential(home)).toMatchObject({
			accessToken: 'codex-access',
			accountId: 'account-1',
		})

		clearStoredSubscriptionCredential(home)
		expect(readStoredSubscriptionCredential(home)).toBeNull()
		expect(readStoredCodexCredential(home)?.accessToken).toBe('codex-access')
		clearStoredCodexCredential(home)
		expect(existsSync(credentialsPath(home))).toBe(false)
	})

	it('conditionally replaces the exact credential a refresh used', () => {
		const expected = {
			accessToken: 'before',
			refreshToken: 'refresh-before',
			expiresAt: 1234,
			scopes: ['one', 'two'],
		}
		const replacement = {
			accessToken: 'after',
			refreshToken: 'refresh-after',
			expiresAt: 5678,
			scopes: ['one', 'two'],
		}
		writeStoredSubscriptionCredential(expected, home)

		expect(replaceStoredSubscriptionCredential(expected, replacement, home)).toEqual({
			replaced: true,
			current: replacement,
		})
		expect(readStoredSubscriptionCredential(home)).toEqual(replacement)
	})

	it('does not overwrite a credential another owner changed', () => {
		const stale = {
			accessToken: 'stale',
			refreshToken: 'stale-refresh',
			expiresAt: 1,
		}
		const winner = {
			accessToken: 'winner',
			refreshToken: 'winner-refresh',
			expiresAt: 2,
		}
		const late = {
			accessToken: 'late',
			refreshToken: 'late-refresh',
			expiresAt: 3,
		}
		writeStoredSubscriptionCredential(winner, home)
		const before = readFileSync(credentialsPath(home), 'utf8')

		expect(replaceStoredSubscriptionCredential(stale, late, home)).toEqual({
			replaced: false,
			current: winner,
		})
		expect(readFileSync(credentialsPath(home), 'utf8')).toBe(before)
		expect(readStoredSubscriptionCredential(home)).toEqual(winner)
	})

	it('treats a scopes-only rotation as a different credential', () => {
		const expected = {
			accessToken: 'same-token',
			refreshToken: 'same-refresh',
			expiresAt: 1234,
			scopes: ['old-scope'],
		}
		const winner = { ...expected, scopes: ['new-scope'] }
		writeStoredSubscriptionCredential(winner, home)

		expect(
			replaceStoredSubscriptionCredential(
				expected,
				{ ...expected, accessToken: 'late-from-old-scope' },
				home,
			),
		).toEqual({ replaced: false, current: winner })
		expect(readStoredSubscriptionCredential(home)).toEqual(winner)
	})

	it('refuses every mutation while another live owner holds the store lock', () => {
		const current = {
			accessToken: 'held-current',
			refreshToken: 'held-refresh',
		}
		writeStoredSubscriptionCredential(current, home)
		const lockPath = `${credentialsPath(home)}.lock`
		writeFileSync(lockPath, `${process.pid}:${Date.now()}:held-by-test`, {
			mode: 0o600,
		})

		expect(() =>
			replaceStoredSubscriptionCredential(current, { accessToken: 'conditional-intruder' }, home),
		).toThrow(CredentialStoreError)
		expect(() =>
			writeStoredSubscriptionCredential({ accessToken: 'unconditional-intruder' }, home),
		).toThrow(CredentialStoreError)
		expect(() => clearStoredSubscriptionCredential(home)).toThrow(CredentialStoreError)
		expect(readStoredSubscriptionCredential(home)).toEqual(current)
	})

	it('refuses to steal an old lock even when its recorded process is gone', () => {
		const lockPath = `${credentialsPath(home)}.lock`
		mkdirSync(dirname(lockPath), { recursive: true })
		// A valid platform-range PID chosen far outside ordinary CI namespaces.
		// If a host ever owns it, the store safely refuses and this fixture should
		// choose another demonstrably absent process rather than weakening the rule.
		const absentPid = 2_147_483_000
		writeFileSync(lockPath, `${absentPid}:0:abandoned-by-test`, {
			mode: 0o600,
		})
		utimesSync(lockPath, new Date(0), new Date(0))

		expect(() =>
			writeStoredSubscriptionCredential({ accessToken: 'after-abandoned-lock' }, home),
		).toThrow(/after proving no Namzu process.*remove .*\.lock/s)
		expect(readStoredSubscriptionCredential(home)).toBeNull()
		expect(existsSync(lockPath)).toBe(true)
	})

	it('ignores an incomplete candidate left before atomic lock publication', () => {
		const lockPath = `${credentialsPath(home)}.lock`
		const abandonedCandidate = `${lockPath}.candidate.999.abandoned`
		mkdirSync(dirname(lockPath), { recursive: true })
		writeFileSync(abandonedCandidate, '', { mode: 0o600 })

		expect(writeStoredSubscriptionCredential({ accessToken: 'after-candidate-crash' }, home)).toBe(
			credentialsPath(home),
		)
		expect(readStoredSubscriptionCredential(home)?.accessToken).toBe('after-candidate-crash')
		expect(existsSync(lockPath)).toBe(false)
		// Pre-publication debris is harmless and may be removed by ordinary
		// directory housekeeping; it is never mistaken for the canonical owner.
		expect(existsSync(abandonedCandidate)).toBe(true)
	})

	it('leaves no temporary file behind', () => {
		writeStoredSubscriptionCredential({ accessToken: SECRET }, home)
		// A leftover temp file would be a SECOND copy of the credential, and the
		// one whose protection nothing re-checks after the rename.
		const entries = readdirSync(dirname(credentialsPath(home)))
		expect(entries.filter((e) => e.includes('.tmp.'))).toEqual([])
		expect(entries.filter((e) => e.includes('.lock'))).toEqual([])
	})
})

describe('the file is private, and the store proves it', () => {
	it.skipIf(platform() === 'win32')('has no group or other permission bits', () => {
		writeStoredSubscriptionCredential({ accessToken: SECRET }, home)
		const mode = statSync(credentialsPath(home)).mode
		expect(mode & 0o077).toBe(0)
	})

	it.skipIf(platform() !== 'win32')(
		'grants the current account with only LocalSystem also permitted',
		() => {
			writeStoredSubscriptionCredential({ accessToken: SECRET }, home)
			// Asserted from OUTSIDE the write, against the real list the filesystem
			// ended up with. Checking only that the write did not throw would leave
			// the whole protection step deletable without a single test noticing,
			// on the platform the step exists for.
			const sddl = readAclSddl(credentialsPath(home))
			const sid = currentUserSid()
			expect(sid).not.toBeNull()
			expect(sddl).not.toBeNull()
			expect(() => assertSoleOwnerSddl(sddl as string, sid as string, 'p')).not.toThrow()
			expect(readStoredSubscriptionCredential(home)?.accessToken).toBe(SECRET)
		},
	)

	it.skipIf(platform() !== 'win32')('does not leave the directory it inherited from open', () => {
		writeStoredSubscriptionCredential({ accessToken: SECRET }, home)
		// `P` — the protected flag. Without it the file still takes whatever the
		// parent grants, which on a shared machine is the whole point missed.
		expect(readAclSddl(credentialsPath(home))).toMatch(/D:[A-Z]*P/)
	})
})

describe.skipIf(platform() !== 'win32')('real icacls on a folder with no inheritable entry', () => {
	it('removes the Administrators group and every logon-session entry from a new file', async () => {
		const { execFileSync } = await import('node:child_process')
		const { restrictToOwner } = await import('./credential-store.js')
		const icacls = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe')
		const dir = join(home, 'bare')
		mkdirSync(dir)
		// The current account may create files here (a plain grant, not inheritable), and only
		// LocalSystem inherits into children, so the new file gets the creator token's default list
		// rather than anything the parent would hand down.
		const sid = currentUserSid() as string
		execFileSync(
			icacls,
			[dir, '/inheritance:r', '/grant:r', `*${sid}:F`, '/grant:r', '*S-1-5-18:(OI)(CI)F'],
			{
				stdio: 'ignore',
				windowsHide: true,
			},
		)
		const file = join(dir, 'secret.json')
		writeFileSync(file, '{}')
		restrictToOwner(file)
		const sddl = readAclSddl(file) as string
		expect(sddl).not.toBeNull()
		expect(sddl).not.toMatch(/;BA\)/)
		expect(sddl).not.toMatch(/S-1-5-5-0-/)
		expect(sddl).not.toMatch(/S-1-5-32-544/)
	})
})

/**
 * The POSIX assertion, exercised on every platform.
 *
 * The branch that calls this only runs off Windows, so on Windows the check
 * is unreachable and a mutation deleting it kills nothing there. Testing the
 * comparison directly is what closes that: the rule is checked by whoever is
 * running the suite, whatever they are running it on.
 */
describe('assertOwnerOnlyMode', () => {
	it('accepts a file only its owner can read or write', () => {
		expect(() => assertOwnerOnlyMode(0o100600, 'p')).not.toThrow()
		expect(() => assertOwnerOnlyMode(0o100400, 'p')).not.toThrow()
	})

	it('refuses a bit granted to the group', () => {
		expect(() => assertOwnerOnlyMode(0o100640, 'p')).toThrow(CredentialStoreError)
	})

	it('refuses a bit granted to everyone else', () => {
		expect(() => assertOwnerOnlyMode(0o100604, 'p')).toThrow(CredentialStoreError)
		expect(() => assertOwnerOnlyMode(0o100666, 'p')).toThrow(CredentialStoreError)
	})

	it('refuses execute as readily as read, since either is access we did not grant', () => {
		expect(() => assertOwnerOnlyMode(0o100601, 'p')).toThrow(CredentialStoreError)
	})

	it('names the path and the mode, and nothing else', () => {
		expect(() => assertOwnerOnlyMode(0o100644, '/h/.namzu/credentials.json')).toThrow(
			/\/h\/\.namzu\/credentials\.json.*644/,
		)
	})
})

/**
 * The Windows assertion, exercised on every platform.
 *
 * `restrictToOwner` can only run where its tooling exists, and a security
 * check that is only ever executed on one operating system is a check most
 * contributors never see fail. The comparison itself is pure, so it is tested
 * everywhere — including the case that motivated writing it as a loop.
 */
describe('assertSoleOwnerSddl', () => {
	const US = 'S-1-5-21-1-2-3-1001'
	const THEM = 'S-1-1-0'

	it('accepts a protected list granting only us', () => {
		expect(() => assertSoleOwnerSddl(`D:PAI(A;;FA;;;${US})`, US, 'p')).not.toThrow()
	})

	it('accepts a differently-cased identifier', () => {
		expect(() => assertSoleOwnerSddl(`D:PAI(A;;FA;;;${US.toLowerCase()})`, US, 'p')).not.toThrow()
	})

	it('accepts the built-in Administrator account written as LA when that account is the current one', () => {
		const ADMIN = 'S-1-5-21-111-222-333-500'
		expect(() =>
			assertSoleOwnerSddl('D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;LA)', ADMIN, 'p'),
		).not.toThrow()
		expect(() =>
			assertSoleOwnerSddl('D:PAI(A;OICI;FA;;;LA)', ADMIN.toLowerCase(), 'p'),
		).not.toThrow()
	})

	it('still refuses LA when the current account is another one', () => {
		expect(() =>
			assertSoleOwnerSddl(`D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;${US})(A;OICI;FA;;;LA)`, US, 'p'),
		).toThrow(/local Administrator account/)
		// a relative id that only ends in 500 is not the built-in Administrator
		expect(() => assertSoleOwnerSddl('D:P(A;;FA;;;LA)', 'S-1-5-21-111-222-333-1500', 'p')).toThrow(
			CredentialStoreError,
		)
	})

	it('accepts the built-in Guest written as LG when that account is the current one', () => {
		expect(() =>
			assertSoleOwnerSddl('D:P(A;;FA;;;LG)', 'S-1-5-21-111-222-333-501', 'p'),
		).not.toThrow()
	})

	it.each(['SY', 'sy', 'S-1-5-18'])(
		'accepts LocalSystem (%s) beside the current account',
		(system) => {
			expect(() =>
				assertSoleOwnerSddl(`D:PAI(A;;FA;;;${system})(A;;FA;;;${US})`, US, 'p'),
			).not.toThrow()
		},
	)

	it.each(['WD', 'BU', 'AU', 'BA', 'S-1-1-0', 'S-1-5-32-544', 'S-1-5-21-1-2-3-1002'])(
		'refuses additional access for %s even beside trusted SYSTEM',
		(other) => {
			expect(() =>
				assertSoleOwnerSddl(`D:P(A;;FA;;;SY)(A;;FA;;;${US})(A;;FA;;;${other})`, US, 'p'),
			).toThrow(CredentialStoreError)
		},
	)

	it.each(['(A;;FA;;;SY)', `(A;;FA;;;SY)(A;OIIO;FA;;;${US})`])(
		'requires access on this path for the current account: %s',
		(entries) => {
			expect(() => assertSoleOwnerSddl(`D:P${entries}`, US, 'p')).toThrow(/your account/)
		},
	)

	it.each(['(OA;;FA;;;WD)', '(XA;;FA;;;WD;(true))', '(UNKNOWN;;FA;;;WD)', '(A;;FA;;;WD;extra)'])(
		'refuses unsupported or malformed ACEs instead of ignoring them: %s',
		(entry) => {
			expect(() => assertSoleOwnerSddl(`D:P(A;;FA;;;${US})${entry}`, US, 'p')).toThrow(
				CredentialStoreError,
			)
		},
	)

	it('reads the whole saved descriptor, including a following system ACL', () => {
		expect(() =>
			assertSoleOwnerSddl(
				`\uFEFFcli\r\nD:PAI(A;;FA;;;SY)(A;;FA;;;${US})S:(AU;SA;FA;;;WD)\r\n`,
				US,
				'p',
			),
		).not.toThrow()
		expect(() => assertSoleOwnerSddl(`D:P(A;;FA;;;${US})unparsed`, US, 'p')).toThrow(
			CredentialStoreError,
		)
	})

	it('refuses a second allow entry naming somebody else', () => {
		// The case a check that stopped at the first match would call private.
		expect(() => assertSoleOwnerSddl(`D:PAI(A;;FA;;;${US})(A;;FA;;;${THEM})`, US, 'p')).toThrow(
			CredentialStoreError,
		)
	})

	it('refuses an allow entry naming somebody else FIRST', () => {
		expect(() => assertSoleOwnerSddl(`D:PAI(A;;FA;;;${THEM})(A;;FA;;;${US})`, US, 'p')).toThrow(
			CredentialStoreError,
		)
	})

	it('refuses a list that still inherits from its parent', () => {
		expect(() => assertSoleOwnerSddl(`D:AI(A;;FA;;;${US})`, US, 'p')).toThrow(CredentialStoreError)
	})

	it('refuses a list with no entries at all', () => {
		expect(() => assertSoleOwnerSddl('D:P', US, 'p')).toThrow(CredentialStoreError)
	})

	it('refuses a descriptor with no discretionary list', () => {
		expect(() => assertSoleOwnerSddl('O:BAG:BA', US, 'p')).toThrow(CredentialStoreError)
	})

	it('refuses a list that only denies, granting nobody', () => {
		expect(() => assertSoleOwnerSddl(`D:PAI(D;;FA;;;${THEM})`, US, 'p')).toThrow(
			CredentialStoreError,
		)
	})

	it('tolerates a deny entry naming somebody else beside our grant', () => {
		expect(() =>
			assertSoleOwnerSddl(`D:PAI(D;;FA;;;${THEM})(A;;FA;;;${US})`, US, 'p'),
		).not.toThrow()
	})

	describe('Administrators (BA) on a file', () => {
		const file = { file: true }
		it.each(['BA', 'S-1-5-32-544'])('accepts %s beside us as a plain entry', (ba) => {
			expect(
				assertSoleOwnerSddl(`D:PAI(A;;FA;;;${ba})(A;;FA;;;${US})`, US, 'p', file)
					.administratorsAccepted,
			).toBe(true)
		})
		it('reports nothing when the group is absent', () => {
			expect(assertSoleOwnerSddl(`D:P(A;;FA;;;${US})`, US, 'p', file).administratorsAccepted).toBe(
				false,
			)
		})
		it('still refuses the group on a directory or with no options', () => {
			expect(() => assertSoleOwnerSddl(`D:P(A;;FA;;;BA)(A;;FA;;;${US})`, US, 'p')).toThrow(
				/BUILTIN\\Administrators \(BA\)/,
			)
			expect(() =>
				assertSoleOwnerSddl(`D:P(A;;FA;;;BA)(A;;FA;;;${US})`, US, 'p', { file: false }),
			).toThrow(CredentialStoreError)
		})
		it.each(['(A;OICIFA;FA;;;BA)', '(A;OICI;FA;;;BA)', '(A;IO;FA;;;BA)', '(A;ID;FA;;;BA)'])(
			'refuses an inheriting form of the group: %s',
			(entry) => {
				expect(() => assertSoleOwnerSddl(`D:P${entry}(A;;FA;;;${US})`, US, 'p', file)).toThrow(
					CredentialStoreError,
				)
			},
		)
		it('refuses BA plus an ordinary user, naming the user', () => {
			expect(() =>
				assertSoleOwnerSddl(
					`D:P(A;;FA;;;BA)(A;;FA;;;${US})(A;;FA;;;S-1-5-21-9-9-9-1002)`,
					US,
					'p',
					file,
				),
			).toThrow(/S-1-5-21-9-9-9-1002/)
		})
		it.each([
			['WD', /Everyone \(WD\)/],
			['AU', /Authenticated Users \(AU\)/],
			['BU', /Users \(BU\)/],
			['CO', /CREATOR OWNER \(CO\)/],
			['S-1-3-0', /CREATOR OWNER/],
			['IU', /Interactive/],
			['S-1-5-5-0-123456', /logon session/],
		])('refuses %s on a file beside BA', (other, name) => {
			expect(() =>
				assertSoleOwnerSddl(`D:P(A;;FA;;;BA)(A;;FA;;;${US})(A;;FA;;;${other})`, US, 'p', file),
			).toThrow(name)
		})
		it('does not claim to examine an owner, which icacls /save never writes', () => {
			expect(() =>
				assertSoleOwnerSddl(`D:P(A;;FA;;;${US})O:S-1-5-21-9-9-9-1002`, US, 'p', file),
			).not.toThrow()
		})
		it('matches the inheritance flags in any case, and needs rights', () => {
			expect(() => assertSoleOwnerSddl(`D:P(A;oi;FA;;;BA)(A;;FA;;;${US})`, US, 'p', file)).toThrow(
				CredentialStoreError,
			)
			expect(() => assertSoleOwnerSddl(`D:P(A;;;;;BA)(A;;FA;;;${US})`, US, 'p', file)).toThrow(
				CredentialStoreError,
			)
		})
		it.each([
			['DA', /Domain Admins/],
			['LA', /local Administrator/],
			['DU', /Domain Users/],
		])('names %s in words', (other, name) => {
			expect(() =>
				assertSoleOwnerSddl(`D:P(A;;FA;;;${other})(A;;FA;;;${US})`, US, 'p', file),
			).toThrow(name)
		})
		it('says file or folder in the remedy', () => {
			expect(() => assertSoleOwnerSddl(`D:P(A;;FA;;;WD)(A;;FA;;;${US})`, US, 'p')).toThrow(
				/file or folder/,
			)
		})
		it('refuses inheritance left on, object entries and a list granting us nothing', () => {
			expect(() => assertSoleOwnerSddl(`D:AI(A;;FA;;;BA)(A;;FA;;;${US})`, US, 'p', file)).toThrow(
				/inherits/,
			)
			expect(() => assertSoleOwnerSddl(`D:P(OA;;FA;;;BA)(A;;FA;;;${US})`, US, 'p', file)).toThrow(
				/unsupported/,
			)
			expect(() => assertSoleOwnerSddl('D:P(A;;FA;;;BA)(A;;FA;;;SY)', US, 'p', file)).toThrow(
				/no access granted/,
			)
			expect(() =>
				assertSoleOwnerSddl(`D:P(A;;FA;;;BA)(A;OICIIO;FA;;;${US})`, US, 'p', file),
			).toThrow(/no access granted/)
		})
	})

	it('never puts the path-holder secret in its message', () => {
		try {
			assertSoleOwnerSddl(`D:PAI(A;;FA;;;${THEM})`, US, '/home/x/.namzu/credentials.json')
			throw new Error('expected a refusal')
		} catch (err) {
			expect((err as Error).message).toContain('/home/x/.namzu/credentials.json')
			expect((err as Error).message).not.toContain(SECRET)
		}
	})
})

describe('the proof that a directory is private is not repeated for the same directory', () => {
	it('trusts a path only while it still names the directory that was proved', () => {
		const cache = createDirectoryProofCache()
		expect(cache.has('C:\\state\\projects', '1:10:100')).toBe(false)
		cache.remember('C:\\state\\projects', '1:10:100')
		expect(cache.has('C:\\state\\projects', '1:10:100')).toBe(true)
		// Deleted and created again: same path, another directory, so it is proved afresh.
		expect(cache.has('C:\\state\\projects', '1:11:200')).toBe(false)
		// Another path is not covered by this one.
		expect(cache.has('C:\\state\\other', '1:10:100')).toBe(false)
	})

	it('can forget a path and never grows without a bound', () => {
		const cache = createDirectoryProofCache(3)
		for (const name of ['a', 'b', 'c']) cache.remember(name, '1:1:1')
		cache.forget('b')
		expect(cache.has('b', '1:1:1')).toBe(false)
		expect(cache.size).toBe(2)
		for (const name of ['d', 'e', 'f', 'g']) cache.remember(name, '1:1:1')
		expect(cache.size).toBeLessThanOrEqual(3)
	})
})

describe('the Windows proof, with the machine faked', () => {
	const sid = 'S-1-5-21-1-2-3-1001'
	const LOGON = 'S-1-5-5-0-987654'
	const fakeIo = (lists: string[], directory = false) => {
		const calls: string[][] = []
		let reads = 0
		return {
			calls,
			io: {
				sid,
				directory,
				identity: `1:${Math.random()}:1`,
				runIcacls: (args: readonly string[]) => {
					calls.push([...args])
				},
				readSddl: () => lists[Math.min(reads++, lists.length - 1)] ?? null,
			},
		}
	}

	it('always removes the Administrators group in the icacls call, on a file and a directory', () => {
		for (const directory of [false, true]) {
			const args = icaclsPrivateArgs('C:\\x', sid, directory)
			expect(args).toContain('/remove:g')
			expect(args[args.indexOf('/remove:g') + 1]).toBe('*S-1-5-32-544')
			expect(args).toContain(`*${sid}:${directory ? '(OI)(CI)F' : 'F'}`)
		}
	})

	it('removes a logon session and a group left on a new file, then proves it', () => {
		const { calls, io } = fakeIo([
			`D:P(A;;FA;;;SY)(A;;FA;;;${LOGON})(A;;FA;;;BA)(A;;FA;;;${sid})`,
			`D:P(A;;FA;;;SY)(A;;FA;;;${sid})`,
		])
		restrictToOwnerWindowsWith('C:\\f', false, io)
		expect(calls).toHaveLength(2)
		expect(calls[1]?.slice(1)).toEqual(['/remove:g', `*${LOGON}`, '*S-1-5-32-544'])
	})

	it('still refuses when the removal did not take a logon session off', () => {
		const dirty = `D:P(A;;FA;;;${LOGON})(A;;FA;;;${sid})`
		const { io } = fakeIo([dirty, dirty])
		expect(() => restrictToOwnerWindowsWith('C:\\f', false, io)).toThrow(/logon session/)
	})

	it('does not strip entries from a directory; it refuses them', () => {
		const { calls, io } = fakeIo([`D:P(A;OICI;FA;;;BA)(A;OICI;FA;;;${sid})`], true)
		expect(() => restrictToOwnerWindowsWith('C:\\d', false, io)).toThrow(/Administrators/)
		expect(calls).toHaveLength(1)
	})

	it('lists only explicit allow entries other than us and SYSTEM', () => {
		expect(
			strayFileTrustees(
				`D:P(A;;FA;;;SY)(A;;FA;;;${sid})(A;;FA;;;BA)(A;;FA;;;WD)(A;;FA;;;DA)(D;;FA;;;AU)(A;OICIIO;FA;;;BU)`,
				sid,
			).sort(),
		).toEqual(['S-1-1-0', 'S-1-5-32-544'])
	})

	it('writes the Administrators notice once per path', () => {
		const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
		const ba = `D:P(A;;FA;;;BA)(A;;FA;;;${sid})`
		try {
			for (let i = 0; i < 3; i++) {
				// the removal "does not take": every read still shows the group
				restrictToOwnerWindowsWith('C:\\once', false, fakeIo([ba]).io)
			}
			expect(write).toHaveBeenCalledTimes(1)
		} finally {
			write.mockRestore()
		}
	})
})
