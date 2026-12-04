import { describe, expect, it } from 'vitest'
import {
	type KubernetesPerSandboxEgressConfig,
	assertPerSandboxEgressIsUsable,
} from '../egress-policy.js'
import type { KubernetesClient, KubernetesHttpMethod } from '../k8s-client.js'
import {
	ciliumNetworkPolicyCollectionPath,
	ciliumNetworkPolicyPath,
	configMapPath,
	validatingAdmissionPolicyBindingPath,
	validatingAdmissionPolicyPath,
} from '../objects.js'
import {
	PERMITTED_HOSTS_VALIDATIONS,
	PERMITTED_HOST_FAMILY_GRAMMAR,
	PERMITTED_HOST_FAMILY_VALIDATIONS,
	PERMITTED_HOST_FAMILY_VARIABLES,
	PERMITTED_PORT_ENTRY,
	parsePermittedHosts,
	permittedHostsFenceNames,
} from '../per-sandbox-fence.js'
import {
	KubernetesAdmissionFenceInertError,
	KubernetesPermittedHostsParamError,
	buildAdmissionFence,
	buildPerSandboxPolicySetter,
	perSandboxPolicyName,
} from '../per-sandbox-policy.js'
import { shippedFence, specOf } from './fixtures/fence-objects.js'

const namespace = 'namzu-sandboxes'
const admissionPolicyName = 'namzu-per-sandbox-egress'

describe('permitted hostname families', () => {
	const param = {
		name: 'namzu-per-sandbox-permitted-host-families',
		namespace,
		families: true,
	}
	const family = String.raw`^api-[0-9]+\.tenant\.example\.com$`
	const config = (families = true): KubernetesPerSandboxEgressConfig => ({
		engine: 'cilium',
		admissionPolicyName,
		hostIdentity: 'system:serviceaccount:namzu-sandboxes:namzu-sandbox-host',
		permittedHostsParam: families
			? param
			: { name: 'namzu-per-sandbox-permitted-hosts', namespace, families: false },
		narrowing: families ? { ports: [443], dnsNames: true } : { ports: [443] },
	})

	function setup(families = true) {
		const perSandbox = config(families)
		const objects = shippedFence(families)
		const companion = permittedHostsFenceNames(perSandbox)
		const resources = new Map<string, unknown>([
			[validatingAdmissionPolicyPath(admissionPolicyName), objects.policy],
			[validatingAdmissionPolicyBindingPath(`${admissionPolicyName}-binding`), objects.binding],
			[validatingAdmissionPolicyPath(companion.policyName), objects.companionPolicy],
			[validatingAdmissionPolicyBindingPath(companion.bindingName), objects.companionBinding],
		])
		const writes: unknown[] = []
		const reads: string[] = []
		const owner = { kind: 'SandboxClaim', name: 'sandbox', uid: 'sandbox-uid' } as const
		const path = ciliumNetworkPolicyPath(namespace, perSandboxPolicyName(owner.uid))
		const client: KubernetesClient = {
			namespace: () => namespace,
			async request<T>(method: KubernetesHttpMethod, requestPath: string, body?: unknown) {
				if (method === 'POST' && requestPath === ciliumNetworkPolicyCollectionPath(namespace)) {
					writes.push(body)
					resources.set(path, body)
					return undefined
				}
				if (method === 'GET') {
					reads.push(requestPath)
					if (resources.has(requestPath)) return resources.get(requestPath) as T
				}
				throw new Error(`unexpected request ${method} ${requestPath}`)
			},
		}
		const paramPath = configMapPath(
			namespace,
			families ? param.name : 'namzu-per-sandbox-permitted-hosts',
		)
		resources.set(paramPath, objects.configMap)
		return {
			writes,
			reads,
			objects,
			setParam: (data: Record<string, unknown>) => resources.set(paramPath, { data }),
			setNetworkPolicy: buildPerSandboxPolicySetter({
				client,
				fence: buildAdmissionFence(client, perSandbox, namespace),
				namespace,
				owner,
				selectorValue: owner.name,
				egress: { perSandbox, policy: { kind: 'deny-all' } },
			}),
		}
	}

	it('ships a separate companion with exactly the CEL grammar used by the parser', () => {
		const shipped = shippedFence(true)
		const exact = shippedFence()
		const spec = specOf(shipped.companionPolicy)
		expect(shipped.companionPolicy.metadata).not.toEqual(exact.companionPolicy.metadata)
		expect(shipped.companionBinding.metadata).not.toEqual(exact.companionBinding.metadata)
		expect(shipped.configMap.metadata).toMatchObject({ name: param.name })
		expect(shipped.configMap.metadata).not.toEqual(exact.configMap.metadata)
		expect(spec.variables).toEqual(PERMITTED_HOST_FAMILY_VARIABLES)
		expect(spec.validations).toMatchObject(PERMITTED_HOST_FAMILY_VALIDATIONS)
		const [validation] = spec.validations as { expression: string }[]
		expect(validation?.expression).toBe(
			`variables.families.all(p, p.matches(r'${PERMITTED_HOST_FAMILY_GRAMMAR}'))`,
		)
		expect(parsePermittedHosts(param, shipped.configMap).families).toHaveLength(4)
	})

	it.each([
		String.raw`^.*\.example$`,
		String.raw`^.*\.tenant\.example\.com$`,
		String.raw`^*\.tenant\.example\.com$`,
		String.raw`^api-[0-9]+\.example\.com$`,
		String.raw`api-[0-9]+\.tenant\.example\.com$`,
		String.raw`^api-[0-9]+\.tenant\.example\.com`,
		String.raw`^api-(one|two)\.tenant\.example\.com$`,
		String.raw`${family}|^api-[0-9]+\.other\.example\.com$`,
		String.raw`^api-[0-9]+\.${'a'.repeat(64)}\.example\.com$`,
		String.raw`^api-[^a-z]+\.tenant\.example\.com$`,
		String.raw`^api-[0-9]+\.tenant\.exаmple\.com$`,
		String.raw`^api-[0-9]+\.tenant.example\.com$`,
		`${family.slice(0, 8)}\n${family.slice(8)}`,
		`${family}\r`,
	])('rejects unsafe or malformed family data %j', (families) => {
		expect(() =>
			parsePermittedHosts(param, { data: { families, hosts: '', ports: '443' } }),
		).toThrow(KubernetesPermittedHostsParamError)
	})

	it('supports independent family lines and an empty list', () => {
		for (const families of ['', `${family}\n${String.raw`^db.*\.tenant\.example\.com$`}\n`]) {
			expect(
				parsePermittedHosts(param, { data: { families, hosts: '', ports: '443' } }).families,
			).toHaveLength(families === '' ? 0 : 2)
		}
	})

	it('writes an exact name and a full family member with their permitted DNS names', async () => {
		const { setNetworkPolicy, writes } = setup()
		await setNetworkPolicy({
			allowedHosts: ['login.example.com', 'api-42.tenant.example.com'],
		})

		expect(writes).toHaveLength(1)
		expect(JSON.stringify(writes)).not.toContain('matchPattern')
	})

	it.each([
		['api-42.other.example.com', /pins the hosts/],
		['other-api-42.tenant.example.com', /pins the hosts/],
		['api-42.tenant.example.com.evil.example', /pins the hosts/],
		['api-42x.tenant.example.com', /pins the hosts/],
		['.api-42.tenant.example.com', /family mode refuses matchPattern/],
		['api-42.tenant.exаmple.com', /requires ASCII hostnames/],
		['api-42.tenant.example.com\napi-43.tenant.example.com', /is not a DNS name/],
	] as const)('refuses %s before a policy write', async (host, reason) => {
		const { setNetworkPolicy, writes } = setup()
		await expect(setNetworkPolicy({ allowedHosts: [host] })).rejects.toThrow(reason)
		expect(writes).toHaveLength(0)
	})

	it('refuses search-suffix DNS names outside the parameter before writing', async () => {
		const { setNetworkPolicy, setParam, writes } = setup()
		setParam({ hosts: '', families: family, ports: '443' })
		await expect(setNetworkPolicy({ allowedHosts: ['api-42.tenant.example.com'] })).rejects.toThrow(
			'api-42.tenant.example.com.cluster.local',
		)
		expect(writes).toHaveLength(0)
	})

	it('rejects a malformed family even for an exact listed host', async () => {
		const { setNetworkPolicy, setParam, writes } = setup()
		setParam({ hosts: 'login.example.com', families: '^.*$', ports: '443' })
		await expect(setNetworkPolicy({ allowedHosts: ['login.example.com'] })).rejects.toThrow(
			KubernetesPermittedHostsParamError,
		)
		expect(writes).toHaveLength(0)
	})

	it('refuses the exact-list companion in place of the family policy', async () => {
		const { setNetworkPolicy, objects, writes } = setup()
		objects.companionPolicy.spec = specOf(shippedFence().companionPolicy)
		await expect(setNetworkPolicy({ allowedHosts: ['api-42.tenant.example.com'] })).rejects.toThrow(
			KubernetesAdmissionFenceInertError,
		)
		expect(writes).toHaveLength(0)
	})

	it('refuses wiring that would emit the default DNS wildcard', () => {
		expect(() =>
			assertPerSandboxEgressIsUsable({
				policy: { kind: 'deny-all' },
				perSandbox: { ...config(), narrowing: { ports: [443] } },
			}),
		).toThrow(/family mode refuses DNS matchPattern/)
	})

	it('writes the old exact-list policy when families are disabled', async () => {
		const { setNetworkPolicy, setParam, writes, reads } = setup(false)
		setParam({
			hosts: 'tenant.example.com',
			ports: '443',
			patterns: '*.tenant.example.com',
			families: '^.*$',
		})
		await setNetworkPolicy({ allowedHosts: ['.tenant.example.com'] })
		expect(writes).toHaveLength(1)
		expect(JSON.stringify(writes)).toContain('"matchPattern":"*.tenant.example.com"')
		expect(reads).toContain(validatingAdmissionPolicyPath(`${admissionPolicyName}-hosts`))
		expect(reads).not.toContain(
			validatingAdmissionPolicyPath(`${admissionPolicyName}-hosts-families`),
		)
	})

	it('ignores family data when the family option is absent or false', () => {
		const data = {
			hosts: 'tenant.example.com',
			ports: '443',
			patterns: '*.tenant.example.com',
			families: '^.*$',
		}
		for (const families of [undefined, false]) {
			const parsed = parsePermittedHosts({ ...param, families }, { data })
			expect(parsed.families).toBeUndefined()
			expect([...parsed.patterns]).toEqual(['*.tenant.example.com'])
		}
	})

	it('pins a toFQDNs port to one listed TCP port: no endPort range, no other protocol', () => {
		// A range (`port: 443, endPort: 65535`) or `protocol: UDP|SCTP|ANY` on a
		// permitted name would otherwise pass a check that only reads `q.port`.
		expect(PERMITTED_PORT_ENTRY).toContain('!has(q.endPort)')
		expect(PERMITTED_PORT_ENTRY).toContain("q.protocol == 'TCP'")
		for (const validations of [PERMITTED_HOST_FAMILY_VALIDATIONS, PERMITTED_HOSTS_VALIDATIONS]) {
			const expressions = validations.map((v) => v.expression).join('\n')
			expect(expressions).toContain(`p.ports.all(q, ${PERMITTED_PORT_ENTRY})`)
			expect(expressions).not.toMatch(/p\.ports\.all\(q, q\.port in/)
		}
		for (const family of [true, false]) {
			const shipped = shippedFence(family)
			const spec = specOf(shipped.companionPolicy)
			const text = (spec.validations as { expression: string }[]).map((v) => v.expression).join(' ')
			expect(text).toContain(PERMITTED_PORT_ENTRY)
		}
	})

	it('bounds the kube-dns rule in the main policy to a single port 53', () => {
		const spec = specOf(shippedFence().policy)
		const text = (spec.validations as { expression: string }[]).map((v) => v.expression).join(' ')
		expect(text).toContain("q.port == '53' && !has(q.endPort)")
	})
})
