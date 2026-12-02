import type { DownloadWslPackage, PinnedWslPackage } from './contract.js'
import { downloadVerified } from './download.js'

/**
 * The WSL release setup installs: Microsoft's per-machine MSI for x64 from
 * https://github.com/microsoft/WSL/releases/tag/3.0.1. The size and digest are
 * the ones the release API reports for the asset, and were recomputed from a
 * download of the file.
 */
export const PINNED_WSL_PACKAGE: PinnedWslPackage = {
	version: '3.0.1.0',
	architecture: 'x64',
	url: 'https://github.com/microsoft/WSL/releases/download/3.0.1/wsl.3.0.1.0.x64.msi',
	sha256: '28b1a0d013640a2ac95898ea705fa186e5b4ff767a1c1b49257161bc106599c6',
	sizeBytes: 367669248,
}

/**
 * Fetch the pinned package into `directory/<file name>.part` (resuming it with
 * a Range request when a partial file exists), check the SHA-256, and
 * rename it to `directory/<file name>`. A file that fails the check is
 * deleted. Network trouble and 5xx answers retry with exponential backoff; a
 * 4xx answer fails at once. Emits only `progress` events; the caller owns
 * `started` and `finished`. An aborted signal rejects with the signal's reason
 * and leaves the partial file for the next run.
 */
export const downloadWslPackage: DownloadWslPackage = async (options) => {
	const result = await downloadVerified({
		pinned: options.pinned,
		step: 'download-wsl',
		directory: options.directory,
		...(options.fetch ? { fetch: options.fetch } : {}),
		...(options.onProgress ? { onProgress: options.onProgress } : {}),
		...(options.signal ? { signal: options.signal } : {}),
	})
	if (result.outcome === 'ok') return result
	return {
		outcome: 'failed',
		code: result.reason === 'corrupt' ? 'download-corrupt' : 'download-failed',
		detail:
			result.reason === 'corrupt'
				? 'The downloaded package does not match the release Namzu expects.'
				: result.detail.replace('The file could not', 'The package could not'),
	}
}
