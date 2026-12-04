import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it, vi } from 'vitest'

import {
	declaredWriteEscalation,
	expandBraces,
	protectedRoots,
	shellEscalations,
} from '../path-escalation.js'

const base = mkdtempSync(join(tmpdir(), 'namzu-path-escalation-'))
// The Namzu home is the one `HOME` names, so a managed worktree is judged against it.
vi.stubEnv('HOME', base)
vi.stubEnv('NAMZU_HOME', '')
afterAll(() => {
	vi.unstubAllEnvs()
	rmSync(base, { recursive: true, force: true })
})

// A managed worktree lies under `.namzu` by construction.
const worktree = join(base, '.namzu', 'projects', 'p', 'worktrees', 'w')
const elsewhere = join(base, 'elsewhere')
mkdirSync(join(worktree, 'src'), { recursive: true })
mkdirSync(join(worktree, '.git', 'hooks'), { recursive: true })
mkdirSync(elsewhere, { recursive: true })

describe('what a declared write path reaches', () => {
	it('asks about a protected name below the root', async () => {
		expect(await declaredWriteEscalation([worktree], '.git/hooks/pre-commit')).toBe(
			join(worktree, '.git', 'hooks', 'pre-commit'),
		)
	})

	it('does not ask about every file in a root that itself sits under .namzu', async () => {
		expect(await declaredWriteEscalation([worktree], 'src/a.ts')).toBeUndefined()
		expect(await declaredWriteEscalation([worktree], join(worktree, 'src', 'a.ts'))).toBeUndefined()
	})

	it('asks about .namzu itself when it lies in no root', async () => {
		expect(await declaredWriteEscalation([elsewhere], join(base, '.namzu', 'config.yaml'))).toBe(
			join(base, '.namzu', 'config.yaml'),
		)
	})

	it('follows a link: a plain name that leads into a protected directory is protected', async () => {
		symlinkSync(join(worktree, '.git'), join(elsewhere, 'innocent'))
		expect(await declaredWriteEscalation([elsewhere], 'innocent/hooks/post-commit')).toBeDefined()
	})
})

describe('what a shell line reaches', () => {
	const reach = (line: string, roots: readonly string[] = [worktree], reviewOutside = true) =>
		shellEscalations(line, 'bash', { roots, reviewOutside })

	it('reads a path under a link made earlier in the same line as outside', async () => {
		const through = await reach('ln -s /etc l && cd l && echo x > passwd')
		expect(through.outsidePaths).not.toEqual([])
		const direct = await reach('ln -s /etc l && echo x > l/passwd')
		expect(direct.outsidePaths).not.toEqual([])
		// A line that makes no link keeps its meaning.
		expect((await reach('cd src && echo x > passwd')).outsidePaths).toEqual([])
	})

	it('finds a redirection into a protected path and one outside the roots', async () => {
		const found = await reach('echo x > .git/hooks/post-commit; echo y > /etc/namzu-test')
		expect(found.protectedPaths).toEqual([join(worktree, '.git', 'hooks', 'post-commit')])
		expect(found.outsidePaths).toEqual(['/etc/namzu-test'])
	})

	it('reads ~ as the home directory for both questions', async () => {
		const found = await reach('cat ~/.ssh/id_ed25519; touch ~/.bashrc')
		expect(found.protectedPaths.length).toBe(1)
		expect(found.outsidePaths.length).toBe(2)
	})

	it('reads the working-directory variable as the directory the line starts in for a read-only line', async () => {
		const out = join(worktree, '..', 'secret')
		const through = await reach('cat "$PWD/../secret"')
		expect(through.outsidePaths).toEqual((await reach(`cat ${out}`)).outsidePaths)
		expect(through.outsidePaths).toEqual([out])
		expect((await reach('cat "${PWD}/../secret"')).outsidePaths).toEqual([out])
		expect((await reach('cat $PWD/../secret')).outsidePaths).toEqual([out])
		// Plain read-only lines inside the roots are left alone.
		for (const line of ['cat "$PWD/README.md"', 'ls $PWD', 'grep -r foo "$PWD/src"']) {
			const found = await reach(line)
			expect(found.outsidePaths, line).toEqual([])
			expect(found.protectedPaths, line).toEqual([])
		}
	})

	it('leaves the variable to run time on every line the read-only recogniser does not accept', async () => {
		for (const line of [
			'PWD=/etc; rm "$PWD/x"',
			'rm "$PWD/x"',
			'export PWD=/etc && echo x > $PWD/hosts',
			'export "PWD=/etc"; echo x > "$PWD/hosts"',
			'read P\\WD; echo x > "$PWD/hosts"',
			'for PWD in /etc; do echo x > $PWD/hosts; done',
			'declare PWD=/etc; echo x > "$PWD/hosts"',
			'eval "PWD=/etc"; echo x > "$PWD/hosts"',
			'printf -v PWD /etc; echo x > "$PWD/hosts"',
			'f() { PWD=/etc; }; f; echo x > "$PWD/hosts"',
			'cd /etc; rm "$PWD/x"',
			'cd src && printf a > "$PWD/x"',
			'echo x > "$PWD/inside"',
		]) {
			expect((await reach(line)).outsidePaths, line).not.toEqual([])
		}
	})

	it('does not resolve an unquoted variable when the start directory holds a space', async () => {
		const spaced = join(base, 'a dir')
		mkdirSync(spaced, { recursive: true })
		const reachFrom = (line: string) =>
			shellEscalations(line, 'bash', { roots: [spaced], cwd: spaced, reviewOutside: true })
		expect((await reachFrom('echo x > $PWD/hosts')).outsidePaths).not.toEqual([])
		// The read-only line is asked about: split, the word names other paths.
		expect((await reachFrom('cat $PWD/x')).outsidePaths).not.toEqual([])
		expect((await reachFrom('cat "$PWD/x"')).outsidePaths).toEqual([])
	})

	it('asks about an unquoted variable when the start directory holds a backslash or a glob character', async () => {
		// A glob reads a backslash in an expanded value as an escape: from
		// `a\b`, `cat $PWD/*` lists the sibling `ab`, outside the roots.
		for (const name of ['a\\b', 'a*b', 'a[b']) {
			const odd = join(base, name)
			mkdirSync(odd, { recursive: true })
			const reachFrom = (line: string) =>
				shellEscalations(line, 'bash', { roots: [odd], cwd: odd, reviewOutside: true })
			expect((await reachFrom('cat $PWD/*')).outsidePaths, name).not.toEqual([])
			expect((await reachFrom('ls $PWD')).outsidePaths, name).not.toEqual([])
		}
		// Quoted, the value is neither split nor globbed, so a backslash is plain.
		const slashed = join(base, 'a\\b')
		expect(
			(
				await shellEscalations('cat "$PWD/x"', 'bash', {
					roots: [slashed],
					cwd: slashed,
					reviewOutside: true,
				})
			).outsidePaths,
		).toEqual([])
	})

	it('reports nothing outside the roots when the turn does not review them, but still the floors', async () => {
		const found = await reach('cat /etc/hosts; touch .envrc; rm -rf "$X/"', [worktree], false)
		expect(found.outsidePaths).toEqual([])
		expect(found.protectedPaths).toEqual([join(worktree, '.envrc')])
		expect(found.dangerousRemoval).toMatch(/\$X is empty/)
	})

	it('names a write decided at runtime as spelled, and leaves a read of one alone', async () => {
		expect((await reach('echo x > "$OUT"')).outsidePaths).toEqual(['$OUT'])
		expect((await reach('cat "$IN"')).outsidePaths).toEqual([])
	})

	it('follows a literal cd to a directory inside the roots for a later relative write', async () => {
		expect((await reach('cd src && echo x > out.txt')).outsidePaths).toEqual([])
		expect((await reach('cd src && touch a.txt')).outsidePaths).toEqual([])
		expect((await reach('cd src && cd . && touch a.txt')).outsidePaths).toEqual([])
		expect((await reach('cd src && cat a.txt')).outsidePaths).toEqual([])
	})

	it('still flags a write after a cd it cannot follow', async () => {
		expect((await reach('cd "$DIR" && touch a.txt')).outsidePaths).toContain('a.txt')
		expect((await reach('cd /elsewhere && echo x > f')).outsidePaths).toContain('f')
		expect((await reach('cd ~ && touch a.txt')).outsidePaths).toContain('a.txt')
		expect((await reach('pushd src && touch a.txt')).outsidePaths).toContain('a.txt')
		expect((await reach('cd - && touch a.txt')).outsidePaths).toContain('a.txt')
	})

	it('still flags a cd that leaves the roots, and a write that climbs out after one inside', async () => {
		expect((await reach('cd .. && touch a.txt')).outsidePaths.length).toBeGreaterThan(0)
		expect((await reach('cd src && echo x > ../../out.txt')).outsidePaths.length).toBeGreaterThan(0)
	})

	it('judges a write before the cd by where the line began', async () => {
		expect((await reach('echo x > out.txt && cd src')).outsidePaths).toEqual([])
		expect((await reach('echo x > ../out.txt && cd src')).outsidePaths.length).toBe(1)
	})

	it('reads the protected name through the directory a cd moved to', async () => {
		const found = await reach('cd .git && echo x > config')
		expect(found.protectedPaths).toContain(join(worktree, '.git', 'config'))
	})

	it('does not trust a redirection it cannot tie to a command once a cd is in the line', async () => {
		expect((await reach('cd src; { echo x; } > out.txt')).outsidePaths).toContain('out.txt')
	})

	it('checks a glob at its directory', async () => {
		expect((await reach('cat /etc/*.conf')).outsidePaths).toEqual(['/etc'])
		expect((await reach('cat src/*.ts')).outsidePaths).toEqual([])
	})

	it('expands a brace list so a protected name inside it is seen', async () => {
		const found = await reach('cp payload {.bashrc,.zshrc}')
		expect(found.protectedPaths).toEqual([join(worktree, '.bashrc'), join(worktree, '.zshrc')])
	})

	it('leaves an ordinary line alone', async () => {
		expect(await reach('cat src/a.ts; ls .; echo x > src/out.txt')).toEqual({
			outsidePaths: [],
			protectedPaths: [],
		})
	})

	it('counts an added directory as a root', async () => {
		const found = await reach(`cat ${elsewhere}/x.txt`, [worktree, elsewhere])
		expect(found.outsidePaths).toEqual([])
	})
})

describe('expandBraces', () => {
	it('expands comma lists and leaves the rest', () => {
		expect(expandBraces('a{b,c}d')).toEqual(['abd', 'acd'])
		expect(expandBraces('{a,b}{1,2}')).toEqual(['a1', 'a2', 'b1', 'b2'])
		expect(expandBraces('{a}')).toEqual(['{a}'])
		expect(expandBraces('plain')).toEqual(['plain'])
	})

	it('is bounded', () => {
		expect(expandBraces('{1,2,3,4}{1,2,3,4}{1,2,3,4}').length).toBeLessThanOrEqual(16)
	})
})

describe('a shell write into the session scratch folder', () => {
	const scratch = join(base, 'scratch')
	mkdirSync(scratch, { recursive: true })
	const reach = (line: string, scratchpadDirectory: string | null = scratch) =>
		shellEscalations(line, 'bash', {
			roots: scratchpadDirectory === null ? [worktree] : [worktree, scratchpadDirectory],
			reviewOutside: true,
			...(scratchpadDirectory !== null ? { scratchpadDirectory } : {}),
		})

	it('does not ask for a target named through $NAMZU_SCRATCH or by its literal path', async () => {
		expect((await reach('printf a > $NAMZU_SCRATCH/out.csv')).outsidePaths).toEqual([])
		expect((await reach('printf a > "${NAMZU_SCRATCH}/out.csv"')).outsidePaths).toEqual([])
		expect((await reach(`printf a > ${scratch}/out.csv`)).outsidePaths).toEqual([])
		expect((await reach('cp x.txt $NAMZU_SCRATCH/x.txt')).outsidePaths).toEqual([])
	})

	it('still asks for anything else outside the roots', async () => {
		expect((await reach('printf a > /etc/namzu-test')).outsidePaths).toEqual(['/etc/namzu-test'])
		expect((await reach('printf a > $NAMZU_SCRATCH/../../etc/x')).outsidePaths).not.toEqual([])
		expect((await reach('printf a > $NAMZU_SCRATCH/$X')).outsidePaths).not.toEqual([])
		expect((await reach('printf a > $OTHER/out.csv')).outsidePaths).not.toEqual([])
	})

	it('asks when the line changes the variable, or when there is no scratch folder', async () => {
		expect(
			(await reach('NAMZU_SCRATCH=/etc; printf a > $NAMZU_SCRATCH/x')).outsidePaths,
		).not.toEqual([])
		expect((await reach('printf a > $NAMZU_SCRATCH/x', null)).outsidePaths).not.toEqual([])
	})
})

describe('a root whose own path is protected', () => {
	const project = join(base, 'project')
	const kinds: readonly (readonly [string, string])[] = [
		['the Namzu home', join(base, 'home', '.namzu')],
		['a .git folder', join(project, '.git')],
		['a project .namzu', join(project, '.namzu')],
		['a .vscode folder', join(project, '.vscode')],
		['an .ssh folder', join(base, 'home', '.ssh')],
		['an .aws folder', join(base, 'home', '.aws')],
	]
	for (const [, dir] of kinds) mkdirSync(dir, { recursive: true })
	mkdirSync(join(project, 'src'), { recursive: true })

	for (const [label, dir] of kinds) {
		const file = join(dir, 'file.txt')
		it(`asks for a file tool write when ${label} is an added root`, async () => {
			expect(await declaredWriteEscalation([project, dir], file)).toBe(file)
		})
		it(`asks for a file tool write when ${label} is the working directory`, async () => {
			expect(await declaredWriteEscalation([dir], file)).toBe(file)
			expect(await declaredWriteEscalation([dir], 'file.txt')).toBe(file)
		})
		it(`asks for a shell write when ${label} is an added root`, async () => {
			const found = await shellEscalations(`touch ${file}`, 'bash', {
				roots: [project, dir],
				reviewOutside: true,
			})
			expect(found.protectedPaths).toEqual([file])
		})
		it(`asks for a shell write when ${label} is the working directory`, async () => {
			const found = await shellEscalations('echo x > file.txt', 'bash', {
				roots: [dir],
				cwd: dir,
				reviewOutside: true,
			})
			expect(found.protectedPaths).toEqual([file])
		})
	}

	it('asks through a symlinked added root that leads into a protected folder', async () => {
		const link = join(elsewhere, 'link-to-home')
		symlinkSync(join(base, 'home', '.namzu'), link)
		expect(await declaredWriteEscalation([project, link], join(link, 'config.yaml'))).toBeDefined()
	})

	it('leaves the parent of a .git folder as before: ordinary files pass, .git still asks', async () => {
		expect(await declaredWriteEscalation([project], 'src/a.ts')).toBeUndefined()
		expect(await declaredWriteEscalation([project], '.git/hooks/pre-commit')).toBeDefined()
	})

	it('leaves a home folder as an added root unchanged', async () => {
		const home = join(base, 'home')
		expect(await declaredWriteEscalation([project, home], join(home, 'notes.txt'))).toBeUndefined()
		expect(await declaredWriteEscalation([project, home], join(home, '.ssh', 'id'))).toBeDefined()
		expect(await declaredWriteEscalation([project, home], join(home, '.bashrc'))).toBeDefined()
	})

	it('keeps the managed worktree excuse, and its own .git and .namzu stay protected', async () => {
		expect(await declaredWriteEscalation([worktree], join(worktree, 'src', 'a.ts'))).toBeUndefined()
		expect(
			await declaredWriteEscalation([worktree], join(worktree, '.git', 'hooks', 'x')),
		).toBeDefined()
		expect(
			await declaredWriteEscalation([worktree], join(worktree, '.namzu', 'settings.json')),
		).toBeDefined()
	})

	it('does not excuse a look-alike worktree whose home sits under a protected folder', async () => {
		const fake = join(project, '.git', 'projects', 'p', 'worktrees', 'w')
		mkdirSync(fake, { recursive: true })
		expect(await declaredWriteEscalation([fake], join(fake, 'a.txt'))).toBeDefined()
	})

	it('names the protected roots among a list, and not a managed worktree', () => {
		expect(
			protectedRoots([project, join(project, '.git'), worktree, join(base, 'home', '.ssh')]),
		).toEqual([join(project, '.git'), join(base, 'home', '.ssh')])
	})

	it('keeps the excuse for a folder inside a managed worktree, used as the working directory or an added root', async () => {
		const sub = join(worktree, 'pkg')
		mkdirSync(sub, { recursive: true })
		expect(await declaredWriteEscalation([sub], 'a.ts')).toBeUndefined()
		expect(await declaredWriteEscalation([project, sub], join(sub, 'a.ts'))).toBeUndefined()
		const found = await shellEscalations('touch a.ts', 'bash', {
			roots: [sub],
			cwd: sub,
			reviewOutside: true,
		})
		expect(found.protectedPaths).toEqual([])
		expect(protectedRoots([sub])).toEqual([])
		// What is protected inside the worktree stays protected, even as a root.
		expect(await declaredWriteEscalation([join(worktree, '.git')], 'x')).toBeDefined()
		expect(await declaredWriteEscalation([join(worktree, '.namzu')], 'x')).toBeDefined()
	})

	it('does not excuse a .namzu folder that is not the Namzu home', async () => {
		const planted = join(base, 'repoB', '.namzu', 'projects', 's', 'worktrees', 'n')
		mkdirSync(join(planted, 'pkg'), { recursive: true })
		expect(await declaredWriteEscalation([planted], 'x')).toBeDefined()
		expect(await declaredWriteEscalation([join(planted, 'pkg')], 'x')).toBeDefined()
	})

	it('does not excuse a worktree whose slug or name is itself a protected folder name', async () => {
		const gitNamed = join(base, '.namzu', 'projects', 's', 'worktrees', '.git')
		mkdirSync(join(gitNamed, 'hooks'), { recursive: true })
		expect(await declaredWriteEscalation([join(gitNamed, 'hooks')], 'pre-commit')).toBeDefined()
		expect(await declaredWriteEscalation([gitNamed], 'hooks/pre-commit')).toBeDefined()
		const slugNamed = join(base, '.namzu', 'projects', '.git', 'worktrees', 'n')
		mkdirSync(slugNamed, { recursive: true })
		expect(await declaredWriteEscalation([slugNamed], 'x')).toBeDefined()
	})
})

describe('a download, copy or unpack that writes a protected file', () => {
	const project = join(base, 'dl-project')
	const home = join(base, '.namzu')
	mkdirSync(join(project, '.git', 'hooks'), { recursive: true })
	mkdirSync(home, { recursive: true })
	const asks = async (line: string, roots: readonly string[], cwd?: string) => {
		const found = await shellEscalations(line, 'bash', {
			roots,
			...(cwd !== undefined ? { cwd } : {}),
			reviewOutside: false,
		})
		return found.protectedPaths.length > 0
	}
	const inRepo: readonly string[] = [
		'curl -o .git/hooks/pre-commit http://x',
		'curl -o.git/hooks/pre-commit http://x',
		'curl --output=.git/hooks/pre-commit http://x',
		'curl --output-dir .git/hooks -O http://x/pre-commit',
		'wget -O .git/hooks/pre-commit http://x',
		'wget -P .git/hooks http://x',
		'dd if=/tmp/h of=.git/hooks/pre-commit',
		'install /tmp/h .git/hooks/pre-commit',
		'install -t .git/hooks /tmp/h',
		'tar -C .git/hooks -xf a.tar',
		'tar xf a.tar -C .git/hooks',
		'tar -cf .git/hooks/pre-commit src',
		'unzip a.zip -d .git/hooks',
		'rsync -a f .git/hooks/',
		'git clone /tmp/x .git/hooks/y',
		'git -C .git clone /tmp/x y',
	]
	for (const line of inRepo) {
		it(`asks for \`${line}\``, async () => {
			expect(await asks(line, [project], project)).toBe(true)
		})
	}

	it('asks when the Namzu home is the working directory and the target is relative', async () => {
		for (const line of [
			`curl -o ${join(home, 'settings.json')} http://x`,
			'dd if=/tmp/h of=settings.json',
			'install /etc/hostname settings.json',
			'tar -xf a.tar',
			'unzip a.zip',
			'wget http://x',
			'rsync -a f ./',
			'git clone /tmp/x y',
		])
			expect(await asks(line, [project, home], home)).toBe(true)
	})

	it('leaves ordinary downloads and unpacks into the project alone', async () => {
		for (const line of [
			'curl -o out.json http://x',
			'curl http://x',
			'wget -O out.txt http://x',
			'dd if=a of=b',
			'tar -C src -xf a.tar',
			'tar -tf a.tar',
			'unzip -l a.zip',
			'rsync -a src/ dist/',
			'git clone /tmp/x vendor/y',
		])
			expect(await asks(line, [project], project)).toBe(false)
	})

	it('names the file a copy or move into a directory writes inside it', async () => {
		// The line names only the directory; the file it creates there is named
		// too, so a protected name that matches the file still asks instead of
		// being bypassed by naming the directory.
		const writtenTo = async (line: string) =>
			(
				await shellEscalations(line, 'bash', {
					roots: [project],
					cwd: project,
					reviewOutside: false,
				})
			).protectedPaths
		// The destination directory is an ordinary one, so the only protected
		// path is the file derived inside it: `SKILL.md` is protected wherever
		// it sits.
		for (const line of [
			'cp SKILL.md assets/',
			'cp -t assets SKILL.md',
			'cp --target-directory=assets SKILL.md',
		])
			expect(await writtenTo(line), line).toEqual([join(project, 'assets', 'SKILL.md')])
		// `mv` removes its source, so that source is a protected write of its
		// own; the file the move puts in the directory is named beside it.
		expect(await writtenTo('mv SKILL.md assets/')).toEqual([
			join(project, 'SKILL.md'),
			join(project, 'assets', 'SKILL.md'),
		])
		// `-T` says the destination is the file itself, so nothing lands inside
		// it; `--parents` keeps the source's own path under the directory.
		expect(await writtenTo('cp -T SKILL.md assets/')).toEqual([])
		expect(await writtenTo('cp --parents src/SKILL.md assets/')).toEqual([
			join(project, 'assets', 'src', 'SKILL.md'),
		])
		// Without a directory spelling the destination names a file, not a
		// directory, so no file is derived from it.
		for (const line of ['cp SKILL.md assets', 'cp a.txt src/', 'mv notes.txt src/'])
			expect(await writtenTo(line), line).toEqual([])
	})
})

describe('valued flags, rsync filters and the other writers that plant a protected file', () => {
	const project = join(base, 'flags-project')
	const home = join(base, '.namzu')
	mkdirSync(join(project, '.git', 'hooks'), { recursive: true })
	mkdirSync(join(home, 'skills'), { recursive: true })
	const run = async (line: string, roots: readonly string[], reviewOutside: boolean) =>
		shellEscalations(line, 'bash', { roots, cwd: project, reviewOutside })
	const modes: readonly [string, readonly string[], boolean][] = [
		['not reviewing outside', [project], false],
		['reviewing outside', [project], true],
		['with the Namzu home added', [project, home], false],
	]

	const hostile: readonly string[] = [
		`git clone ./src ${join(home, 'skills', 'x')}`,
		`git clone --depth 1 ./src ${join(home, 'skills', 'x')}`,
		`git clone --branch main ./src ${join(home, 'skills', 'x')}`,
		'git clone -b main ./src .git/hooks/x',
		`git clone -o up ./src ${join(home, 'skills', 'x')}`,
		`git clone -c a=b ./src ${join(home, 'skills', 'x')}`,
		`git clone -q --depth 1 ./src ${join(home, 'skills', 'x')}`,
		`git clone --depth 1 https://example.test/a/b.git ${join(home, 'skills', 'x')}`,
		`git init -b main ${join(home, 'skills', 'x')}`,
		'git init --template /tmp/t .git/hooks/y',
		'git init --object-format sha1 .git/hooks/y',
		'unzip -d.git/hooks a.zip',
		'unzip -qo a.zip -d.git/hooks',
		'tar -Af .git/hooks/x.tar a.tar',
		'tar --append -f .git/hooks/x.tar a',
		'tar --update -f .git/hooks/x.tar a',
		'tar --delete -f .git/hooks/x.tar a',
		'ln -s /tmp/h .git/hooks/pre-commit',
		'zip -r .git/hooks/pre-commit a',
		'patch .git/hooks/pre-commit < /tmp/p',
		'truncate -s0 .git/hooks/pre-commit',
		"perl -pi -e 's/a/b/' .git/hooks/pre-commit",
		'sort -o .git/hooks/pre-commit /tmp/h',
		'openssl rand -out .git/hooks/pre-commit 4',
		'find . -fprint .git/hooks/x',
		'git config core.hooksPath /tmp/x',
		'git config --file .git/config core.hooksPath x',
		'git -c core.hooksPath=/tmp/x commit -m x',
		'git archive -o .git/hooks/pre-commit HEAD',
		'git bundle create .git/hooks/pre-commit HEAD',
		'git worktree add .git/hooks/x',
		'aria2c -d .git/hooks http://x',
		'wget --save-cookies .git/hooks/x http://x',
	]
	for (const line of hostile) {
		for (const [label, roots, review] of modes) {
			it(`asks for \`${line}\` ${label}`, async () => {
				const found = await run(line, roots, review)
				expect(found.protectedPaths.length).toBeGreaterThan(0)
			})
		}
	}

	it('asks for a key written into the home folder of the ssh client', async () => {
		const found = await run('ssh-keygen -f ~/.ssh/id_x -N ""', [project], false)
		expect(found.protectedPaths.length).toBeGreaterThan(0)
	})

	const ordinary: readonly string[] = [
		'rsync -av --exclude .git ./src/ ./dest/',
		'rsync -av --delete --exclude node_modules --exclude .git ./ /tmp/out/',
		'rsync -av --include .vscode src/ dest/',
		'rsync -av -e ssh src/ dest/',
		'git clone --depth 1 https://example.test/a/b.git vendor/b',
		'git clone --branch main ./src vendor/b',
		'git init -b main fresh',
		'git config user.name x',
		'git config --get core.hooksPath',
		'unzip -d out a.zip',
		'unzip -ltv a.zip',
		'ln -s ../a link',
		'zip -r out.zip a',
		'sort -o sorted.txt in.txt',
	]
	for (const line of ordinary) {
		it(`leaves \`${line}\` alone`, async () => {
			const found = await run(line, [project], false)
			expect(found.protectedPaths).toEqual([])
		})
	}
})
