import { Command } from 'commander'
import stringWidth from 'string-width'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runCli } from './cli.js'
import { ONE_COLUMN_RANGES, displayWidth } from './display-width.js'

const SAMPLES: Record<string, string> = {
	empty: '',
	ascii: 'Run namzu --help to see what is available.',
	'ascii with tab': 'a\tb',
	'coloured ascii': '\u001b[31mred\u001b[39m and \u001b[1;4mbold\u001b[0m',
	'link escape': '\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007',
	turkish: 'İstanbul Şişli ığüöç ĞÜŞİÖÇ',
	'turkish dotted i': 'i̇',
	'curly quote and ellipsis': 'Replace Namzu’s own prompt, models[,…]',
	accents: 'café déjà vu naïve',
	'emoji rgi': 'ready ✅ done 🚀 go',
	'emoji zwj family': '👨‍👩‍👧‍👦 together',
	'emoji flag': '🇹🇷 Türkiye',
	'emoji keycap': '1️⃣ one',
	cjk: '日本語のテキスト 한국어 中文',
	fullwidth: 'ＡＢＣ１２３',
	'halfwidth kana': 'ﾊﾞｲﾄ',
	combining: 'é ä',
	'zero width': 'a​b‍c',
	box: '┌──┐ │ok│ └──┘ █▓▒░ ▶ ◀',
	arrows: 'a → b ← c ↔ d',
	mixed: '\u001b[32m✔\u001b[39m Şişli 日本 🚀 ok’s',
	'soft hyphen': 'co­operate',
	nbsp: 'a b',
}

describe('displayWidth', () => {
	for (const [name, text] of Object.entries(SAMPLES)) {
		it(`matches string-width for ${name}`, () => {
			expect(displayWidth(text)).toBe(stringWidth(text))
		})
	}

	it('keeps every code point of the fast set at one column that never joins its neighbour', () => {
		const clusters = new Intl.Segmenter()
		const count = (text: string) => [...clusters.segment(text)].length
		for (const [from, to] of ONE_COLUMN_RANGES) {
			for (let point = from; point <= to; point++) {
				const char = String.fromCodePoint(point)
				expect(stringWidth(char), `U+${point.toString(16)} width`).toBe(1)
				expect(count(`a${char}a`), `U+${point.toString(16)} joins`).toBe(3)
				expect(count(`${char}${char}`), `U+${point.toString(16)} joins itself`).toBe(2)
			}
		}
	})

	it('measures every character just outside the fast set the way string-width does', () => {
		for (const [from, to] of ONE_COLUMN_RANGES) {
			for (const point of [from - 1, to + 1]) {
				const char = `x${String.fromCodePoint(point)}y`
				expect(displayWidth(char), `U+${point.toString(16)}`).toBe(stringWidth(char))
			}
		}
	})

	it('lays a command help out exactly as string-width does', () => {
		const build = (width: (text: string) => number): string => {
			const program = new Command('tool').configureHelp({ displayWidth: width })
			program.description('Ölçüm aracı ✅')
			program.option('-ş, --şişli <ad>', 'İstanbul’daki şube adı 🚀')
			program.option('--wide-flag', '日本語の説明 with a plain tail')
			program.command('açıklama').description('Türkçe açıklama … tamam')
			program.command('plain').description('A plain description')
			program.command('emoji-row').description('Rocket 🚀 and check ✅ in one row')
			return program.helpInformation({ error: false })
		}
		expect(build(displayWidth)).toBe(build(stringWidth))
	})
})

describe('the real command help', () => {
	let out: string
	let original: typeof process.stdout.write

	beforeEach(() => {
		out = ''
		original = process.stdout.write.bind(process.stdout)
		process.stdout.write = ((chunk: string | Uint8Array): boolean => {
			out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
			return true
		}) as typeof process.stdout.write
	})

	afterEach(() => {
		process.stdout.write = original
	})

	it('measures every line of --help the way string-width does, and still has non-ASCII text', async () => {
		expect(await runCli({ argv: ['node', 'namzu', '--help'] })).toBe(0)
		const lines = out.split('\n')
		expect(lines.some((line) => /[^ -~]/.test(line))).toBe(true)
		for (const line of lines) expect(displayWidth(line)).toBe(stringWidth(line))
	})
})
