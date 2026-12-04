import { describe, expect, it } from 'vitest'

import { SHELL_BUILTINS, isReadOnlyCommandLine } from '../readonly-commands.js'

const allowed = (line: string) => isReadOnlyCommandLine(line)

describe('lines that only read', () => {
	it.each([
		'ls',
		'ls -la src',
		'ls *.ts',
		'cat README.md',
		'cat /etc/hosts',
		'head -n 20 file.txt',
		'wc -l a b',
		'pwd',
		'whoami',
		'echo hello',
		'echo "a b" 2>&1',
		'diff a b',
		'du -sh .',
		'uniq -c',
		'jq .name package.json',
		'find . -name "*.ts" -type f',
		'cd src',
		'alias',
		'history',
		'docker ps',
		'docker images',
		'node -v',
		'python3 --version',
		'LANG=C ls',
		'NO_COLOR=1 git status',
		'cat file < /dev/null',
		'ls > /dev/null',
		'ls 2>&1',
		'git status',
		'git status --short --branch',
		'git status -sb',
		'git diff',
		'git diff --cached --stat',
		'git diff HEAD~1 -- src/a.ts',
		'git diff --name-only main...HEAD',
		'git log --oneline -n 5',
		'git log -5 --stat',
		'git log --format=%H -3',
		'git log --pretty=oneline',
		'git show HEAD',
		'git show HEAD:src/a.ts',
		'git blame -L 1,5 file',
		'git branch',
		'git branch -a',
		'git branch --list "feat/*"',
		'git branch --merged main',
		'git tag',
		'git tag -l "v1.*"',
		'git ls-files',
		'git rev-parse --show-toplevel',
		'git describe --tags',
		'git remote -v',
		'git remote show -n origin',
		'git config --get user.email',
		'git stash list',
		'git for-each-ref --sort=-committerdate refs/heads',
		'git grep -n foo',
		'git ls-remote --tags',
		'grep -rn foo src',
		'grep -r foo "$PWD/src"',
		'grep -A5 foo file',
		'rg -n --hidden foo',
		'tree -L 2',
		'file a.bin',
		'sha256sum a',
		'git status && git diff',
		'git log --oneline | head -5',
		'ls\ncat a',
		'ls src | wc -l',
		// What a scan from a workflow agent is made of: git reads piped into filters.
		'git --no-optional-locks status --short -- packages/sdk',
		"echo '{a,b}'",
	])('allows %j', (line) => {
		expect(allowed(line)).toBe(true)
	})
})

describe('lines that do not', () => {
	it.each([
		['a plain awk filter', "awk '{print $1}' f"],
		['an awk filter with a field separator', "awk -F: -v n=3 '$2 == n {print $1}' file.txt"],
		['an awk filter after a git read', "git ls-files | awk -F. '{print $NF}'"],
		['gawk filter', "gawk '{print $1}' f"],
		['mawk filter', "mawk '{print $1}' f"],
		['nawk filter', "nawk '{print $1}' f"],
		['git grep with -I', 'git grep -nI foo'],
		['git grep with -a', 'git grep -a foo'],
		['git ls-files with a format', "git ls-files --format='%(objectmode)'"],
		['git status with an ignored mode', 'git status --ignored=matching'],
		['awk that runs a command', 'awk \'BEGIN{system("id")}\''],
		['awk that writes a file', 'awk \'{print > "out"}\' file'],
		['awk that pipes to a command', 'awk \'{print | "sh"}\' file'],
		['awk that reads a command', 'awk \'BEGIN{"id" | getline x}\''],
		['awk with a program file', 'awk -f prog.awk file'],
		['awk that reads the environment', 'awk \'BEGIN{print ENVIRON["HOME"]}\''],
		['awk call glued to a number', 'awk \'BEGIN{x=1system("id")}\''],
		['awk call glued to a bare number', 'awk \'BEGIN{1system("id")}\''],
		['awk write glued to a number', 'awk \'BEGIN{x=1system("touch /tmp/x/pwned")}\''],
		['awk call glued to a hex number', 'gawk \'BEGIN{x=0x1system("id")}\''],
		['awk call glued to an exponent', 'awk \'BEGIN{x=1e1system("id")}\''],
		['awk getline glued to a number', 'awk \'BEGIN{x=1getline y < "/etc/hostname"; print y}\''],
		['awk ENVIRON glued to a number', 'awk \'BEGIN{print 1ENVIRON["HOME"]}\''],
		['awk close glued to a number', 'awk \'BEGIN{x=1close("x")}\''],
		['awk SYMTAB reaching the environment', 'awk \'BEGIN{print SYMTAB["ENVI" "RON"]["HOME"]}\''],
		['awk SYMTAB reaching process info', 'awk \'BEGIN{print SYMTAB["PROC" "INFO"]["pid"]}\''],
		['awk FUNCTAB', "awk 'BEGIN{for (k in FUNCTAB) print k}'"],
		['awk ARGV', "awk 'BEGIN{print ARGV[1]}' x"],
		['awk ARGC', "awk 'BEGIN{print ARGC}'"],
		['awk user function', "awk 'function f(x){return x} {print f($1)}'"],
		['awk call that is not on the list', "awk 'BEGIN{print strftime()}'"],
		['awk reading a tcp socket file', "awk '{print}' /inet/tcp/0/example.com/80"],
		['awk reading a device socket file', "awk 'END{print NR}' /dev/tcp/1.2.3.4/80"],
		['awk udp device file', "awk 'END{print NR}' /dev/udp/1.2.3.4/80"],
		['awk assignment operand with a substitution', "awk '{print x}' 'x=$(id)' file"],
		['awk with a program file after the program', "awk '{print $1}' f -f g"],
		['awk with a long program file option after the program', "awk '{print}' f --file g"],
		['awk socket file in capitals', "awk 'BEGIN{print 1}' /INET/tcp/0/1.2.3.4/80"],
		['awk reading the process environment', "awk '{print $1}' /proc/self/environ"],
		['cat reading the process environment', 'cat /proc/self/environ'],
		['cat reading another process environment', 'cat /proc/1/environ'],
		['a glob under proc', 'cat /proc/*/env*'],
		['a relative environ file', 'cat self/environ'],
		['the process environment by redirection', 'cat < /proc/self/environ'],
		['an unquoted brace list', 'echo {a,b}'],
		['a brace list beside a quoted word', "echo 'x'{a,b}"],
		['git ignored with an unknown mode', 'git status --ignored=evil'],
		['git with a config option', 'git -c core.pager=sh status'],
		['writes a file by redirection', 'ls > out.txt'],
		['appends', 'echo x >> out.txt'],
		['a redirection to a device other than null', 'echo x > /dev/tcp/host/80'],
		['a here-document', 'cat <<EOF\nx\nEOF'],
		['a variable', 'echo $HOME'],
		['a variable in double quotes', 'echo "$HOME"'],
		['a substitution', 'echo $(whoami)'],
		['a backtick', 'echo `whoami`'],
		['a subshell', '(ls)'],
		['a group', '{ ls; }'],
		['background', 'ls &'],
		['a glob on a command that executes or writes', 'rm *.log'],
		['a glob on find', 'find *.ts'],
		['an unlisted command', 'curl https://example.com'],
		['a shell', 'bash -c ls'],
		['a path-qualified program', '/bin/ls'],
		['a quoted program name', '"ls"'],
		['sudo', 'sudo ls'],
		['env', 'env ls'],
		['xargs', 'ls | xargs rm'],
		['a pipe into an unlisted command', 'ls | tee out'],
		['a rider after a read', 'ls; rm -rf x'],
		['a rider joined by and', 'git status && npm test'],
		['a non-allowlisted assignment', 'PATH=/tmp ls'],
		['an assignment only', 'FOO=1'],
		['an extra argument to pwd', 'pwd -P'],
		['cd with two arguments', 'cd a b'],
		['find -delete', 'find . -delete'],
		['find -exec', 'find . -exec rm {} ;'],
		['find -fprint', 'find . -fprint out'],
		['uniq with a file', 'uniq a b'],
		['jq from a file', 'jq -f prog.jq data.json'],
		['jq env', 'jq env'],
		['docker to another host', 'docker -H tcp://x ps'],
		['docker context', 'docker --context prod ps'],
		['~user', 'ls ~root'],
		['a brace list', 'ls {a,b}'],
		['a UNC path', 'cat //host/share/file'],
		['an empty line', ''],
		['an eval', 'eval ls'],
		['source', 'source ./env.sh'],
		['a function definition', 'f() { ls; }'],
		['a for loop', 'for f in a b; do cat $f; done'],
	])('refuses %s', (_why, line) => {
		expect(allowed(line)).toBe(false)
	})
})

describe('a plain timeout is the command it runs', () => {
	it.each([
		'timeout 30 rg foo src',
		'timeout 5 git status',
		'timeout 30 git diff --stat',
		'timeout 0.5s cat README.md',
		'timeout 30 ls *.ts',
		'timeout 10 grep -rn foo src',
		'timeout 30 timeout 5 ls',
		'ls | timeout 1 wc -l',
		'timeout 2 sed -n 1,5p file',
	])('allows %s', (line) => {
		expect(allowed(line)).toBe(true)
	})

	it.each([
		['no duration', 'timeout ls'],
		['nothing left to run', 'timeout 5'],
		['a short signal option', 'timeout -s TERM 5 ls'],
		['a long signal option', 'timeout --signal=KILL 5 ls'],
		['a kill-after option', 'timeout -k 1 5 ls'],
		['an unknown option', 'timeout -Z 5 ls'],
		['an option that is not the plain form', 'timeout --foreground 5 ls'],
		['a duration decided at run time', 'timeout $D 5 ls'],
		['a duration that is not a number', 'timeout soon ls'],
		['a duration with two units', 'timeout 1m30s ls'],
		['a program that writes', 'timeout 5 rm -rf x'],
		['a wrapper under it that still asks', 'timeout 5 env ls'],
		['a quoted wrapper', "'timeout' 5 ls"],
		['a nested wrapper written in quotes', "timeout 30 'timeout' 5 ls"],
		['a program written in quotes', 'timeout 5 "ls"'],
		['a program written with a path', 'timeout 5 /bin/ls'],
		['a builtin under a nested wrapper', 'timeout 30 timeout 5 cd .'],
		['a builtin behind a pipe', 'echo x | timeout 5 cd .'],
	])('refuses %s', (_why, line) => {
		expect(allowed(line)).toBe(false)
	})

	// `timeout` starts an executable, so every name the read-only lists accept
	// only because the shell answers it asks when wrapped. The table is the
	// set itself, so an entry added there without a plain form or without the
	// guard fails here rather than in a review.
	const samples: Readonly<Record<string, string>> = {
		alias: 'alias',
		cd: 'cd src',
		echo: 'echo hello',
		false: 'false',
		history: 'history',
		pwd: 'pwd',
		true: 'true',
		type: 'type ls',
	}
	const builtins = [...SHELL_BUILTINS]

	it('has a plain form for every shell builtin in the set', () => {
		expect(builtins.filter((name) => samples[name] === undefined)).toEqual([])
	})

	it.each(builtins)('reads %s on its own', (name) => {
		expect(allowed(samples[name] as string)).toBe(true)
	})

	it.each(builtins)('refuses %s behind a plain timeout', (name) => {
		expect(allowed(`timeout 5 ${samples[name] as string}`)).toBe(false)
	})
})

describe('sed is a printer and nothing else', () => {
	it.each([
		'sed -n 1,40p file.ts',
		"sed -n '1,40p' file.ts",
		"sed -n '5p;$p' file.ts",
		"sed -n '10,$p' a.txt b.txt",
		"sed -n '2~3p' file",
		"sed -n '3,+4p' file",
		"sed -En '7p' file",
		'sed -n 1,5p < file',
		"cat file | sed -n '1,20p'",
		'cd src || pwd; pwd; ls',
		'cd src && sed -n 1,9p index.ts',
	])('allows %s', (line) => {
		expect(allowed(line)).toBe(true)
	})

	it.each([
		['in-place', "sed -i 's/a/b/' f"],
		['in-place with a suffix', "sed -n -i.bak '1p' f"],
		['long in-place', "sed --in-place -n '1p' f"],
		['an expression flag', "sed -n -e '1p' f"],
		['a script file', 'sed -n -f script.sed f'],
		['a substitution', "sed 's/a/b/' f"],
		['a substitution that writes', "sed -n 's/a/b/w out.txt' f"],
		['a write command', "sed -n '1w out.txt' f"],
		['a read command', "sed -n '1r other' f"],
		['an execute command', "sed -n '1e date' f"],
		['an execute substitution', "sed 's/x/date/e' f"],
		['delete', "sed '1d' f"],
		['a regular-expression address', "sed -n '/a/p' f"],
		['a print that carries a second command', "sed -n '1p;1w out' f"],
		['a print with a command after it', "sed -n '1p w out' f"],
		['a block', "sed -n '1{p}' f"],
		['a flag after the script', 'sed -n 1p -i f'],
		['a variable in the script', 'sed -n "${N}p" f'],
		['an unquoted dollar address', 'sed -n 1,$p f'],
		['a redirection to a file', 'sed -n 1p f > out'],
		['no script', 'sed -n'],
		['the end-of-options marker', "sed -n -- '1p' f"],
		['a command substitution', 'sed -n "$(echo 1p)" f'],
	])('refuses %s', (_why, line) => {
		expect(allowed(line)).toBe(false)
	})
})

describe('git is held to its table', () => {
	it.each([
		['--output writes a file', 'git diff --output=out.patch'],
		['--output as two words', 'git log --output out'],
		['-c config injection', 'git -c core.pager=x status'],
		['-c after the subcommand', 'git status -c x=y'],
		['--exec-path', 'git --exec-path=/tmp status'],
		['--config-env', 'git --config-env=a=B status'],
		['a global option before the subcommand', 'git -C other status'],
		['fetch is absent', 'git fetch'],
		['commit', 'git commit -m x'],
		['push', 'git push'],
		['checkout', 'git checkout main'],
		['branch creation', 'git branch newbranch'],
		['branch deletion', 'git branch -D old'],
		['tag creation', 'git tag v1'],
		['tag deletion', 'git tag -d v1'],
		['remote add', 'git remote add x y'],
		['stash pop', 'git stash pop'],
		['reflog expire', 'git reflog expire --all'],
		['ls-remote of a host', 'git ls-remote https://example.com/x.git'],
		['ls-remote with a server option', 'git ls-remote -o x --tags'],
		['a signature format', 'git log --format=%GG'],
		['a named format read from config', 'git log --pretty=myformat'],
		['an unknown flag', 'git diff --textconv-everything'],
		['a value that is a flag', 'git log --author --stat'],
		['a missing value', 'git log --author'],
		['a value of the wrong kind', 'git log -n many'],
		['a switch given a value', 'git diff --stat=10'],
		['a variable argument', 'git diff $BRANCH'],
		['git next to cd', 'cd sub && git status'],
		['gh next to cd', 'cd sub && gh pr status'],
		['config set', 'git config user.name x'],
		['config --get with a write flag', 'git config --get --add a b'],
	])('refuses: %s', (_why, line) => {
		expect(allowed(line)).toBe(false)
	})

	it('reads the flags the table vets, including numbers and valued switches', () => {
		expect(allowed('git log --max-count=3 --author=me --since=2.weeks')).toBe(true)
		expect(allowed('git diff -U3')).toBe(false)
		expect(allowed('git diff --word-diff-regex=. --abbrev=8')).toBe(true)
	})
})

describe('the line is read as the shell reads it', () => {
	it('allows an operator inside quotes', () => {
		expect(allowed('echo "a && b; c | d"')).toBe(true)
		expect(allowed("grep -n 'foo(bar)' file")).toBe(true)
	})

	it('allows a single-quoted dollar', () => {
		expect(allowed("echo '$HOME'")).toBe(true)
	})

	it('refuses a line too long to analyse', () => {
		expect(allowed(`echo ${'a'.repeat(21_000)}`)).toBe(false)
	})

	it('refuses the cmd dialect', () => {
		expect(isReadOnlyCommandLine('dir', 'cmd')).toBe(false)
	})
})

describe('the working-directory variable names the start directory', () => {
	it('allows a path that starts with it', () => {
		expect(allowed('grep -r foo "$PWD/src"')).toBe(true)
	})

	it.each([
		['grep -r foo "$PWD/src"', 'grep -r foo /the/start/dir/src'],
		['grep -rn foo $PWD/src', 'grep -rn foo /the/start/dir/src'],
		['cat ${PWD}/README.md', 'cat /the/start/dir/README.md'],
		['ls "$PWD"', 'ls /the/start/dir'],
		['git diff -- "$PWD/src/a.ts"', 'git diff -- /the/start/dir/src/a.ts'],
		['find "$PWD" -name "*.ts"', 'find /the/start/dir -name "*.ts"'],
		['echo "built in $PWD" 2>&1', 'echo "built in /the/start/dir" 2>&1'],
	])('%s is decided like %s', (variable, spelled) => {
		expect(allowed(variable)).toBe(allowed(spelled))
		expect(allowed(variable)).toBe(true)
	})

	it.each([
		['another variable beside it', 'cat $PWDfoo'],
		['a braced variable of another name', 'cat ${PWDfoo}/x'],
		['a default value', 'cat "${PWD:-.}/x"'],
		['a command substitution after it', 'cat "$PWD/$(id)"'],
		['a write through it', 'ls > "$PWD/out"'],
		['git beside a cd into it', 'cd "$PWD" && git status'],
		['the variable as the program', '"$PWD/x"'],
		['a cd before it, which moves what the variable names', 'cd sub && cat "$PWD/x"'],
		['a rider after it', 'cat "$PWD/x"; rm -rf y'],
		['an assignment of it', 'PWD=/etc cat "$PWD/x"'],
		['an assignment before it', 'PWD=/etc; cat "$PWD/x"'],
		['an export of it', 'export PWD=/etc && cat "$PWD/x"'],
		['a quoted export of it', 'export "PWD=/etc" && cat "$PWD/x"'],
		['a read into it', 'read PWD; cat "$PWD/x"'],
		['a loop over it', 'for PWD in /etc; do cat $PWD/hosts; done'],
		['a declaration of it', 'declare PWD=/etc; cat "$PWD/x"'],
		['an eval before it', 'eval "PWD=/etc"; cat "$PWD/x"'],
		['a source before it', 'source ./env.sh; cat "$PWD/x"'],
		['a printf into it', 'printf -v PWD /etc; cat "$PWD/x"'],
		['a function around it', 'f() { PWD=/etc; }; f; cat "$PWD/x"'],
		['a pushd before it', 'pushd /etc && cat "$PWD/x"'],
		['a popd before it', 'popd && cat "$PWD/x"'],
		['a cd before it', 'cd /etc; cat "$PWD/x"'],
	])('refuses %s', (_why, line) => {
		expect(allowed(line)).toBe(false)
	})

	it('takes a single-quoted one as the text it is', () => {
		expect(allowed("echo '$PWD'")).toBe(allowed("echo '/the/start/dir'"))
	})
})

describe('repository configuration that runs a program', () => {
	// `core.fsmonitor`, `diff.external`, `diff.<driver>.textconv` and
	// `filter.<name>.clean` in a repository's own `.git/config` make these
	// accepted lines run that program. The recogniser reads the line, not the
	// repository, so the trusted-project gate is the only defence; these tests
	// pin that the global option adds no exposure beyond the plain form.
	it.each([
		'git status -s',
		'git diff',
		'git diff --cached',
		'git ls-files',
		'git grep hi',
		'git blame f',
		'git log -p',
		'git show HEAD',
	])('treats %s and its --no-optional-locks form alike', (line) => {
		const plain = allowed(line)
		expect(allowed(line.replace('git ', 'git --no-optional-locks '))).toBe(plain)
	})

	it.each([
		'git -c core.fsmonitor=/tmp/x status',
		'git --no-optional-locks -c core.fsmonitor=/tmp/x status',
		'git --no-optional-locks --config-env=core.fsmonitor=X status',
		'git --no-optional-locks diff --ext-diff',
		'git --no-optional-locks diff --output=out',
		'git --no-optional-locks --exec-path=/tmp/x status',
		'git --no-optional-locks --git-dir=/tmp/x status',
	])('refuses %s', (line) => {
		expect(allowed(line)).toBe(false)
	})
})

describe('gh is held to its table', () => {
	it.each([
		'gh pr view',
		'gh pr view 12',
		'gh pr view 12 --json title,state',
		'gh pr view 12 --comments',
		'gh pr view --repo owner/name 12',
		'gh pr view -R owner/name --json number',
		'gh pr view 12 --repo=owner/name',
		'gh pr list',
		'gh pr list --state open --limit 50',
		'gh pr list -s merged -L 5 --author octocat --label bug',
		'gh pr list --search "is:open draft:false"',
		'gh pr diff 12 --name-only',
		'gh pr diff 12 --patch --color never',
		'gh pr checks 12',
		'gh pr checks 12 --watch --interval 10',
		'gh pr checks --required --json name,state',
		'gh pr status',
		'gh issue view 7 --comments',
		'gh issue list --state all --label bug --limit 20',
		'gh issue status',
		'gh repo view',
		'gh repo view owner/name --json name,description',
		'gh run list --branch main --limit 5',
		'gh run view 123456 --log-failed',
		'gh run view 123456 --job 99 --attempt 2',
		'gh release list --limit 3',
		'gh release view v1.2.3 --json tagName',
		'gh workflow list --all',
		'gh workflow view ci.yml --yaml --ref main',
		'gh label list --sort name',
		'gh auth status',
		'gh auth status --active',
		'gh search repos agent kernel --language typescript --limit 5',
		'gh search issues crash --repo owner/name --state open',
		'gh search prs fix --author octocat --merged',
		'gh search commits typo --repo owner/name',
		'gh search code "readonly" --repo owner/name --extension ts',
		'gh pr list > /dev/null',
		'LANG=C gh pr list',
		'gh pr list 2>&1',
		'gh pr list | head -5',
	])('%s runs without asking', (line) => {
		expect(allowed(line)).toBe(true)
	})

	it.each([
		// not a listed form
		'gh',
		'gh pr',
		'gh api repos/o/r/pulls',
		'gh api -X DELETE repos/o/r',
		'gh api repos/o/r -f title=x',
		'gh api graphql --input q.json',
		'gh pr checkout 12',
		'gh pr create',
		'gh pr merge 12',
		'gh pr comment 12 -b x',
		'gh pr close 12',
		'gh pr review 12 -a',
		'gh issue create',
		'gh issue comment 1 -b x',
		'gh repo clone owner/name',
		'gh repo create x',
		'gh repo view --web',
		'gh auth login',
		'gh auth token',
		'gh auth status --show-token',
		'gh auth status --hostname attacker.example',
		'gh config set pager evil',
		'gh config get pager',
		'gh alias set co "pr checkout"',
		'gh alias list',
		'gh extension install owner/gh-x',
		'gh extension exec x',
		'gh codespace ssh',
		'gh secret list',
		'gh gist view 1',
		'gh run rerun 1',
		'gh run download 1',
		'gh workflow run ci.yml',
		'gh release download v1',
		'gh browse',
		'gh status',
		'gh some-extension',
		'gh co 12',
		// forms that open a browser or an editor, write a file, or evaluate
		'gh pr view 12 --web',
		'gh pr view 12 -w',
		'gh pr list --web',
		'gh issue view 7 --web',
		'gh run view 1 --web',
		'gh pr view 12 --jq .title',
		'gh pr view 12 -q .title',
		'gh pr view 12 --json title --jq .title',
		'gh pr view 12 --json title --template "{{.title}}"',
		'gh pr view 12 -t "{{.title}}"',
		'gh run view 1 --log --output out.txt',
		'gh workflow view ci.yml --output x',
		'gh pr diff 12 --output x',
		'gh release view v1 --json tagName -q .tagName',
		// a leading global flag, abbreviations, clusters, bad values
		'gh --repo owner/name pr view 1',
		'gh -R owner/name pr list',
		'gh pr view 12 --js title',
		'gh pr view 12 --comm',
		'gh pr list -sopen',
		'gh pr list -L',
		'gh pr list --limit ten',
		'gh pr list --draft=false',
		'gh pr list --state -x',
		'gh pr list --hostname example.net',
		// the stored token goes to whatever host a value names
		'gh pr view 12 --repo github.example.net/owner/name',
		'gh pr view 12 -R github.example.net/owner/name',
		'gh pr view 12 --repo=github.example.net/owner/name',
		'gh pr view https://github.com/owner/name/pull/12',
		'gh pr view 12 --repo user@host:owner/name',
		'gh repo view git@github.com:owner/name',
		'gh pr view ~/x',
		'gh pr view ~root',
		'gh pr view //host/share',
		'gh pr view 12 --repo "\\\\host\\share"',
		// the environment that retargets gh
		'GH_HOST=github.example.net gh pr list',
		'GH_REPO=owner/name gh pr list',
		'GH_PAGER=less gh pr list',
		'GH_TOKEN=x gh pr list',
		'PAGER="sh -c id" gh pr list',
		'GH_CONFIG_DIR=/tmp/x gh pr list',
		// the shell still decides
		'gh pr view $(id)',
		'gh pr view "$N"',
		'gh pr view $N',
		'gh pr view `id`',
		'gh pr list --repo {a,b}/x',
		'gh pr list --search "$(id)"',
		'gh pr list > out.txt',
		'gh pr list >> out.txt',
		'gh pr list | sh',
		'gh pr list && gh pr merge 1',
		'gh pr list; gh api -X POST repos/o/r/issues',
		'gh pr list &',
		"'gh' pr list; gh 'api' x",
		'/usr/bin/gh pr list',
		'env gh pr list',
		'command gh pr list',
		'sudo gh pr list',
	])('%s is asked about', (line) => {
		expect(allowed(line)).toBe(false)
	})
})
