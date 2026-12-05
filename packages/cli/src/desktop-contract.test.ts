import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	ACPServer,
	ACP_CLIENT_NOTIFICATIONS,
	ACP_CLIENT_REQUESTS,
	ACP_METHODS,
	type AcpInitializeResult,
	DATA_EPOCH,
	HostCommandRegistry,
	type MCPJsonRpcMessage,
	type MCPTransport,
	ToolManager,
	VERSION,
	createToolPresenter,
} from '@namzu/sdk'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { enumMembers } from './__fixtures__/enum-members.js'
import { removeTempDir } from './__fixtures__/temp-dir.js'
import { runCli } from './cli.js'
import {
	BROWSER_PANE_CAPABILITY,
	BROWSER_PANE_METHODS,
	BROWSER_PANE_NEW_TAB_CAPABILITY,
} from './commands/acp-browser-pane.js'
import {
	QUESTION_CLOSED_NOTIFICATION,
	QUESTION_NOTIFICATION,
} from './commands/acp-desktop-question.js'
import {
	acpCommand,
	createCliAcpRuntime,
	desktopServerExtensions,
	parseAcpArgs,
} from './commands/acp.js'
import {
	ACTIVITY_NOTIFICATION,
	COMPUTER_FRAME_NOTIFICATION,
} from './commands/desktop-computer-feed.js'
import { EXTENSIONS_METHODS, EXTENSIONS_STATE_NOTIFICATION } from './commands/desktop-extensions.js'
import { LIMITS_NOTIFICATION } from './commands/desktop-limits-feed.js'
import { OUTCOME_NOTIFICATION } from './commands/desktop-outcome-feed.js'
import { TITLE_NOTIFICATION } from './commands/desktop-title-feed.js'
import { USAGE_NOTIFICATION } from './commands/desktop-usage-feed.js'
import { readPalComputerBundle } from './computer/bundle.js'
import { COMPUTER_HELP, runComputerCommand } from './computer/run.js'
import { DESKTOP_CONTRACT } from './desktop-contract.js'
import { createPalInboxStarter } from './pals/inbox-start.js'
import { PERMISSION_MODE_NAMES } from './permissions/mode-names.js'
import { SCHEDULE_CARD_CAPABILITY } from './schedule/review-card.js'
import { TERMINAL_METHODS, TERMINAL_NOTIFICATIONS } from './terminal/protocol.js'
import { CLI_VERSION } from './version.js'

/**
 * The guard behind `DESKTOP_CONTRACT`.
 *
 * `desktop-contract/inventory.json` lists what an installed Namzu Desktop
 * application relies on. Each recorded name is checked against what the real
 * host offers, started in this process the way the desktop host starts it, and
 * each mirrored shape is checked by a digest that ignores comments and
 * formatting. The page that explains the numbers is `docs/sdk/kernel-facts.md`.
 */

const RULE = [
	'RULE: a change that breaks an already installed Desktop application (a method, notification, flag or file',
	'it relies on removed or renamed; a shape it validates strictly changed so its copy rejects it; something',
	'it hands to the command line no longer means what it did) raises DESKTOP_CONTRACT in',
	'packages/cli/src/desktop-contract.ts, and the new number is recorded in desktop-contract/inventory.json.',
	'An addition an older application ignores only needs the new value recorded in that file.',
	'The inventory and when to raise each number: docs/sdk/kernel-facts.md.',
].join('\n')

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

interface Inventory {
	schema: number
	desktopContract: number
	initialize: {
		client: { capabilities: string[]; optionalCapabilities: string[] }
		agentName: string
		answerFieldsRead: string[]
	}
	coreMethods: string[]
	requiredMethods: string[]
	optionalGroups: Record<string, string[]>
	otherMethods: { methods: string[] }
	notifications: {
		consumed: { name: string; from: string }[]
		requestsFromHost: { name: string; from: string }[]
	}
	flags: {
		host: { command: string; flags: string[] }
		terminalUi: { flags: string[]; hiddenFlags: string[]; permissionModeValues: string[] }
		shortCommands: { command: string; verbs: string[]; legacyVerbs?: string[]; flags: string[] }
	}
	kernelFolder: { files: { path: string }[] }
	environment: {
		handsToKernel: { name: string; values?: string[] }[]
		sharedWithKernel: { name: string }[]
	}
	shapes: {
		files: Record<string, { mirroredBy: string; names: string[]; digests: Record<string, string> }>
	}
	enums: {
		fields: Record<
			string,
			{ engine: string | string[]; members: string[]; tolerated?: Record<string, string> }
		>
	}
}

const inventory = JSON.parse(
	readFileSync(join(ROOT, 'desktop-contract', 'inventory.json'), 'utf8'),
) as Inventory

/** Every exported shape of a file: interfaces, type aliases and constant values, not functions or classes. */
function shapeDigests(file: string): Record<string, string> {
	const text = readFileSync(file, 'utf8')
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
	const printer = ts.createPrinter({ removeComments: true })
	const out: Record<string, string> = {}
	const digest = (node: ts.Node) =>
		createHash('sha256')
			.update(
				printer
					.printNode(ts.EmitHint.Unspecified, node, source)
					.replace(/\s+/g, ' ')
					.replace(/,\s*([}\])])/g, '$1')
					.trim(),
			)
			.digest('hex')
			.slice(0, 16)
	for (const statement of source.statements) {
		const exported =
			ts.canHaveModifiers(statement) &&
			ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
		if (!exported) continue
		if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
			out[statement.name.text] = digest(statement)
		} else if (ts.isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				const init = declaration.initializer
				if (!init || ts.isArrowFunction(init) || ts.isFunctionExpression(init)) continue
				if (ts.isIdentifier(declaration.name)) out[declaration.name.text] = digest(declaration)
			}
		}
	}
	return out
}

let root: string
let offered: string[] = []
let answer: AcpInitializeResult
let plainAnswer: AcpInitializeResult

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), 'namzu-desktop-contract-'))
	const cwd = join(root, 'project')
	mkdirSync(join(cwd, '.git'), { recursive: true })
	const ctx = {
		config: {},
		formatter: { name: 'text', print: () => {}, info: () => {}, error: () => {} },
	} as unknown as Parameters<typeof createCliAcpRuntime>[0]
	const { createTerminalHost } = await import('./terminal/host.js')

	const start = async (extensions: boolean, kernelFacts?: Record<string, unknown>) => {
		const owner = createCliAcpRuntime(ctx)
		let receive!: (message: MCPJsonRpcMessage) => void
		let reply!: (message: MCPJsonRpcMessage) => void
		const transport: MCPTransport = {
			connect: async () => {},
			close: async () => {},
			isConnected: () => true,
			onMessage: (handler) => {
				receive = handler
			},
			onClose: () => {},
			onError: () => {},
			send: async (message) => {
				if (message.id === 1) reply(message)
			},
		}
		const terminals = createTerminalHost({ cwd, notify: () => {} })
		const server: ACPServer = new ACPServer({
			transport,
			gateway: owner.gateway,
			commands: new HostCommandRegistry(),
			presenter: createToolPresenter(new ToolManager({ toolsets: [], messages: () => [] })),
			agentInfo: { name: 'namzu', version: 'contract-test' },
			...(kernelFacts ? { kernelFacts } : {}),
			...(extensions
				? {
						extensions: desktopServerExtensions(
							owner,
							cwd,
							{
								getSessionCwd: (id) => server.getSessionCwd(id),
								runHostPrompt: (id, options, run) => server.runHostPrompt(id, options, run),
								retrySession: (id, turnId, checkpointId, options) =>
									server.retrySession(id, turnId, checkpointId, options),
							},
							createPalInboxStarter(() => ctx),
							terminals,
							{ refresh: async () => ({ providers: [] }) },
						),
					}
				: {}),
		})
		await server.start()
		const waiting = new Promise<MCPJsonRpcMessage>((resolve) => {
			reply = resolve
		})
		receive({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: { capabilities: ['permission', 'namzu/tasks'] },
		})
		const result = (await waiting).result as AcpInitializeResult
		await server.stop()
		await terminals.close()
		await owner.close()
		return result
	}
	const { acpKernelFacts } = await import('./commands/acp.js')
	answer = await start(true, acpKernelFacts(true))
	plainAnswer = await start(false, acpKernelFacts(false))
	offered = [...(answer.extensions ?? [])]
})

afterAll(() => removeTempDir(root))

describe('the desktop contract number', () => {
	it('is an integer recorded beside the inventory', () => {
		expect(Number.isInteger(DESKTOP_CONTRACT) && DESKTOP_CONTRACT >= 1).toBe(true)
		expect(
			DESKTOP_CONTRACT,
			`DESKTOP_CONTRACT is ${DESKTOP_CONTRACT}, the inventory records ${inventory.desktopContract}.\n${RULE}`,
		).toBe(inventory.desktopContract)
	})

	it('is told by a desktop host and by no other host', () => {
		expect(answer.kernel).toEqual({
			engine: VERSION,
			dataEpoch: DATA_EPOCH,
			commandLine: CLI_VERSION,
			desktopContract: DESKTOP_CONTRACT,
		})
		expect(plainAnswer.kernel).toEqual({
			engine: VERSION,
			dataEpoch: DATA_EPOCH,
			commandLine: CLI_VERSION,
		})
	})
})

describe('every recorded name still exists in what the host offers', () => {
	it('answers as the application requires', () => {
		expect(answer.agentInfo.name).toBe(inventory.initialize.agentName)
	})

	it('serves the core methods', () => {
		const core = Object.values(ACP_METHODS) as string[]
		const missing = inventory.coreMethods.filter((name) => !core.includes(name))
		expect(missing, `Core methods no longer offered: ${missing.join(', ')}\n${RULE}`).toEqual([])
	})

	it('serves the required methods, every optional group whole, and the unprobed methods', () => {
		const wanted = [
			...inventory.requiredMethods.map((name) => ['required', name]),
			...Object.entries(inventory.optionalGroups).flatMap(([group, names]) =>
				names.map((name) => [`group ${group}`, name]),
			),
			...inventory.otherMethods.methods.map((name) => ['other', name]),
		] as [string, string][]
		const missing = wanted
			.filter(([, name]) => !offered.includes(name))
			.map(([where, name]) => `${name} (${where})`)
		expect(missing, `The desktop host no longer offers: ${missing.join(', ')}\n${RULE}`).toEqual([])
	})

	it('names no method twice and keeps every extension under namzu/', () => {
		const all = [
			...inventory.requiredMethods,
			...Object.values(inventory.optionalGroups).flat(),
			...inventory.otherMethods.methods,
		]
		expect(new Set(all).size).toBe(all.length)
		expect(all.every((name) => name.startsWith('namzu/'))).toBe(true)
	})

	it('sends the notifications the application consumes under the recorded names', () => {
		const sources: Record<string, string> = {
			'sdk ACP_CLIENT_NOTIFICATIONS.SESSION_UPDATE': ACP_CLIENT_NOTIFICATIONS.SESSION_UPDATE,
			'sdk ACP_CLIENT_NOTIFICATIONS.TASK_UPDATE': ACP_CLIENT_NOTIFICATIONS.TASK_UPDATE,
			'sdk ACP_CLIENT_NOTIFICATIONS.CANCEL_REQUEST': ACP_CLIENT_NOTIFICATIONS.CANCEL_REQUEST,
			'cli USAGE_NOTIFICATION': USAGE_NOTIFICATION,
			'cli COMPUTER_FRAME_NOTIFICATION': COMPUTER_FRAME_NOTIFICATION,
			'cli ACTIVITY_NOTIFICATION': ACTIVITY_NOTIFICATION,
			'cli OUTCOME_NOTIFICATION': OUTCOME_NOTIFICATION,
			'cli TITLE_NOTIFICATION': TITLE_NOTIFICATION,
			'cli QUESTION_NOTIFICATION': QUESTION_NOTIFICATION,
			'cli QUESTION_CLOSED_NOTIFICATION': QUESTION_CLOSED_NOTIFICATION,
			'cli LIMITS_NOTIFICATION': LIMITS_NOTIFICATION,
			'cli TERMINAL_NOTIFICATIONS.data': TERMINAL_NOTIFICATIONS.data,
			'cli TERMINAL_NOTIFICATIONS.exit': TERMINAL_NOTIFICATIONS.exit,
			'cli EXTENSIONS_STATE_NOTIFICATION': EXTENSIONS_STATE_NOTIFICATION,
			'sdk ACP_CLIENT_REQUESTS.REQUEST_PERMISSION': ACP_CLIENT_REQUESTS.REQUEST_PERMISSION,
			'cli BROWSER_PANE_METHODS.open': BROWSER_PANE_METHODS.open,
			'cli BROWSER_PANE_METHODS.newTab': BROWSER_PANE_METHODS.newTab,
			'cli BROWSER_PANE_METHODS.cdp': BROWSER_PANE_METHODS.cdp,
			'cli BROWSER_PANE_METHODS.close': BROWSER_PANE_METHODS.close,
		}
		const recorded = [
			...inventory.notifications.consumed,
			...inventory.notifications.requestsFromHost,
		]
		const wrong = recorded
			.filter((entry) => sources[entry.from] !== entry.name)
			.map((entry) => `${entry.name} (${entry.from} is ${sources[entry.from] ?? 'unknown'})`)
		expect(wrong, `Notification names changed: ${wrong.join(', ')}\n${RULE}`).toEqual([])
	})

	it('serves the Browser pane group whole, and names the capability the app announces for it', () => {
		expect(inventory.initialize.client.optionalCapabilities).toEqual([
			BROWSER_PANE_CAPABILITY,
			BROWSER_PANE_NEW_TAB_CAPABILITY,
			SCHEDULE_CARD_CAPABILITY,
		])
		expect(inventory.optionalGroups.agentBrowserPane?.sort()).toEqual(
			[BROWSER_PANE_METHODS.event, BROWSER_PANE_METHODS.state].sort(),
		)
		// A capability is not a method: it is never in a table of methods.
		expect(offered).not.toContain(BROWSER_PANE_CAPABILITY)
	})

	it('keeps the extension methods the Extensions page probes as one group', () => {
		expect([...EXTENSIONS_METHODS].sort()).toEqual(
			[...(inventory.optionalGroups.extensions ?? [])].sort(),
		)
	})

	it('keeps the terminal methods the application probes as a group', () => {
		expect(Object.values(TERMINAL_METHODS).sort()).toEqual(
			[...(inventory.optionalGroups.terminals ?? [])].sort(),
		)
	})
})

describe('the flags the application passes', () => {
	it('starts a desktop host with `acp --desktop` and refuses anything else', async () => {
		expect(acpCommand.name).toBe(inventory.flags.host.command)
		for (const flag of inventory.flags.host.flags) expect(acpCommand.help).toContain(flag)
		for (const flag of inventory.flags.host.flags) {
			expect(parseAcpArgs([flag]), `namzu acp no longer accepts ${flag}\n${RULE}`).toEqual({
				desktop: flag === '--desktop',
			})
		}
		expect(() => parseAcpArgs(['--not-a-flag'])).toThrow('Unknown ACP argument')
		await expect(
			acpCommand.handler({
				ctx: {} as never,
				rawArgs: ['--not-a-flag'],
			} as never),
		).rejects.toThrow('Unknown ACP argument')
	})

	it('accepts the terminal UI flags and the permission words', async () => {
		let out = ''
		const write = process.stdout.write.bind(process.stdout)
		process.stdout.write = ((chunk: string | Uint8Array): boolean => {
			out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
			return true
		}) as typeof process.stdout.write
		try {
			await runCli({ argv: ['node', 'namzu', '--help'] })
		} finally {
			process.stdout.write = write
		}
		// An option line of the generated help: it starts with the flag (or its short form), so prose
		// that merely mentions the flag does not count.
		const missing = inventory.flags.terminalUi.flags.filter(
			(flag) => !new RegExp(`^\\s+(?:-\\w, )?${flag}(?:[ ,]|$)`, 'm').test(out),
		)
		expect(missing, `The terminal UI no longer takes: ${missing.join(', ')}\n${RULE}`).toEqual([])
		// Flags an installed build passes that help no longer lists still have to be accepted,
		// and so does the first message after `--`.
		for (const flag of inventory.flags.terminalUi.hiddenFlags) {
			expect(
				await runCli({ argv: ['node', 'namzu', `${flag}=hello`] }),
				`The terminal UI no longer takes ${flag}\n${RULE}`,
			).toBe(0)
		}
		expect(
			await runCli({ argv: ['node', 'namzu', '--', '--hello'] }),
			`The terminal UI no longer takes a first message after --\n${RULE}`,
		).toBe(0)
		const words = inventory.flags.terminalUi.permissionModeValues.filter(
			(word) => !(PERMISSION_MODE_NAMES as readonly string[]).includes(word),
		)
		expect(words, `--permission-mode no longer takes: ${words.join(', ')}\n${RULE}`).toEqual([])
	})

	it('parses --effort and --permission-mode, which refuse a value they do not know', async () => {
		// Nothing starts: the parser refuses the value before any command runs. A flag the parser no
		// longer declares would be reported as unknown, which is also a refusal, so the value that is
		// accepted is checked against the words the application passes.
		const stderr = process.stderr.write.bind(process.stderr)
		let err = ''
		process.stderr.write = ((chunk: string | Uint8Array): boolean => {
			err += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
			return true
		}) as typeof process.stderr.write
		try {
			const code = await runCli({
				argv: ['node', 'namzu', '--permission-mode', 'no-such-mode'],
			})
			expect(code).not.toBe(0)
		} finally {
			process.stderr.write = stderr
		}
		expect(err).toContain('--permission-mode')
		expect(err).toContain('is not a valid value')
	})

	it('keeps the short `computer` commands', async () => {
		expect(inventory.flags.shortCommands.command).toBe('computer')
		// `verbs` is what the application passes now; `legacyVerbs` is what installed
		// ones passed before the verb took two words, and stays accepted though the
		// help does not list it. Each is checked by asking the command to run it, off
		// Windows where nothing is touched.
		for (const verb of [
			...inventory.flags.shortCommands.verbs,
			...(inventory.flags.shortCommands.legacyVerbs ?? []),
		]) {
			const code = await runComputerCommand(verb.split(' '), {
				platform: 'linux',
				env: {},
				loadSetup: async () => {
					throw new Error('setup is not used off Windows')
				},
				out: () => {},
				err: () => {},
				interactive: false,
				ask: async () => 'n',
				now: () => new Date(0),
			})
			expect(code, `namzu computer no longer answers ${verb}\n${RULE}`).not.toBe(64)
		}
		for (const flag of inventory.flags.shortCommands.flags) {
			expect(COMPUTER_HELP, `namzu computer no longer documents ${flag}\n${RULE}`).toContain(flag)
		}
	})
})

describe('what the application reads and hands over', () => {
	it('finds the files it reads in the command line folder', () => {
		const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
			version?: unknown
		}
		expect(typeof pkg.version).toBe('string')
		const sdk = join(ROOT, 'node_modules', '@namzu', 'sdk', 'package.json')
		expect(existsSync(sdk), `${sdk} is missing\n${RULE}`).toBe(true)
		expect(typeof (JSON.parse(readFileSync(sdk, 'utf8')) as { version?: unknown }).version).toBe(
			'string',
		)
		// `dist/bin.js` is built from this file.
		expect(existsSync(join(ROOT, 'src', 'bin.ts'))).toBe(true)
		expect(inventory.kernelFolder.files.map((file) => file.path).sort()).toEqual([
			'dist/bin.js',
			'node_modules/@namzu/sdk/package.json',
			'package.json',
		])
	})

	it('reads the Pal computer folder the installer carries', () => {
		const entry = inventory.environment.handsToKernel.find(
			(item) => item.name === 'NAMZU_PAL_COMPUTER_BUNDLE',
		)
		expect(entry).toBeDefined()
		const folder = join(root, 'pal-computer')
		mkdirSync(folder)
		writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ imageRef: 'example/image:1' }))
		expect(readPalComputerBundle(folder)?.imageRef).toBe('example/image:1')
	})

	it('still names the engines the application chooses between', () => {
		const entry = inventory.environment.handsToKernel.find(
			(item) => item.name === 'NAMZU_PAL_COMPUTER_ENGINE',
		)
		const source = readFileSync(join(ROOT, 'src', 'pals', 'environment.ts'), 'utf8')
		// The check is private to that module, so its own words are what can be read.
		for (const value of entry?.values ?? [])
			expect(source, `engine ${value}\n${RULE}`).toContain(`'${value}'`)
		expect(source).toContain('NAMZU_PAL_COMPUTER_ENGINE must be docker, podman or wslc.')
	})
})

describe('the shapes the application mirrors', () => {
	for (const [file, record] of Object.entries(inventory.shapes.files)) {
		it(`${file} keeps its recorded shapes`, () => {
			const all = shapeDigests(join(ROOT, file))
			const found = Object.fromEntries(
				record.names.filter((name) => name in all).map((name) => [name, all[name] as string]),
			)
			for (const name of record.names)
				expect(name in all, `${name} is no longer exported from ${file}\n${RULE}`).toBe(true)
			const diff: string[] = []
			for (const [name, digest] of Object.entries(found)) {
				if (!(name in record.digests)) diff.push(`added ${name}: ${digest}`)
				else if (record.digests[name] !== digest)
					diff.push(`changed ${name}: ${record.digests[name]} -> ${digest}`)
			}
			for (const name of Object.keys(record.digests))
				if (!(name in found)) diff.push(`removed ${name}`)
			expect(
				diff,
				`${file} (mirrored by ${record.mirroredBy}) differs from the inventory:\n${diff.join('\n')}\n${RULE}`,
			).toEqual([])
		})
	}
})

describe('the closed sets the application reads', () => {
	for (const [field, record] of Object.entries(inventory.enums.fields)) {
		it(`${field} holds the recorded members`, () => {
			const sources = [record.engine].flat()
			const now = [...new Set(sources.flatMap((source) => enumMembers(ROOT, source)))]
			const added = now.filter((member) => !record.members.includes(member))
			const removed = record.members.filter((member) => !now.includes(member))
			expect(
				{ added, removed },
				[
					`${field} (read from ${sources.join(', ')}) differs from desktop-contract/inventory.json.`,
					added.length > 0
						? `New: ${added.join(', ')}. Record it under "members" and make the Desktop reader handle it, or list it under "tolerated" with the reason the reader's fallback is right.`
						: '',
					removed.length > 0
						? `Gone: ${removed.join(', ')}. An installed application may still send or expect it; raise DESKTOP_CONTRACT if it relied on it.`
						: '',
					RULE,
				]
					.filter(Boolean)
					.join('\n'),
			).toEqual({ added: [], removed: [] })
		})
	}
	it('lists no tolerated member that is not a member', () => {
		for (const [field, record] of Object.entries(inventory.enums.fields))
			for (const member of Object.keys(record.tolerated ?? {}))
				expect(record.members, `${field} tolerates ${member}, which it does not list`).toContain(
					member,
				)
	})
})
