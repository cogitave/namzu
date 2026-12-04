import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WslcReadiness, WslcSetupConsent, WslcSetupProgress } from '../contract.js'
import { PAL_IMAGE_RELEASE_URL, downloadPalImage, palImageUrl } from '../image-download.js'
import { planWslcSetup } from '../plan.js'
import { inspectWslcReadiness } from '../readiness.js'
import { runWslcSetup } from '../run.js'
import { readManifest } from '../wslc-shared.js'
import {
	IMAGE_ID,
	IMAGE_REF,
	MANIFEST,
	failure,
	fakeHost,
	inspectJson,
	tempDirectory,
	windowsRunner,
} from './fakes.js'

const payload = randomBytes(900_000)
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const FILE = MANIFEST.file

let directory: string
let server: Server | undefined

beforeEach(async () => {
	directory = await tempDirectory()
})

afterEach(async () => {
	if (server) await new Promise<void>((resolve) => server?.close(() => resolve()))
	server = undefined
	await rm(directory, { recursive: true, force: true })
})

/** A manifest as the installer carries it: no archive beside it. */
async function manifestOnly(bytes: Uint8Array = payload) {
	const folder = join(directory, 'resources')
	await mkdir(folder, { recursive: true })
	const manifest = { ...MANIFEST, sha256: sha(bytes), compressedBytes: bytes.length }
	const manifestPath = join(folder, 'manifest.json')
	await writeFile(manifestPath, JSON.stringify(manifest))
	return { manifest, manifestPath, folder }
}

async function serve(
	handler: (request: IncomingMessage, response: ServerResponse, count: number) => void,
): Promise<{ base: string; requests: IncomingMessage[] }> {
	const requests: IncomingMessage[] = []
	server = createServer((request, response) => {
		requests.push(request)
		handler(request, response, requests.length)
	})
	await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	return { base: `http://127.0.0.1:${port}/releases/`, requests }
}

/** Honours `Range: bytes=N-` for `bytes`. */
function rangeHandler(bytes: Uint8Array) {
	return (request: IncomingMessage, response: ServerResponse) => {
		const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? '')
		if (range?.[1] !== undefined) {
			const start = Number(range[1])
			response.writeHead(206, {
				'content-length': bytes.length - start,
				'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}`,
			})
			response.end(bytes.subarray(start))
			return
		}
		response.writeHead(200, { 'content-length': bytes.length })
		response.end(bytes)
	}
}

describe('palImageUrl', () => {
	it('puts the archive the manifest names under the Desktop release', () => {
		expect(palImageUrl(MANIFEST)).toBe(`${PAL_IMAGE_RELEASE_URL}${FILE}`)
		expect(PAL_IMAGE_RELEASE_URL).toBe(
			'https://github.com/bahadirarda/namzu/releases/download/desktop-latest/',
		)
		expect(palImageUrl(MANIFEST, 'http://x.test/a')).toBe(`http://x.test/a/${FILE}`)
	})
})

describe('downloadPalImage', () => {
	it('downloads the archive, checks size and digest against the manifest, and reports progress', async () => {
		const { manifest } = await manifestOnly()
		const { base, requests } = await serve(rangeHandler(payload))
		const progress: WslcSetupProgress[] = []
		const result = await downloadPalImage({
			manifest,
			directory: join(directory, 'dl'),
			source: { baseUrl: base },
			onProgress: (p) => progress.push(p),
		})
		expect(result).toEqual({ outcome: 'ok', path: join(directory, 'dl', FILE) })
		expect(Buffer.compare(await readFile(join(directory, 'dl', FILE)), payload)).toBe(0)
		expect(requests[0]?.url).toBe(`/releases/${FILE}`)
		expect(progress.every((p) => p.step === 'download-image')).toBe(true)
		expect(progress.at(-1)).toMatchObject({ done: payload.length, total: payload.length })
		expect(await readdir(join(directory, 'dl'))).toEqual([FILE])
	})

	it('resumes an interrupted download from the bytes already on disk', async () => {
		const { manifest } = await manifestOnly()
		const dl = join(directory, 'dl')
		await mkdir(dl)
		await writeFile(join(dl, `${FILE}.part`), payload.subarray(0, 400_000))
		const { base, requests } = await serve(rangeHandler(payload))
		const result = await downloadPalImage({ manifest, directory: dl, source: { baseUrl: base } })
		expect(result.outcome).toBe('ok')
		expect(requests).toHaveLength(1)
		expect(requests[0]?.headers.range).toBe('bytes=400000-')
		expect(Buffer.compare(await readFile(join(dl, FILE)), payload)).toBe(0)
	})

	it('asks for nothing when a verified archive is already there', async () => {
		const { manifest } = await manifestOnly()
		const dl = join(directory, 'dl')
		await mkdir(dl)
		await writeFile(join(dl, FILE), payload)
		const { base, requests } = await serve(rangeHandler(payload))
		const result = await downloadPalImage({ manifest, directory: dl, source: { baseUrl: base } })
		expect(result.outcome).toBe('ok')
		expect(requests).toHaveLength(0)
	})

	it('deletes a file with a bad digest and fetches it once more', async () => {
		const { manifest } = await manifestOnly()
		const wrong = Buffer.from(payload)
		wrong[10] = (wrong[10] ?? 0) ^ 0xff
		const { base, requests } = await serve((request, response, count) =>
			rangeHandler(count === 1 ? wrong : payload)(request, response),
		)
		const dl = join(directory, 'dl')
		const result = await downloadPalImage({ manifest, directory: dl, source: { baseUrl: base } })
		expect(result.outcome).toBe('ok')
		expect(requests).toHaveLength(2)
		expect(requests[1]?.headers.range).toBeUndefined()
		expect(Buffer.compare(await readFile(join(dl, FILE)), payload)).toBe(0)
	})

	it('fails with a corrupt-download code after the one retry, and leaves nothing behind', async () => {
		const { manifest } = await manifestOnly()
		const wrong = Buffer.from(payload)
		wrong[10] = (wrong[10] ?? 0) ^ 0xff
		const { base, requests } = await serve(rangeHandler(wrong))
		const dl = join(directory, 'dl')
		const result = await downloadPalImage({ manifest, directory: dl, source: { baseUrl: base } })
		expect(result).toMatchObject({ outcome: 'failed', code: 'image-download-corrupt' })
		expect(requests).toHaveLength(2)
		expect(await readdir(dl)).toEqual([])
	})

	it('fails at once on a 404 and names a download failure', async () => {
		const { manifest } = await manifestOnly()
		const { base, requests } = await serve((_request, response) => {
			response.writeHead(404)
			response.end()
		})
		const result = await downloadPalImage({
			manifest,
			directory: join(directory, 'dl'),
			source: { baseUrl: base },
		})
		expect(result).toMatchObject({ outcome: 'failed', code: 'image-download-failed' })
		expect(requests).toHaveLength(1)
	})

	it('retries a connection that breaks off and keeps what arrived', async () => {
		const { manifest } = await manifestOnly()
		const { base, requests } = await serve((request, response, count) => {
			if (count === 1) {
				response.writeHead(200, { 'content-length': payload.length })
				response.write(payload.subarray(0, 300_000))
				setTimeout(() => response.destroy(), 20)
				return
			}
			rangeHandler(payload)(request, response)
		})
		// The one-second backoff before the second attempt is real time that nothing races.
		const result = await downloadPalImage({
			manifest,
			directory: join(directory, 'dl'),
			source: { baseUrl: base },
		})
		expect(result.outcome).toBe('ok')
		expect(requests).toHaveLength(2)
		expect(requests[1]?.headers.range).toMatch(/^bytes=\d+-$/)
	})
})

describe('the plan and the run when the installer carries only the manifest', () => {
	const NOT_FOUND = failure(1, ['WSLC_E_IMAGE_NOT_FOUND'])

	function setup(fetchImpl: typeof fetch) {
		const runner = windowsRunner()
		let loaded = false
		runner.set('wslc image inspect -f json namzu-local-computer:2', () =>
			loaded ? inspectJson(IMAGE_ID) : NOT_FOUND,
		)
		runner.set(`wslc load -q -i ${join(directory, 'image', FILE)}`, () => {
			loaded = true
			return ''
		})
		return {
			runner,
			options: (manifestPath: string) => ({
				imageRef: IMAGE_REF,
				bundledManifestPath: manifestPath,
				host: fakeHost({ stateDirectory: directory, runner }),
				imageSource: { baseUrl: 'http://image.test/r/', fetch: fetchImpl },
			}),
		}
	}

	async function consent(
		o: ReturnType<ReturnType<typeof setup>['options']>,
		manifestPath: string,
	): Promise<{ consent: WslcSetupConsent; readiness: WslcReadiness }> {
		const readiness = await inspectWslcReadiness({ ...o, probeSession: true })
		const plan = planWslcSetup(readiness, { manifest: await readManifest(manifestPath) })
		return { consent: { planId: plan.id, approvedAt: '2026-12-02T12:00:00.000Z' }, readiness }
	}

	const serveBytes = (bytes: Uint8Array): typeof fetch =>
		(async () => new Response(bytes, { status: 200 })) as unknown as typeof fetch

	it('plans a download of the archive size before loading it', async () => {
		const { manifest, manifestPath } = await manifestOnly()
		const { options } = setup(serveBytes(payload))
		const readiness = await inspectWslcReadiness({ ...options(manifestPath), probeSession: true })
		expect(readiness.image.bundled?.archivePresent).toBe(false)
		const plan = planWslcSetup(readiness, { manifest })
		expect(plan.steps.map((s) => s.kind)).toEqual(['download-image', 'load-image'])
		expect(plan.steps[0]).toMatchObject({
			downloadBytes: payload.length,
			elevated: false,
			mayRequireRestart: false,
		})
		expect(plan.blocked).toBeUndefined()
	})

	it('plans no download when the archive is beside the manifest (an older installer)', async () => {
		const { manifest, manifestPath, folder } = await manifestOnly()
		await writeFile(join(folder, FILE), payload)
		const { options } = setup(serveBytes(payload))
		const readiness = await inspectWslcReadiness({ ...options(manifestPath), probeSession: true })
		const plan = planWslcSetup(readiness, { manifest })
		expect(plan.steps.map((s) => s.kind)).toEqual(['load-image'])
	})

	it('downloads, loads, checks the image id, and deletes the archive', async () => {
		const { manifestPath } = await manifestOnly()
		const { options, runner } = setup(serveBytes(payload))
		const o = options(manifestPath)
		const { consent: c } = await consent(o, manifestPath)
		const progress: WslcSetupProgress[] = []
		const result = await runWslcSetup(c, { ...o, onProgress: (p) => progress.push(p) })
		expect(result).toEqual({ outcome: 'ready' })
		expect(progress.filter((p) => p.phase !== 'progress')).toEqual([
			{ step: 'download-image', phase: 'started' },
			{ step: 'download-image', phase: 'finished', result: 'ok' },
			{ step: 'load-image', phase: 'started' },
			{ step: 'load-image', phase: 'finished', result: 'ok' },
		])
		expect(runner.calls).toContain(`wslc load -q -i ${join(directory, 'image', FILE)}`)
		expect(existsSync(join(directory, 'image', FILE))).toBe(false)
	})

	it('ends with a plain failure and keeps nothing when the archive stays wrong', async () => {
		const { manifestPath } = await manifestOnly()
		const wrong = Buffer.from(payload)
		wrong[5] = (wrong[5] ?? 0) ^ 0xff
		const { options, runner } = setup(serveBytes(wrong))
		const o = options(manifestPath)
		const { consent: c } = await consent(o, manifestPath)
		const result = await runWslcSetup(c, o)
		expect(result).toMatchObject({
			outcome: 'failed',
			step: 'download-image',
			code: 'image-download-corrupt',
		})
		expect(runner.calls.some((call) => call.startsWith('wslc load'))).toBe(false)
		expect(existsSync(join(directory, 'image', FILE))).toBe(false)
	})

	it('plans nothing for an install that already loaded the image', async () => {
		const { manifestPath } = await manifestOnly()
		const runner = windowsRunner()
		runner.set('wslc image inspect -f json namzu-local-computer:2', () => inspectJson(IMAGE_ID))
		const readiness = await inspectWslcReadiness({
			imageRef: IMAGE_REF,
			bundledManifestPath: manifestPath,
			host: fakeHost({ stateDirectory: directory, runner }),
			probeSession: true,
		})
		expect(readiness.state).toBe('ready')
		expect(planWslcSetup(readiness, { manifest: await readManifest(manifestPath) }).steps).toEqual(
			[],
		)
	})
})
