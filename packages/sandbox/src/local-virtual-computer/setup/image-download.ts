import type { DownloadPalImage, WslcImageManifest } from './contract.js'
import { downloadVerified } from './download.js'

/**
 * The rolling Desktop release the installer's parts are hosted on. The image archive lies there
 * under the file name its manifest carries, which includes the first digits of its digest, so a
 * different archive never has the same name.
 */
export const PAL_IMAGE_RELEASE_URL =
	'https://github.com/bahadirarda/namzu/releases/download/desktop-latest/'

/** A corrupt download is deleted and fetched once more before it fails. */
const CORRUPT_RETRIES = 1

/** Where the archive the manifest names is fetched from. */
export function palImageUrl(manifest: WslcImageManifest, baseUrl?: string): string {
	const base = baseUrl ?? PAL_IMAGE_RELEASE_URL
	return `${base.endsWith('/') ? base : `${base}/`}${manifest.file}`
}

/**
 * Fetch the Pal computer image archive into `directory`, resuming a partial file from an
 * interrupted run. The size and SHA-256 are the ones the manifest the installer carries names, so
 * nothing the release host sends is trusted on its own word.
 */
export const downloadPalImage: DownloadPalImage = async (options) => {
	const { manifest, directory, source, signal, onProgress } = options
	const result = await downloadVerified({
		pinned: {
			url: palImageUrl(manifest, source?.baseUrl),
			sha256: manifest.sha256,
			sizeBytes: manifest.compressedBytes,
		},
		step: 'download-image',
		directory,
		corruptRetries: CORRUPT_RETRIES,
		...(source?.fetch ? { fetch: source.fetch } : {}),
		...(onProgress ? { onProgress } : {}),
		...(signal ? { signal } : {}),
	})
	if (result.outcome === 'ok') return result
	return {
		outcome: 'failed',
		code: result.reason === 'corrupt' ? 'image-download-corrupt' : 'image-download-failed',
		detail: result.detail,
	}
}
