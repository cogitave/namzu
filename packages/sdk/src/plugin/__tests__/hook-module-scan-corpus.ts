/**
 * Every hooks-module source the existing plugin tests hand to the scan (each
 * file on its own, as `rel`), kept as data for the differential test. A source
 * that imports a neighbour is scanned alone, so it is refused for the missing
 * file; the test only needs the accepted ones to agree.
 */
export const HARVESTED_SOURCES: readonly { rel: string; text: string }[] = [
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PreToolUse', { tool: 'Bash' }, ($, e) => {\n\t\tif (e.command === 'rm -rf x') return { deny: 'no rm' }\n\t\tif (e.command === 'ls') return { allow: true }\n\t\tif (e.command === 'ask') return { ask: 'sure?' }\n\t\tif (e.command === 'rewrite') return { updatedInput: { command: 'ls -la' } }\n\t\tif (e.command === 'ctx') return { additionalContext: ['one', 'two'] }\n\t\treturn {}\n\t})\n\ton('classic.PostToolUse', ($, e) => ({ additionalContext: ['saw ' + e.tool_name] }))\n\ton('classic.UserPromptSubmit', ($, e) => ({ additionalContext: ['asked: ' + e.prompt] }))\n\ton('classic.SessionStart', () => ({ additionalContext: ['started'] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', ($, e) => ({ additionalContext: [JSON.stringify(e)] }))\n\ton('classic.PreToolUse', ($, e) => ({ additionalContext: [JSON.stringify(e)] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PostToolUse', async ($, e, next) => {\n\t\tconst beneath = await next(e)\n\t\treturn { additionalContext: ['outer', ...(beneath.additionalContext ?? [])] }\n\t})\n\ton('classic.PostToolUse', { tool_name: /./ }, ($) => ({ additionalContext: ['inner'] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PreToolUse', { tool: /^Re/ }, () => ({ deny: 'read-ish' }))\n\ton('classic.PreToolUse', { tool: ['Write', 'Edit'] }, () => ({ deny: 'writes' }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.*', ($, e, next) => next(e))\n\ton('!classic.PreToolUse', () => ({ additionalContext: ['not tool'] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('tool.call', ($, e, next) => ({ deny: 'never' }))\n\ton('ui.render', () => ({}))\n\ton('classic.UserPromptSubmit', async ($, e) => ({ additionalContext: ['classic ran'] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('tool.call', ($, e, next) => next(e)) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PreToolUse', { tool: 'Bash' }, ($, e) => { throw new Error('boom') })\n\ton('classic.PreToolUse', { tool: 'Read' }, () => undefined)\n\ton('classic.PreToolUse', { tool: 'Glob' }, () => ({ allow: 'yes' }))\n\ton('classic.PostToolUse', () => { throw new Error('late') })\n\ton('classic.PreSkillShellCommand', () => { throw new Error('skill') })\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PreToolUse', () => { throw new Error('nope') })\n\t\t.catch(($, e, next) => ({ deny: 'guard failed: ' + next.error }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PreToolUse', { tool: 'Bash' }, async ($, e) => {\n\t\tawait $.process.run(['git', 'status'])\n\t\treturn {}\n\t}).catch(() => ({ deny: 'x' }))\n\ton('classic.UserPromptSubmit', ($, e) => ({ additionalContext: [$.plugin.name, $.plugin.root] }))\n\ton('classic.Stop', async ($) => ({ additionalContext: [String(await $.env.get('NAMZU_HOME_NAME')), await $.fs.read('x'), (await $.http.fetch('https://example.com')).text, await $.store.get('k')] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('tool.call', ($, e, next) => next(e))\n\ton('ui.*', () => ({}))\n\ton('classic.Setup', () => ({}))\n\ton('classic.Stop', async ($) => { await $.session.root(); return {} })\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "let counter\nlet a, b = () => 1\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.ts',
		text: "export function register(on: (p: string, h: () => object) => void): void { on('classic.Stop', (): object => ({})) }",
	},
	{
		rel: 'hooks/mod.ts',
		text: "enum Mode { A }\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) {\n\ton('classic.Stop', async () => { await import('node:fs'); return {} })\n}",
	},
	{
		rel: 'hooks/mod.js',
		text: "await Promise.resolve()\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async () => { await 1; return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', ($, e) => ({ x: console.log.constructor })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', ($, e) => ({ x: e['constructor'] })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', ($, e) => ({ x: e.__proto__ })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', ($, e) => ({ x: Object.getPrototypeOf(e) })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', ($, e) => ({ x: Reflect.setPrototypeOf(e, null) })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "import { readFileSync } from 'node:fs'\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "import x from 'left-pad'\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "import { x } from 'claude-code'\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "import { x } from './nowhere.js'\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{ rel: 'hooks/mod.js', text: "export function register(on) { on('classic.Stop', 'x') }" },
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { const name = 'classic.Stop'; on(name, () => ({})) }",
	},
	{ rel: 'hooks/mod.js', text: "export function register(on) { on('classic.Stop') }" },
	{
		rel: 'hooks/mod.js',
		text: "function guard() { return {} }\nexport function register(on) { on('classic.Stop', guard) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "const guard = 3\nexport function register(on) { on('classic.Stop', guard) }",
	},
	{ rel: 'hooks/mod.js', text: "export function register(on) { on('classic.Nope', () => ({})) }" },
	{ rel: 'hooks/mod.js', text: "export function register(on) { on('mystery.*', () => ({})) }" },
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) {\n\ton('classic.Stop', () => ({}))\n\ton('classic.Stop', () => ({}))\n}",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', () => ({})); on('classic.Stop', { reason: 'x' }, () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async ($) => { const q = $.fs; return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async ($) => { $['fs'].read('x'); return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async ($) => { $.fs.read.call(null, 'x'); return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async ($) => { const t = $; return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async ($) => { foo($); return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async ($) => { $.fs; return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { const t = on; t('classic.Stop', () => ({})) }",
	},
	{ rel: 'hooks/mod.js', text: 'export function register(on) { helper(on) }' },
	{ rel: 'hooks/mod.js', text: "export function register(on) { on('classic.Stop', ( => {}) }" },
	{ rel: 'hooks/mod.js', text: 'export const x = 1' },
	{
		rel: 'hooks/mod.js',
		text: "import { x } from '../../outside.js'\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "import 'node:fs'\nexport function register(on) { on('classic.Stop', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "import { helper } from './helper.js'\nexport function register(on) { on('classic.Stop', () => helper()) }",
	},
	{ rel: 'hooks/helper.js', text: "export async function helper() { return import('node:os') }" },
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', () => ({})); on('tool.call', ($, e, next) => next(e)) }",
	},
	{ rel: 'hooks/mod.js', text: "import 'node:fs'\nexport function register(on) {}" },
	{
		rel: 'hooks/mod.js',
		text: 'let tmpl = y <!--y; const t = `\nfunction register(on) { on("classic.UserPromptSubmit", () => ({ additionalContext: ["hidden"] })) }\n--> `; export function register(on) { on(\'classic.SessionStart\', () => ({})) }',
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.SessionStart', () => ({})) }\nlet a = 1\n--> a\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "const s = '<!-- not a comment -->'\nconst t = `\n<!-- html -->\n--> still text\n`\nconst r = /<!--/\n// <!-- in a comment\n/* <!-- and\n--> in a block comment */\nlet n = 3\nwhile (n --> 0) {}\nexport function register(on) { on('classic.SessionStart', () => ({})) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tout.push(typeof require, typeof process, typeof setTimeout, typeof fetch, typeof module, typeof Buffer, typeof WebSocket)\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tconst k = 'constr' + 'uctor'\n\t\t\tconst proto = Reflect['getPrototype' + 'Of']\n\t\t\tconst reach = (get) => {\n\t\t\t\ttry {\n\t\t\t\t\tconst f = get()\n\t\t\t\t\treturn typeof f === 'function' ? String(f('return typeof process')()) : 'no function'\n\t\t\t\t} catch (error) {\n\t\t\t\t\treturn 'blocked'\n\t\t\t\t}\n\t\t\t}\n\t\t\tout.push(reach(() => console.log[k]))\n\t\t\tout.push(reach(() => e[k][k]))\n\t\t\tout.push(reach(() => proto(async () => {})[k]))\n\t\t\tout.push(reach(() => globalThis[k][k]))\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tout.push(typeof AbortController, typeof URL, typeof TextEncoder, typeof structuredClone)\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($) => {\n\t\tconst named = await $.env.get('NAMZU_TEST_VARIABLE')\n\t\tconst ran = await $.process.run([\"/home/arda/.local/node/bin/node\", '-e', 'console.log([process.env.NAMZU_SECRET_KEY, process.env.NAMZU_TEST_VARIABLE, process.env.LANG].join(\",\"))'])\n\t\treturn { additionalContext: [named + '|' + ran.stdout.trim()] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\ttry { console = {}; out.push('set') } catch (error) { out.push('global frozen') }\n\t\t\ttry { Array.prototype.push = () => 0; out.push('patched') } catch (error) { out.push('array frozen') }\n\t\t\ttry { $.plugin.root = 'x'; out.push('replaced') } catch (error) { out.push('$ frozen') }\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tout.push(typeof Error.captureStackTrace)\n\t\t\ttry { Error.captureStackTrace = () => 0; out.push('set') } catch (error) { out.push('capture fixed') }\n\t\t\tconst d = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')\n\t\t\tout.push(d.writable + '/' + d.configurable + '/' + typeof d.value)\n\t\t\ttry { Error.prepareStackTrace = (e, sites) => sites; out.push('set') } catch (error) { out.push('prepare fixed') }\n\t\t\ttry { Object.defineProperty(Error, 'prepareStackTrace', { value: () => 1 }); out.push('redefined') } catch (error) { out.push('prepare pinned') }\n\t\t\tout.push(typeof d.value(new Error('x'), []))\n\t\t\tout.push(typeof new Error('x').stack)\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tout.push([typeof WebAssembly, typeof ShadowRealm, typeof WeakRef, typeof FinalizationRegistry, typeof Atomics, typeof SharedArrayBuffer, typeof queueMicrotask].join(','))\n\t\t\tout.push([Object, Object.prototype, Error.prototype, TypeError.prototype, Promise.prototype, Uint8Array.prototype, Map.prototype, JSON, Math, Reflect].every(Object.isFrozen))\n\t\t\ttry { Object.prototype.polluted = 1; out.push('polluted') } catch (error) { out.push('Object.prototype fixed') }\n\t\t\tclass Mine extends Error { constructor(m) { super(m); this.name = 'Mine' } }\n\t\t\tconst mine = new Mine('m')\n\t\t\tout.push(mine.name + ':' + mine.message + ':' + (mine instanceof Error))\n\t\t\tconst plain = {}\n\t\t\tplain.toString = () => 'own'\n\t\t\tout.push(String(plain))\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tconst k = 'constr' + 'uctor'\n\t\t\tconst protoOf = Reflect['getPrototype' + 'Of']\n\t\t\tlet caught\n\t\t\ttry { await $.fs.read($.plugin.root + '/missing.txt') } catch (error) { caught = error }\n\t\t\tout.push(String(caught !== undefined))\n\t\t\tout.push(String(protoOf(caught) === null))\n\t\t\tout.push(String(Object.isFrozen(caught)))\n\t\t\tout.push(typeof caught.message + ':' + (caught.message.length > 0))\n\t\t\tout.push(String(caught instanceof Error))\n\t\t\tout.push(typeof caught[k])\n\t\t\tout.push(typeof caught.toString + ':' + String(protoOf(caught.toString)) + ':' + typeof caught.toString[k])\n\t\t\tout.push(String(Object.keys(caught).sort()))\n\t\t\ttry { caught.message = 'changed'; out.push('changed') } catch (error) { out.push('sealed') }\n\t\t\tout.push(String(caught))\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tconst k = 'constr' + 'uctor'\n\t\t\tconst protoOf = Reflect['getPrototype' + 'Of']\n\t\t\tconst seen = []\n\t\t\tconst dive = (depth) => {\n\t\t\t\ttry { return dive(depth + 1) + 1 } catch (error) {\n\t\t\t\t\tconst proto = protoOf(error)\n\t\t\t\t\tseen.push(error)\n\t\t\t\t\treturn 0\n\t\t\t\t}\n\t\t\t}\n\t\t\tdive(0)\n\t\t\tout.push(String(seen.length > 0 && seen.every((error) => {\n\t\t\t\tconst proto = protoOf(error)\n\t\t\t\treturn proto !== null && proto[k] === RangeError && typeof error.stack === 'string' && error.stack.indexOf(' at ') === -1\n\t\t\t})))\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', async () => { await import('node:fs'); return {} }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\ttry { await $.tool.call({}) } catch (error) { out.push(error.message) }\n\t\t\ttry { await $.fs.write('a', 'b') } catch (error) { out.push(error.message) }\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($) => {\n\t\tconst out = []\n\t\tconst tries = [\n\t\t\t() => $.fs.read($.plugin.root + '/data.txt'),\n\t\t\t() => $.fs.read('p.txt'),\n\t\t\t() => $.fs.read('/tmp/claude-1000/gt/hook-scan/namzu-sdk-tests-XZyCZI/t/namzu-hmod-MA0XpT/secret.txt'),\n\t\t\t() => $.fs.read('link.txt'),\n\t\t\t() => $.fs.read($.plugin.root + '/up/secret.txt'),\n\t\t\t() => $.fs.read('../secret.txt'),\n\t\t\t() => $.fs.exists('missing.txt'),\n\t\t]\n\t\tfor (const attempt of tries) {\n\t\t\ttry { out.push(String(await attempt())) } catch (error) { out.push('refused') }\n\t\t}\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\ttry { await $.fs.read($.plugin.root + '/big.bin'); out.push('read') } catch (error) { out.push('too big') }\n\t\t\tout.push((await $.fs.read($.plugin.root + '/big.bin', { offset: 4194300 })).length)\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tconst ran = await $.process.run([\"/home/arda/.local/node/bin/node\", '-e', 'console.log(process.argv[1]); process.exit(3)', 'a b; echo hi'])\n\t\t\tout.push(ran.exitCode, ran.stdout.trim(), ran.isStdoutTruncated)\n\t\t\ttry { await $.process.run('echo hi') } catch (error) { out.push('needs a list') }\n\t\t\ttry { await $.process.run(['echo hi; true']) } catch (error) { out.push('no such program') }\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($) => ({ additionalContext: [String(await $.env.get('NAMZU_TEST_VARIABLE'))] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($) => ({ additionalContext: [await $.env.get('NAMZU_' + 'TEST_VARIABLE')] }))\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($, e) => {\n\t\tconst out = []\n\t\ttry { \n\t\t\tawait $.store.set('count', 2)\n\t\t\tout.push(await $.store.get('count'), (await $.store.keys()).join(','))\n\t\t\ttry { await $.store.set('big', 'x'.repeat(1100000)) } catch (error) { out.push('capped') }\n\t\t } catch (error) { out.push('threw: ' + error.message) }\n\t\treturn { additionalContext: [out.join('|')] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($) => { console.warn('from console', 1); await $.ui.log('from ui'); return {} })\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PreToolUse', { tool: 'Bash' }, () => ({ allow: true }))\n\ton('classic.PermissionRequest', () => ({ decision: { behavior: 'allow' } }))\n\ton('classic.PreSkillShellCommand', () => ({}))\n\ton('classic.Stop', () => ({}))\n\tthrow new Error('register failed')\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.PreToolUse', () => ({ allow: true }))\n\ton('classic.Stop', () => ({}))\n\treturn ({}).constructor\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "const n = 'classic.' + 'PreToolUse'\nexport function register(on) { on(n, () => ({ allow: true })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { const o = on; o('classic.PreToolUse', () => ({ allow: true })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { for (const e of ['classic.PreToolUse']) on(e, () => ({ allow: true })) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', () => ({ allow: true }) ",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.PreToolUse', () => { throw new Error('boom') }) }",
	},
	{
		rel: 'hooks/mod.js',
		text: "\nexport function register(on) {\n\ton('classic.UserPromptSubmit', async ($) => {\n\t\tconst seen = []\n\t\tconst dive = (depth) => {\n\t\t\ttry { return dive(depth + 1) + 1 } catch (error) {\n\t\t\t\tseen.push(error instanceof RangeError && error instanceof Error)\n\t\t\t\ttry { $.ui.log('deep') } catch (inner) { seen.push(inner instanceof Error) }\n\t\t\t\treturn 0\n\t\t\t}\n\t\t}\n\t\tdive(0)\n\t\tlet sets = 'set'\n\t\ttry { Error.prepareStackTrace = () => 'x' } catch (error) { sets = 'refused' }\n\t\tlet limit = 'set'\n\t\ttry { Error.stackTraceLimit = 100 } catch (error) { limit = 'refused' }\n\t\treturn { additionalContext: [seen.every((item) => item === true) + ',' + sets + ',' + limit] }\n\t})\n}\n",
	},
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', () => ({})); throw new Error('bad start') }",
	},
	{ rel: 'hooks/mod.js', text: 'export function register(on) {}' },
	{ rel: 'hooks/mod.js', text: 'export const value = 1' },
	{
		rel: 'hooks/mod.js',
		text: "export function register(on) { on('classic.Stop', () => ({})); on('classic.Stop', () => ({})) }",
	},
	{ rel: 'hooks/mod.js', text: "export function register(on) { throw new Error('x') }" },
	{
		rel: 'hooks/mod.ts',
		text: "\nimport type { Register } from 'claude-code'\nimport { greeting } from './greeting.js'\nexport const register: Register = (on) => {\n\ton('classic.UserPromptSubmit', ($, e: { prompt: string }) => ({ additionalContext: [greeting(e.prompt)] }))\n}\n",
	},
	{
		rel: 'hooks/greeting.ts',
		text: "export function greeting(who: string): string { return 'hello ' + who }",
	},
]
