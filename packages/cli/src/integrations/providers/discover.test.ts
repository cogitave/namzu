import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { makeTempDir } from '../../__fixtures__/temp-dir.js'

import {
	writeStoredApiKey,
	writeStoredCodexCredential,
	writeStoredSubscriptionCredential,
} from './credential-store.js'
import { discoverProviders, findDetected, signedInSubscriptionProviders } from './discover.js'
import { claudeCredentialsPath, codexCredentialsPath } from './harness-credentials.js'
import * as keychain from './keychain.js'

function tmpHome(): string {
	const home = makeTempDir('namzu-discover-')
	return home
}

// Every test must opt out of host-ambient sources (Keychain, network
// probes) so the suite stays hermetic regardless of who runs it. The
// keychain code path is covered by a focused unit test below.
const HERMETIC = { skipProbes: true, skipKeychain: true } as const

describe('discoverProviders — env-var scan', () => {
	it('discovers Zen and Go from their own credentials without crossing billing routes', async () => {
		const zen = await discoverProviders({
			...HERMETIC,
			env: {
				OPENCODE_API_KEY: 'zen-primary',
				OPENCODE_ZEN_API_KEY: 'zen-alternative',
			},
			home: tmpHome(),
		})
		expect(findDetected(zen, 'zen')).toMatchObject({
			apiKey: 'zen-primary',
			source: { kind: 'env', envName: 'OPENCODE_API_KEY' },
			alternatives: [{ kind: 'env', envName: 'OPENCODE_ZEN_API_KEY' }],
			baseUrl: 'https://opencode.ai/zen/v1',
		})
		expect(findDetected(zen, 'zen-go')).toBeNull()
		const go = await discoverProviders({
			...HERMETIC,
			env: { OPENCODE_GO_API_KEY: 'go-key' },
			home: tmpHome(),
		})
		expect(findDetected(go, 'zen-go')).toMatchObject({
			apiKey: 'go-key',
			source: { kind: 'env', envName: 'OPENCODE_GO_API_KEY' },
			baseUrl: 'https://opencode.ai/zen/go/v1',
		})
		expect(findDetected(go, 'zen')?.source).toEqual({ kind: 'public' })
	})

	it('accepts the explicit Zen environment variable when the primary alias is absent', async () => {
		const list = await discoverProviders({
			...HERMETIC,
			env: { OPENCODE_ZEN_API_KEY: 'zen-only' },
			home: tmpHome(),
		})
		expect(findDetected(list, 'zen')).toMatchObject({
			apiKey: 'zen-only',
			source: { kind: 'env', envName: 'OPENCODE_ZEN_API_KEY' },
		})
	})

	it('picks anthropic from ANTHROPIC_API_KEY', async () => {
		const list = await discoverProviders({
			...HERMETIC,
			env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
			home: tmpHome(),
		})
		const anthropic = findDetected(list, 'anthropic')
		expect(anthropic).not.toBeNull()
		expect(anthropic?.apiKey).toBe('sk-ant-test')
		expect(anthropic?.source.kind).toBe('env')
		if (anthropic?.source.kind === 'env') {
			expect(anthropic.source.envName).toBe('ANTHROPIC_API_KEY')
		}
	})

	it('falls back to CLAUDE_CODE_OAUTH_TOKEN if no anthropic key set', async () => {
		const list = await discoverProviders({
			...HERMETIC,
			env: { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-tok' },
			home: tmpHome(),
		})
		const anthropic = findDetected(list, 'anthropic')
		expect(anthropic?.apiKey).toBe('oauth-tok')
		if (anthropic?.source.kind === 'env') {
			expect(anthropic.source.envName).toBe('CLAUDE_CODE_OAUTH_TOKEN')
		}
	})

	it('offers public Zen when no env + no secrets + no probes + no keychain', async () => {
		const list = await discoverProviders({
			...HERMETIC,
			env: {},
			home: tmpHome(),
		})
		expect(list.map((provider) => provider.entry.id)).toEqual(['zen'])
		expect(list[0]?.source).toEqual({ kind: 'public' })
		expect(list[0]?.apiKey).toBeUndefined()
	})

	it('detects multiple providers in one scan', async () => {
		const list = await discoverProviders({
			...HERMETIC,
			env: { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o' },
			home: tmpHome(),
		})
		expect(findDetected(list, 'anthropic')).not.toBeNull()
		expect(findDetected(list, 'openai')).not.toBeNull()
	})
})

describe('discoverProviders — installed harness sessions', () => {
	it('does not read the default Keychain account for an explicit Claude profile', async () => {
		const home = tmpHome()
		const readKeychain = vi.spyOn(keychain, 'readAgentKeychainCredential').mockReturnValue({
			accessToken: 'different-account',
		})
		try {
			const list = await discoverProviders({
				...HERMETIC,
				skipKeychain: false,
				home,
				env: { CLAUDE_CONFIG_DIR: join(home, 'absent-profile') },
			})
			expect(findDetected(list, 'anthropic')).toBeNull()
			expect(readKeychain).not.toHaveBeenCalled()
		} finally {
			readKeychain.mockRestore()
		}
	})

	it('discovers a custom Claude profile with its exact refresh publication path', async () => {
		const home = tmpHome()
		const custom = join(home, 'Claude profile')
		mkdirSync(custom)
		const path = join(custom, '.credentials.json')
		writeFileSync(
			path,
			JSON.stringify({
				claudeAiOauth: {
					accessToken: 'custom-claude',
					refreshToken: 'custom-refresh',
					expiresAt: 1,
				},
			}),
		)
		const list = await discoverProviders({
			...HERMETIC,
			home,
			env: { CLAUDE_CONFIG_DIR: custom },
		})
		expect(findDetected(list, 'anthropic')).toMatchObject({
			apiKey: 'custom-claude',
			source: { kind: 'claude-file', path },
			oauth: {
				origin: 'claude-file',
				sourcePath: path,
				refreshToken: 'custom-refresh',
			},
		})
	})

	it('uses active Windows harness sessions from WSL when the Linux records are empty', async () => {
		const linuxHome = tmpHome()
		const windowsHome = tmpHome()
		const write = (path: string, value: unknown) => {
			mkdirSync(dirname(path), { recursive: true })
			writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
		}
		write(claudeCredentialsPath(linuxHome, {}), {
			claudeAiOauth: {
				accessToken: '',
				refreshToken: '',
				expiresAt: 0,
				subscriptionType: 'max',
			},
		})
		write(claudeCredentialsPath(windowsHome, {}), {
			claudeAiOauth: {
				accessToken: 'windows-claude',
				refreshToken: 'windows-claude-refresh',
				expiresAt: Date.now() + 120_000,
			},
		})
		write(codexCredentialsPath(windowsHome, {}), {
			tokens: { access_token: 'windows-codex', account_id: 'windows-account' },
		})

		const list = await discoverProviders({
			...HERMETIC,
			env: { WSL_DISTRO_NAME: 'test' },
			home: linuxHome,
			windowsHome,
		})
		expect(findDetected(list, 'anthropic')).toMatchObject({
			apiKey: 'windows-claude',
			source: {
				kind: 'claude-file',
				path: claudeCredentialsPath(windowsHome, {}),
			},
			oauth: {
				origin: 'claude-file',
				sourcePath: claudeCredentialsPath(windowsHome, {}),
			},
		})
		expect(findDetected(list, 'codex')).toMatchObject({
			apiKey: 'windows-codex',
			source: {
				kind: 'codex-file',
				path: codexCredentialsPath(windowsHome, {}),
			},
			codex: { accountId: 'windows-account' },
		})
		expect(signedInSubscriptionProviders(list).map((provider) => provider.entry.id)).toEqual([
			'anthropic',
			'codex',
		])
	})

	it('finds Claude and Codex together and keeps API-key entry optional', async () => {
		const home = tmpHome()
		const write = (path: string, value: unknown) => {
			mkdirSync(dirname(path), { recursive: true })
			writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
		}
		write(claudeCredentialsPath(home, {}), {
			claudeAiOauth: {
				accessToken: 'claude-harness',
				refreshToken: 'claude-refresh',
			},
		})
		write(codexCredentialsPath(home, {}), {
			tokens: { access_token: 'codex-harness', account_id: 'account-1' },
		})

		const list = await discoverProviders({
			...HERMETIC,
			env: { ANTHROPIC_API_KEY: 'optional-api-key' },
			home,
		})
		const anthropic = findDetected(list, 'anthropic')
		const codex = findDetected(list, 'codex')
		expect(anthropic?.apiKey).toBe('claude-harness')
		expect(anthropic?.source.kind).toBe('claude-file')
		expect(anthropic?.alternatives).toContainEqual({
			kind: 'env',
			envName: 'ANTHROPIC_API_KEY',
		})
		expect(codex).toMatchObject({
			apiKey: 'codex-harness',
			source: { kind: 'codex-file' },
			codex: { accountId: 'account-1', origin: 'codex-file' },
		})
		expect(signedInSubscriptionProviders(list).map((provider) => provider.entry.id)).toEqual([
			'anthropic',
			'codex',
		])
	})

	it('does not mistake an API key for a signed-in subscription', async () => {
		const home = tmpHome()
		const apiKeyOnly = await discoverProviders({
			...HERMETIC,
			env: { ANTHROPIC_API_KEY: 'optional-api-key' },
			home,
		})
		expect(signedInSubscriptionProviders(apiKeyOnly)).toEqual([])

		const claudeSession = await discoverProviders({
			...HERMETIC,
			env: { CLAUDE_CODE_OAUTH_TOKEN: 'device-session-token' },
			home,
		})
		expect(
			signedInSubscriptionProviders(claudeSession).map((provider) => provider.entry.id),
		).toEqual(['anthropic'])
	})

	it('prefers usable device sessions over Namzu-owned fallback credentials', async () => {
		const home = tmpHome()
		mkdirSync(dirname(claudeCredentialsPath(home, {})), { recursive: true })
		writeFileSync(
			claudeCredentialsPath(home, {}),
			JSON.stringify({ claudeAiOauth: { accessToken: 'device-claude' } }),
		)
		mkdirSync(dirname(codexCredentialsPath(home, {})), { recursive: true })
		writeFileSync(
			codexCredentialsPath(home, {}),
			JSON.stringify({
				tokens: { access_token: 'device-codex', account_id: 'device-account' },
			}),
		)
		writeStoredSubscriptionCredential({ accessToken: 'namzu-claude' }, home)
		writeStoredCodexCredential({ accessToken: 'namzu-codex', accountId: 'namzu-account' }, home)

		const list = await discoverProviders({ ...HERMETIC, env: {}, home })
		expect(findDetected(list, 'anthropic')).toMatchObject({
			apiKey: 'device-claude',
			source: { kind: 'claude-file' },
		})
		expect(findDetected(list, 'codex')).toMatchObject({
			apiKey: 'device-codex',
			source: { kind: 'codex-file' },
			codex: { accountId: 'device-account' },
		})
	})

	it('admits an expired Claude file only when its rotating grant can refresh it', async () => {
		const home = tmpHome()
		mkdirSync(dirname(claudeCredentialsPath(home, {})), { recursive: true })
		writeFileSync(
			claudeCredentialsPath(home, {}),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: 'expired-but-refreshable',
					refreshToken: 'owner-refresh-grant',
					expiresAt: Date.now() - 1_000,
				},
			}),
		)

		const anthropic = findDetected(
			await discoverProviders({ ...HERMETIC, env: {}, home }),
			'anthropic',
		)
		expect(anthropic).toMatchObject({
			apiKey: 'expired-but-refreshable',
			oauth: {
				origin: 'claude-file',
				sourcePath: claudeCredentialsPath(home, {}),
			},
		})
		expect(signedInSubscriptionProviders(anthropic ? [anthropic] : [])).toHaveLength(1)
	})

	it('does not advertise expired borrowed sessions without a refresh grant', async () => {
		const home = tmpHome()
		mkdirSync(dirname(claudeCredentialsPath(home, {})), { recursive: true })
		writeFileSync(
			claudeCredentialsPath(home, {}),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: 'expired',
					expiresAt: Date.now() - 1_000,
				},
			}),
		)
		const payload = Buffer.from(
			JSON.stringify({
				exp: Math.floor(Date.now() / 1_000) - 60,
				'https://api.openai.com/auth': {
					chatgpt_account_id: 'expired-account',
				},
			}),
		).toString('base64url')
		mkdirSync(dirname(codexCredentialsPath(home, {})), { recursive: true })
		writeFileSync(
			codexCredentialsPath(home, {}),
			JSON.stringify({ tokens: { access_token: `h.${payload}.s` } }),
		)

		const list = await discoverProviders({ ...HERMETIC, env: {}, home })
		expect(findDetected(list, 'anthropic')).toBeNull()
		expect(findDetected(list, 'codex')).toBeNull()
	})
})

describe('discoverProviders — local probes', () => {
	it('detects ollama when its probe URL is reachable', async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 200 }))
		const list = await discoverProviders({
			skipKeychain: true,
			env: {},
			home: tmpHome(),
			fetch: fetchMock,
		})
		const ollama = findDetected(list, 'ollama')
		expect(ollama).not.toBeNull()
		expect(ollama?.source.kind).toBe('probe')
	})

	it('does not include ollama when its probe fails', async () => {
		const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNREFUSED'))
		const list = await discoverProviders({
			skipKeychain: true,
			env: {},
			home: tmpHome(),
			fetch: fetchMock,
		})
		expect(findDetected(list, 'ollama')).toBeNull()
	})
})

describe('discoverProviders — http provider', () => {
	it('is never auto-discovered (no envVars, no probe)', async () => {
		const list = await discoverProviders({
			...HERMETIC,
			env: {},
			home: tmpHome(),
		})
		expect(findDetected(list, 'http')).toBeNull()
	})
})

describe('discoverProviders — apiKeyHelper', () => {
	const fixed = (key: string) => ({
		get: vi.fn(async () => key),
		reset: vi.fn(),
	})

	it('takes the key from the helper, ahead of a saved key, and carries the helper', async () => {
		const home = tmpHome()
		const helper = fixed('from-helper')
		writeStoredApiKey('openai', 'saved-key', home)
		const found = findDetected(
			await discoverProviders({ ...HERMETIC, env: {}, home, apiKeyHelpers: { openai: helper } }),
			'openai',
		)
		expect(found).toMatchObject({
			apiKey: 'from-helper',
			source: { kind: 'helper' },
			keyHelper: helper,
		})
		expect(found?.alternatives).toContainEqual(expect.objectContaining({ kind: 'stored-api-key' }))
	})

	it('yields to a key in the environment and does not run the command', async () => {
		const helper = fixed('from-helper')
		const found = findDetected(
			await discoverProviders({
				...HERMETIC,
				env: { OPENAI_API_KEY: 'from-env' },
				home: tmpHome(),
				apiKeyHelpers: { openai: helper },
			}),
			'openai',
		)
		expect(found).toMatchObject({ apiKey: 'from-env', source: { kind: 'env' } })
		expect(found?.keyHelper).toBeUndefined()
		expect(helper.get).not.toHaveBeenCalled()
	})

	it('runs no command unless the caller passes the helpers', async () => {
		const found = findDetected(
			await discoverProviders({ ...HERMETIC, env: {}, home: tmpHome() }),
			'openai',
		)
		expect(found).toBeNull()
	})

	it('survives a failing helper, falls back to the next source and reports without a secret', async () => {
		const home = tmpHome()
		writeStoredApiKey('openai', 'saved-key', home)
		const failed = vi.fn()
		const found = findDetected(
			await discoverProviders({
				...HERMETIC,
				env: {},
				home,
				apiKeyHelpers: {
					openai: {
						get: async () => {
							throw new Error('The API key helper exited with status 1.')
						},
						reset: () => {},
					},
				},
				onApiKeyHelperError: failed,
			}),
			'openai',
		)
		expect(found).toMatchObject({ apiKey: 'saved-key', source: { kind: 'stored-api-key' } })
		expect(failed).toHaveBeenCalledWith('openai', 'The API key helper exited with status 1.')
	})
})
