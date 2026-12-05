import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The renderer is bundled by vite; only src/main and src/shared are emitted for the main process.
// A main-process module that imports src/renderer builds and typechecks but cannot start when
// packed ("relative file not found: dist/renderer/..."). Shared code is imported by both sides, so
// it must not reach into the renderer either.
const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '..')

const sources = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name)
		if (entry.isDirectory()) return sources(path)
		return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : []
	})

const importsRenderer = (file: string): string[] =>
	[
		...readFileSync(file, 'utf8').matchAll(
			/(?:from|import)\s*\(?\s*['"]((?:\.\.?\/)+(?:\.\.\/)*renderer\/[^'"]*)['"]/g,
		),
	].map((m) => m[1] as string)

describe('main-process import boundary', () => {
	for (const area of ['main', 'shared']) {
		it(`no src/${area} source imports src/renderer`, () => {
			const offenders = sources(join(src, area)).flatMap((file) =>
				importsRenderer(file).map((spec) => `${relative(src, file)} -> ${spec}`),
			)
			expect(offenders).toEqual([])
		})
	}

	it('src/shared never touches the DOM or window', () => {
		const offenders = sources(join(src, 'shared')).filter((file) =>
			/\bdocument\.|\bwindow\.(?:addEventListener|removeEventListener|dispatchEvent|location|navigator|localStorage|matchMedia|open)\b/.test(
				readFileSync(file, 'utf8')
					.replace(/\/\*[\s\S]*?\*\//g, '')
					.replace(/^\s*\/\/.*$/gm, ''),
			),
		)
		expect(offenders.map((f) => relative(src, f))).toEqual([])
	})
})
