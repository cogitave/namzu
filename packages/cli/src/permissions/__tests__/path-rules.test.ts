import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuthorizationGate, NOOP_LOGGER } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { type PermissionsConfig, compilePermissions } from '../rules.js'

const CWD = '/work/app'
const HOME = '/home/pat'

function decide(
	permissions: PermissionsConfig,
	toolName: string,
	path: string,
	context = { cwd: CWD, home: HOME },
) {
	const { rules } = compilePermissions(permissions, undefined, context)
	const gate = new AuthorizationGate(
		{
			enabled: true,
			rules: [...rules],
			allowReadOnlyTools: false,
			denyDangerousPatterns: false,
			logDecisions: false,
		},
		NOOP_LOGGER,
	)
	// The notebook tool names its file `notebook_path`; every other file tool says `path`.
	const toolInput = toolName === 'notebook_edit' ? { notebook_path: path } : { path }
	return gate.evaluate({ toolName, toolInput, toolDef: undefined })
}

describe('file rules read as paths', () => {
	it('match the same file however the call spells it', () => {
		const table: PermissionsConfig = { read: { './.env': 'deny' } }
		for (const spelling of ['.env', './.env', '/work/app/.env', 'src/../.env']) {
			expect(decide(table, 'read', spelling).decision).toBe('deny')
		}
		expect(decide(table, 'read', 'sub/.env').decision).toBe('review')
		expect(decide(table, 'read', '.env.example').decision).toBe('review')
	})

	it('keep * inside one folder and let ** cross folders', () => {
		const table: PermissionsConfig = { edit: { 'src/*.ts': 'allow', 'docs/**': 'allow' } }
		expect(decide(table, 'edit', 'src/a.ts').decision).toBe('allow')
		expect(decide(table, 'edit', 'src/deep/a.ts').decision).toBe('review')
		expect(decide(table, 'edit', 'docs/a/b/c.md').decision).toBe('allow')
	})

	it('start from the right place', () => {
		const table: PermissionsConfig = {
			read: { '//etc/hosts': 'deny', '~/.ssh/**': 'deny', '/secrets/**': 'deny' },
		}
		expect(decide(table, 'read', '/etc/hosts').decision).toBe('deny')
		expect(decide(table, 'read', '~/.ssh/id_ed25519').decision).toBe('deny')
		expect(decide(table, 'read', '/home/pat/.ssh/config').decision).toBe('deny')
		expect(decide(table, 'read', '/work/app/secrets/key.pem').decision).toBe('deny')
		expect(decide(table, 'read', '/secrets/key.pem').decision).toBe('review')
	})

	it('cover everything inside a folder that is named', () => {
		const table: PermissionsConfig = { edit: { build: 'deny' } }
		expect(decide(table, 'edit', 'build/out/main.js').decision).toBe('deny')
		expect(decide(table, 'edit', 'builder/main.js').decision).toBe('review')
	})

	it('apply to the sibling tools: edit covers write, read covers search and listing', () => {
		expect(decide({ edit: { '.env': 'deny' } }, 'write', '.env').decision).toBe('deny')
		expect(decide({ read: { '.env': 'deny' } }, 'grep', '.env').decision).toBe('deny')
		expect(decide({ read: { '.env': 'deny' } }, 'edit', '.env').decision).toBe('deny')
	})

	it('apply to the notebook tool through its notebook_path, in every spelling', () => {
		const table: PermissionsConfig = { edit: { 'private/**': 'deny', 'ok/*.ipynb': 'allow' } }
		for (const spelling of [
			'private/a.ipynb',
			'./private/a.ipynb',
			'/work/app/private/a.ipynb',
			'ok/../private/a.ipynb',
		]) {
			expect(decide(table, 'notebook_edit', spelling).decision).toBe('deny')
		}
		expect(decide(table, 'notebook_edit', 'ok/a.ipynb').decision).toBe('allow')
		expect(decide(table, 'notebook_edit', 'other/a.ipynb').decision).toBe('review')
		// a read deny also refuses the tools that change a file, notebook_edit among them
		expect(
			decide({ read: { 'private/**': 'deny' } }, 'notebook_edit', 'private/a.ipynb').decision,
		).toBe('deny')
	})

	it('ask for review and say which rule and path decided', () => {
		const result = decide({ read: { '*.pem': 'ask' } }, 'read', 'key.pem')
		expect(result.decision).toBe('review')
		expect(result.reason).toContain('/work/app/key.pem')
		expect(result.reason).toContain('*.pem')
	})

	it('let a narrower allow beat a broader deny of the same table', () => {
		const table: PermissionsConfig = { edit: { 'src/**': 'deny', 'src/gen/**': 'allow' } }
		expect(decide(table, 'edit', 'src/gen/a.ts').decision).toBe('allow')
		expect(decide(table, 'edit', 'src/a.ts').decision).toBe('deny')
	})

	it('keep a read deny over a narrower edit or write allow, and over a read allow for the same path', () => {
		const allowlistStyle: PermissionsConfig = {
			read: { '**': 'deny', 'src/**': 'allow' },
			edit: { 'src/**': 'allow' },
			write: { 'src/**': 'allow' },
		}
		expect(decide(allowlistStyle, 'read', 'src/a.ts').decision).toBe('allow')
		expect(decide(allowlistStyle, 'edit', 'src/a.ts').decision).toBe('deny')
		expect(decide(allowlistStyle, 'write', 'src/a.ts').decision).toBe('deny')
		const carveOut: PermissionsConfig = {
			read: { 'src/**': 'deny', 'src/gen/**': 'allow' },
			edit: { 'src/gen/**': 'allow' },
		}
		expect(decide(carveOut, 'read', 'src/gen/a.ts').decision).toBe('allow')
		expect(decide(carveOut, 'edit', 'src/gen/a.ts').decision).toBe('deny')
		expect(decide({ read: 'deny', edit: { 'src/**': 'allow' } }, 'edit', 'src/a.ts').decision).toBe(
			'deny',
		)
	})

	it('treat an omitted search path as the working directory', () => {
		const { rules } = compilePermissions({ read: { '.env': 'deny' } }, undefined, { cwd: CWD })
		const gate = new AuthorizationGate(
			{
				enabled: true,
				rules: [...rules],
				allowReadOnlyTools: false,
				denyDangerousPatterns: false,
				logDecisions: false,
			},
			NOOP_LOGGER,
		)
		expect(gate.evaluate({ toolName: 'ls', toolInput: {}, toolDef: undefined }).decision).toBe(
			'deny',
		)
		// grep and glob search it and skip the denied file (ToolContext.readDenied).
		expect(
			gate.evaluate({ toolName: 'grep', toolInput: { pattern: 'x' }, toolDef: undefined }).decision,
		).not.toBe('deny')
	})

	it('keep a bare * meaning every call', () => {
		expect(decide({ read: { '*': 'allow' } }, 'read', '/anywhere/at/all').decision).toBe('allow')
	})

	it('read through a link to the file it leads to', () => {
		const root = mkdtempSync(join(tmpdir(), 'namzu-path-rules-'))
		const cwd = join(root, 'project')
		mkdirSync(join(cwd, 'src'), { recursive: true })
		mkdirSync(join(root, 'outside'), { recursive: true })
		writeFileSync(join(root, 'outside', 'key'), 'x')
		writeFileSync(join(cwd, '.env'), 'x')
		symlinkSync(join(root, 'outside'), join(cwd, 'src', 'out'))
		symlinkSync(join(cwd, '.env'), join(cwd, 'src', 'plain'))
		const context = { cwd, home: HOME }
		// A link inside an allowed folder does not carry the allow out of it.
		expect(decide({ read: { 'src/**': 'allow' } }, 'read', 'src/out/key', context).decision).toBe(
			'review',
		)
		// A link to a denied file is the denied file.
		expect(decide({ read: { '.env': 'deny' } }, 'read', 'src/plain', context).decision).toBe('deny')
	})
})

describe('a rule on read also covers present_file', () => {
	function decideMany(permissions: PermissionsConfig, paths: string[]) {
		const { rules } = compilePermissions(permissions, undefined, { cwd: CWD, home: HOME })
		const gate = new AuthorizationGate(
			{
				enabled: true,
				rules: [...rules],
				allowReadOnlyTools: false,
				denyDangerousPatterns: false,
				logDecisions: false,
			},
			NOOP_LOGGER,
		)
		return gate.evaluate({ toolName: 'present_file', toolInput: { paths }, toolDef: undefined })
	}

	it('refuses the call when any listed file is denied for reading', () => {
		const table: PermissionsConfig = { read: { './.env': 'deny' } }
		expect(decideMany(table, ['report.md', '.env']).decision).toBe('deny')
		expect(decideMany(table, ['./.env']).decision).toBe('deny')
		expect(decideMany(table, ['report.md']).decision).toBe('review')
	})

	it('allows only when every listed file is allowed', () => {
		const table: PermissionsConfig = { read: { 'docs/**': 'allow' } }
		expect(decideMany(table, ['docs/a.md', 'docs/b/c.md']).decision).toBe('allow')
		expect(decideMany(table, ['docs/a.md', 'secret.txt']).decision).toBe('review')
	})
})

describe('a deny on read also refuses changing the file', () => {
	const table: PermissionsConfig = { read: { '.env': 'deny', 'secrets/**': 'deny' } }

	it('refuses edit and write on the denied path, including a file that does not exist yet', () => {
		for (const tool of ['edit', 'write']) {
			expect(decide(table, tool, '.env').decision).toBe('deny')
			expect(decide(table, tool, 'secrets/new-file.txt').decision).toBe('deny')
		}
	})

	it('holds however the path is spelled', () => {
		for (const spelling of ['./.env', '/work/app/.env', 'src/../.env', 'secrets/a/../b.txt']) {
			expect(decide(table, 'write', spelling).decision).toBe('deny')
		}
		expect(
			decide({ read: { '~/.ssh/**': 'deny' } }, 'write', '~/.ssh/authorized_keys').decision,
		).toBe('deny')
	})

	it('wins over an allow on edit for the same path', () => {
		const both: PermissionsConfig = { read: { '.env': 'deny' }, edit: { '**': 'allow' } }
		expect(decide(both, 'edit', '.env').decision).toBe('deny')
		expect(decide(both, 'edit', 'src/a.ts').decision).toBe('allow')
	})

	it('wins over an edit or write allow whatever order the keys are written in', () => {
		const first: PermissionsConfig = { edit: { '.env': 'allow' }, read: { '.env': 'deny' } }
		expect(decide(first, 'edit', '.env').decision).toBe('deny')
		expect(decide(first, 'write', '.env').decision).toBe('deny')
		const writeFirst: PermissionsConfig = { write: { '.env': 'allow' }, read: { '.env': 'deny' } }
		expect(decide(writeFirst, 'write', '.env').decision).toBe('deny')
		const broad: PermissionsConfig = {
			edit: { 'src/**': 'allow' },
			read: { 'src/secret/**': 'deny' },
		}
		expect(decide(broad, 'write', 'src/secret/x').decision).toBe('deny')
		expect(decide(broad, 'edit', 'src/a.ts').decision).toBe('allow')
	})

	it('a whole-tool or all-wildcard read deny also refuses edit and write', () => {
		for (const config of [
			{ read: { '**': 'deny' } },
			{ read: { '*': 'deny' } },
			{ read: 'deny' },
		] as PermissionsConfig[]) {
			expect(decide(config, 'edit', '.env').decision).toBe('deny')
			expect(decide(config, 'write', '.env').decision).toBe('deny')
		}
	})

	it('leaves other paths alone', () => {
		expect(decide(table, 'write', 'src/a.ts').decision).toBe('review')
		expect(decide(table, 'edit', '.env.example').decision).toBe('review')
	})

	it('does not carry an allow or an ask on read over to writing', () => {
		expect(decide({ read: { '.env': 'allow' } }, 'write', '.env').decision).toBe('review')
		expect(decide({ read: { '.env': 'ask' } }, 'write', '.env').decision).toBe('review')
	})

	it('is one way: a deny on edit still lets the file be read', () => {
		const editDeny: PermissionsConfig = { edit: { '.env': 'deny' } }
		expect(decide(editDeny, 'write', '.env').decision).toBe('deny')
		expect(decide(editDeny, 'read', '.env').decision).toBe('review')
	})

	it('follows a link to the denied file', () => {
		const root = mkdtempSync(join(tmpdir(), 'namzu-path-rules-'))
		const cwd = join(root, 'project')
		mkdirSync(join(cwd, 'src'), { recursive: true })
		writeFileSync(join(cwd, '.env'), 'x')
		symlinkSync(join(cwd, '.env'), join(cwd, 'src', 'plain'))
		expect(
			decide({ read: { '.env': 'deny' } }, 'write', 'src/plain', { cwd, home: HOME }).decision,
		).toBe('deny')
	})
})
