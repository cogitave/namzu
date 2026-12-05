import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readEndpointSettings } from '../integrations/providers/custom-endpoints.js'
import { parseCustomEndpoints } from './custom-endpoints.js'
import { configFilePolicy } from './file-policy.js'
import { loadConfig } from './load.js'
import { setUserConfigValue } from './user-config.js'

const endpoint = {
	name: 'Özel 模型',
	baseUrl: 'http://localhost:8000/v1',
	wireKind: 'chat-completions',
	headerNames: ['x-model-key'],
	models: ['local/model'],
}
let home: string
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-endpoint-config-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

it('round trips through the user file and applies the managed layer', () => {
	const managedPath = join(home, 'managed.json')
	const options = { home, env: {}, cwd: home, managedPath }
	expect(loadConfig(options).customEndpoints).toBeUndefined()
	setUserConfigValue(['customEndpoints'], [endpoint], options)
	mkdirSync(join(home, '.namzu'), { recursive: true })
	writeFileSync(
		join(home, 'namzu.config.json'),
		JSON.stringify({
			customEndpoints: [{ ...endpoint, baseUrl: 'https://wrong.example' }],
		}),
	)
	expect(loadConfig(options).customEndpoints).toEqual([endpoint])
	writeFileSync(managedPath, JSON.stringify({ customEndpoints: [] }))
	expect(loadConfig(options).customEndpoints).toEqual([])
})

it('resolves the selected user profile', () => {
	const options = { home, env: {}, cwd: home, managedPath: join(home, 'managed.json') }
	setUserConfigValue(['customEndpoints'], [endpoint], options)
	setUserConfigValue(
		['profiles', 'local', 'customEndpoints'],
		[{ ...endpoint, name: 'From profile' }],
		options,
	)
	const { config } = configFilePolicy.run({ profile: 'local' }, () => readEndpointSettings(options))
	expect(config.customEndpoints?.[0]?.name).toBe('From profile')
})

it.each([
	[[{ ...endpoint, wireKind: 'unknown' }], /wire format/],
	[[{ ...endpoint, baseUrl: 'https://user:secret@example.test' }], /without credentials/],
	[[{ ...endpoint, baseUrl: 'https://example.test?key=secret' }], /without credentials/],
	[[endpoint, { ...endpoint, name: endpoint.name.toUpperCase() }], /unique/],
	[[{ ...endpoint, credential: 'secret' }], /unknown field/],
	[[{ ...endpoint, headerNames: ['x-auth: secret'] }], /without values/],
])('refuses malformed endpoint configuration', (value, reason) => {
	expect(() => parseCustomEndpoints(value)).toThrow(reason)
})
