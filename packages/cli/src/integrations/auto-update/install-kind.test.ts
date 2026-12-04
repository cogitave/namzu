import { describe, expect, it } from 'vitest'

import { classifyInstall, pnpmGlobalDirFor } from './install-kind.js'

const never = () => false
const always = () => true

const classify = (
	packageRoot: string,
	extra: Partial<Parameters<typeof classifyInstall>[0]> = {},
) =>
	classifyInstall({
		packageRoot,
		platform: 'linux',
		exists: never,
		writable: always,
		...extra,
	})

describe('install classification', () => {
	it('recognises an npm global installation and whether its folders are writable', () => {
		expect(classify('/home/a/.nvm/versions/node/v22/lib/node_modules/@namzu/cli')).toMatchObject({
			kind: 'npm-global',
			prefix: '/home/a/.nvm/versions/node/v22',
			owned: false,
			writable: true,
		})
		expect(classify('/usr/lib/node_modules/@namzu/cli', { writable: never })).toMatchObject({
			kind: 'npm-global',
			prefix: '/usr',
			writable: false,
		})
	})

	it('knows the installer fallback prefix inside the Namzu home is Namzu-owned', () => {
		expect(
			classify('/home/a/.namzu/lib/node_modules/@namzu/cli', { namzuHome: '/home/a/.namzu' }),
		).toMatchObject({ kind: 'npm-global', owned: true })
	})

	it('needs the scope folder and the prefix writable, not just one of them', () => {
		const seen: string[] = []
		classify('/opt/n/lib/node_modules/@namzu/cli', {
			writable: (path) => {
				seen.push(path)
				return true
			},
		})
		expect(seen).toEqual(['/opt/n/lib/node_modules/@namzu', '/opt/n'])
	})

	it('recognises a pnpm global installation by the store path it really runs from', () => {
		const root =
			'/home/a/.local/share/pnpm/global/5/.pnpm/@namzu+cli@41.0.0/node_modules/@namzu/cli'
		expect(classify(root)).toMatchObject({
			kind: 'pnpm-global',
			globalDir: '/home/a/.local/share/pnpm/global/5',
			writable: true,
		})
		expect(pnpmGlobalDirFor(root)).toBe('/home/a/.local/share/pnpm/global/5')
		expect(pnpmGlobalDirFor('/usr/lib/node_modules/@namzu/cli')).toBeNull()
	})

	it.each([
		[
			'the store inside the global folder',
			'/home/a/.local/share/pnpm/global/5/.pnpm/@namzu+cli@41.0.0/node_modules/@namzu/cli',
			'/home/a/.local/share/pnpm/global/5',
		],
		[
			'the store under node_modules, as older pnpm keeps it',
			'/home/a/.local/share/pnpm/global/4/node_modules/.pnpm/@namzu+cli@40.2.0/node_modules/@namzu/cli',
			'/home/a/.local/share/pnpm/global/4',
		],
		[
			'the link, when the path was not resolved',
			'/home/a/.local/share/pnpm/global/5/node_modules/@namzu/cli',
			'/home/a/.local/share/pnpm/global/5',
		],
		[
			'macOS',
			'/Users/a/Library/pnpm/global/5/node_modules/.pnpm/@namzu+cli@41.0.0/node_modules/@namzu/cli',
			'/Users/a/Library/pnpm/global/5',
		],
	])('recognises a pnpm global installation laid out as %s', (_name, root, globalDir) => {
		expect(pnpmGlobalDirFor(root)).toBe(globalDir)
		expect(classify(root)).toMatchObject({ kind: 'pnpm-global', globalDir, writable: true })
	})

	it('reads older Windows pnpm layouts as pnpm too, and leaves them to the person', () => {
		const root =
			'C:\\Users\\A\\AppData\\Local\\pnpm\\global\\4\\node_modules\\.pnpm\\@namzu+cli@40.2.0\\node_modules\\@namzu\\cli'
		expect(pnpmGlobalDirFor(root)).toBe('C:\\Users\\A\\AppData\\Local\\pnpm\\global\\4')
		expect(classify(root, { platform: 'win32' })).toMatchObject({
			kind: 'pnpm-global',
			writable: false,
		})
	})

	it('does not take a project that happens to contain the package for a pnpm global folder', () => {
		expect(
			pnpmGlobalDirFor('/work/app/node_modules/.pnpm/@namzu+cli@1.0.0/node_modules/@namzu/cli'),
		).toBeNull()
		expect(pnpmGlobalDirFor('/work/app/node_modules/@namzu/cli')).toBeNull()
		expect(pnpmGlobalDirFor('/home/a/.local/share/pnpm/global/node_modules/@namzu/cli')).toBeNull()
	})

	it('leaves a pnpm global installation on Windows to the person, who is given the command', () => {
		const root =
			'C:\\Users\\A\\AppData\\Local\\pnpm\\global\\5\\.pnpm\\@namzu+cli@41.0.0\\node_modules\\@namzu\\cli'
		expect(classify(root, { platform: 'win32' })).toMatchObject({
			kind: 'pnpm-global',
			writable: false,
		})
	})

	it('never treats a source checkout as updatable', () => {
		expect(
			classify('/work/namzu/packages/cli', { exists: (p) => p.endsWith('pnpm-workspace.yaml') }),
		).toEqual({ kind: 'development', root: '/work/namzu/packages/cli' })
		expect(
			classify('/work/namzu/packages/cli', { exists: (p) => p.endsWith('/src') }),
		).toMatchObject({ kind: 'development' })
	})

	it('never treats npx, dlx or the Desktop copy as updatable', () => {
		expect(classify('/home/a/.npm/_npx/abc123/node_modules/@namzu/cli')).toMatchObject({
			kind: 'ephemeral',
		})
		expect(classify('/home/a/.cache/pnpm/dlx-9f/node_modules/@namzu/cli')).toMatchObject({
			kind: 'ephemeral',
		})
		expect(
			classify('C:\\Users\\A\\AppData\\Local\\Programs\\Namzu\\resources\\cli', {
				platform: 'win32',
			}),
		).toMatchObject({ kind: 'desktop' })
		expect(
			classify('/opt/anything/lib/node_modules/@namzu/cli', { isElectron: true }),
		).toMatchObject({
			kind: 'desktop',
		})
	})

	it('never touches a kernel the Desktop app fetched into its own data folder', () => {
		const posixRoot = '/home/a/.config/Namzu/kernel/versions/51.2.0'
		const winRoot = 'C:\\Users\\A\\AppData\\Roaming\\Namzu\\kernel\\versions\\51.2.0'
		// Run by the app's own program: the Electron flag is set.
		expect(classify(posixRoot, { isElectron: true })).toMatchObject({ kind: 'desktop' })
		expect(classify(winRoot, { platform: 'win32', isElectron: true })).toMatchObject({
			kind: 'desktop',
		})
		// Run by a plain node (a self-check, a developer): the layout alone says so.
		expect(classify(posixRoot)).toMatchObject({ kind: 'desktop', root: posixRoot })
		expect(classify(`${posixRoot}/`)).toMatchObject({ kind: 'desktop' })
		expect(classify(winRoot, { platform: 'win32' })).toMatchObject({ kind: 'desktop' })
		// Even when a project-looking folder sits above it.
		expect(classify(posixRoot, { exists: (p) => p.endsWith('pnpm-workspace.yaml') })).toMatchObject(
			{ kind: 'desktop' },
		)
		// A path that only resembles it is not claimed.
		expect(classify('/srv/kernel/versions/51.2.0/extra')).toMatchObject({ kind: 'unknown' })
	})

	it('calls any other layout unknown instead of guessing', () => {
		expect(classify('/srv/vendored/namzu')).toEqual({
			kind: 'unknown',
			root: '/srv/vendored/namzu',
		})
	})

	it('does not mistake a project-local Windows install for a global prefix', () => {
		const root = 'C:\\proj\\node_modules\\@namzu\\cli'
		expect(classify(root, { platform: 'win32' })).toMatchObject({ kind: 'unknown' })
		expect(
			classify(root, { platform: 'win32', exists: (p) => p.endsWith('namzu.cmd') }),
		).toMatchObject({ kind: 'npm-global', prefix: 'C:\\proj' })
		expect(
			classify('C:\\Users\\A\\.namzu\\node_modules\\@namzu\\cli', {
				platform: 'win32',
				namzuHome: 'C:\\Users\\A\\.namzu',
			}),
		).toMatchObject({ kind: 'npm-global', owned: true })
	})
})

describe('a private folder that holds Namzu (wrapper)', () => {
	const root = '/home/a/.namzu/dev/main/node_modules/@namzu/cli'
	const manifest = '/home/a/.namzu/dev/main/package.json'
	const withManifest = (text: string | null) =>
		classify(root, {
			exists: (path) => path === manifest && text !== null,
			readText: () => text ?? '',
		})

	it('knows a folder built from local tarballs, as a script leaves it', () => {
		expect(
			withManifest(
				JSON.stringify({ dependencies: { '@namzu/cli': 'file:tgz/namzu-cli-63.1.0.tgz' } }),
			),
		).toEqual({ kind: 'wrapper', root, wrapperDir: '/home/a/.namzu/dev/main', spec: 'local' })
	})

	it('knows a folder that asks for a registry version', () => {
		expect(
			withManifest(JSON.stringify({ dependencies: { '@namzu/cli': '^63.1.0' } })),
		).toMatchObject({
			kind: 'wrapper',
			spec: 'registry',
		})
	})

	it('stays unknown without a manifest, with an unreadable one, or one that does not ask for Namzu', () => {
		expect(withManifest(null)).toEqual({ kind: 'unknown', root })
		expect(withManifest('{ not json')).toEqual({ kind: 'unknown', root })
		expect(withManifest(JSON.stringify({ dependencies: { left: '1.0.0' } }))).toEqual({
			kind: 'unknown',
			root,
		})
	})
})
