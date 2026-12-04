/**
 * The removed credential source is explained where someone would look for it.
 *
 * A user whose key lived only in the removed daemon's secrets file does not get
 * an error when it goes — they get an absence: discovery returns nothing and
 * the picker opens as though they never had a credential. `doctor` is the
 * command reached for at that moment, so the explanation has to be there.
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const discoverProviders = vi.fn()
vi.mock('../../integrations/providers/discover.js', () => ({
	discoverProviders: (options: unknown) => discoverProviders(options),
}))

const { credentialSourcesCheck } = await import('./credentials.js')

const ctx = { cwd: '/tmp', env: {}, projectRoot: null }

describe('the credential-sources doctor check', () => {
	it('describes public access and borrowed API provenance without inventing a credential', async () => {
		discoverProviders.mockResolvedValue([
			{ entry: { id: 'zen' }, source: { kind: 'public' } },
			{
				entry: { id: 'zen-go' },
				source: { kind: 'opencode-file', path: '/owner/auth.json' },
				apiKey: 'secret-fixture',
			},
		])
		const result = await credentialSourcesCheck.run(ctx)
		expect(result.message).toContain('experimental free models · gateway may refuse')
		expect(result.message).toContain('OpenCode API key · /owner/auth.json')
		expect(result.message).not.toContain('secret-fixture')
		expect(result.message).not.toContain('credential(s) found')
	})
	it('warns when anonymous Zen is the only discovered option, including an explicit public marker', async () => {
		for (const source of [{ kind: 'public' }, { kind: 'env', envName: 'OPENCODE_API_KEY' }]) {
			discoverProviders.mockResolvedValue([
				{ entry: { id: 'zen' }, source, apiKey: source.kind === 'env' ? 'public' : undefined },
			])
			const result = await credentialSourcesCheck.run(ctx)
			expect(result.status).toBe('warn')
			expect(result.message).toMatch(/experimental|free models/)
			expect(result.message).not.toContain('available')
			expect(result.remediation).toContain('OPENCODE_API_KEY')
			expect(result.remediation).toContain('OpenCode installation is recommended')
		}
	})
	it('warns when the selected Google credential is expired', async () => {
		discoverProviders.mockResolvedValue([
			{
				entry: { id: 'google' },
				source: { kind: 'gemini-file', path: '/owner/session.json', expired: true },
			},
		])
		const result = await credentialSourcesCheck.run(ctx)
		expect(result.status).toBe('warn')
		expect(result.message).toContain('/owner/session.json · expired')
		expect(result.remediation).toBe('Refresh this session in its CLI.')
	})

	it('warns when nothing is found, and says the secrets file is no longer read', async () => {
		discoverProviders.mockResolvedValue([])

		const result = await credentialSourcesCheck.run(ctx)

		expect(result.status).toBe('warn')
		// The load-bearing part is the remediation, not the status: a bare "no
		// credential found" is what the picker already says, and repeating it
		// here would leave the user exactly where the silence did.
		expect(result.remediation).toMatch(/no longer reads the secrets file/i)
		expect(result.remediation).toMatch(/ANTHROPIC_API_KEY/)
	})

	it('names the source each credential actually came from', async () => {
		discoverProviders.mockResolvedValue([
			{
				entry: { id: 'anthropic' },
				source: { kind: 'keychain', service: 'a-keychain-item' },
			},
			{
				entry: { id: 'openai' },
				source: { kind: 'env', envName: 'OPENAI_API_KEY' },
			},
		])

		const result = await credentialSourcesCheck.run(ctx)

		expect(result.status).toBe('pass')
		expect(result.message).toContain('anthropic (keychain · a-keychain-item)')
		expect(result.message).toContain('openai (env · OPENAI_API_KEY)')
		expect(result.message).not.toContain('Claude Code session not detected')
	})

	it('names the selected Claude Code path when Codex exists but Claude does not', async () => {
		const profile = join(tmpdir(), 'Claude profile with spaces')
		discoverProviders.mockResolvedValue([
			{
				entry: { id: 'codex' },
				source: { kind: 'codex-file', path: '/owner/auth.json' },
				apiKey: 'secret-fixture',
			},
		])

		const result = await credentialSourcesCheck.run({
			...ctx,
			env: { CLAUDE_CONFIG_DIR: profile },
		})

		expect(result.status).toBe('pass')
		expect(discoverProviders).toHaveBeenCalledWith({
			env: { CLAUDE_CONFIG_DIR: profile },
			windowsHome: null,
		})
		expect(result.message).toContain(`checked ${join(profile, '.credentials.json')}`)
		expect(result.message).toContain('Desktop sign-in does not guarantee')
		expect(result.message).toContain('namzu auth login claude')
		expect(result.message).not.toContain('secret-fixture')
	})

	it('does not report "no credentials" when discovery itself failed', async () => {
		// Discovery is documented as non-throwing. If that ever stops being true,
		// the two states must stay distinguishable — "none found" would send the
		// user hunting for a key that is already set.
		discoverProviders.mockRejectedValue(new Error('keychain unreadable'))

		const result = await credentialSourcesCheck.run(ctx)

		expect(result.status).toBe('inconclusive')
		expect(result.message).toContain('keychain unreadable')
	})
})
