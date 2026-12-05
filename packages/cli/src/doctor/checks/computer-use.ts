import {
	type ComputerUseBackendNotice,
	SubprocessComputerUseHost,
	detectDisplayServer,
} from '@namzu/computer-use'
import type { DoctorCheck } from '@namzu/sdk'

export function computerUseCheck(
	probe = async (env: NodeJS.ProcessEnv): Promise<ComputerUseBackendNotice | undefined> => {
		let backend: ComputerUseBackendNotice | undefined
		const host = new SubprocessComputerUseHost({
			env,
			windows: { download: false },
			onBackend: (notice) => {
				backend = notice
			},
		})
		try {
			await host.initialize()
			return backend
		} finally {
			await host.dispose()
		}
	},
	display = detectDisplayServer,
): DoctorCheck {
	return {
		id: 'runtime.computer-use',
		category: 'runtime',
		async run({ env }) {
			if (display(env) !== 'win32')
				return {
					status: 'skipped',
					message: 'Windows computer use backend diagnostics require a Windows desktop.',
				}
			try {
				const notice = await probe(env)
				if (!notice)
					return {
						status: 'inconclusive',
						message: 'Computer use backend did not report its state.',
					}
				const { backend, version, fallbackReason, capabilities } = notice
				const yes = (value: boolean) => (value ? 'yes' : 'no')
				return {
					status: fallbackReason ? 'warn' : 'pass',
					message: [
						`Computer use backend ${backend}${version ? ` ${version}` : ''}`,
						`Window input ${yes(capabilities.windowInput)} · controls ${yes(capabilities.uiTree)} · region capture ${yes(capabilities.regionCapture)}`,
						...(fallbackReason ? [`Fallback: ${fallbackReason}`] : []),
					].join('\n'),
				}
			} catch (error) {
				return {
					status: 'warn',
					message: `Computer use backend unavailable. ${error instanceof Error ? error.message : String(error)}`,
				}
			}
		},
	}
}
