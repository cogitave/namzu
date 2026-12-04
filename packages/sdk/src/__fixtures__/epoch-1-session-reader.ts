import { fileURLToPath } from 'node:url'

/**
 * The session log reader of the data epoch this tree started from: the real
 * `parseSessionLogLine` and the schemas it reads by, as `origin/main` had them
 * at commit 0e3671f0adc6f98df67888f691956071bd2ad6b1, before `compaction_measured`
 * existed. The files under `epoch-1-reader/` are that commit's own sources with
 * their types stripped; `scripts/generate-epoch-1-reader.mjs` writes them and
 * `epoch-1-reader.test.ts` fails when they differ from the commit.
 *
 * What that engine does with a line is whatever its code does: a known `type` is
 * checked by its own strict schema, and an unknown one is read only when it says
 * `ignorable: true`. Nothing here restates those rules.
 */

interface Epoch1Modules {
	readonly log: {
		parseSessionLogLine(line: string | Uint8Array): { readonly record: { readonly type: string } }
	}
	readonly records: { readonly SESSION_RECORD_TYPES: readonly string[] }
}

let loaded: Promise<Epoch1Modules> | undefined

function load(): Promise<Epoch1Modules> {
	loaded ??= (async () => {
		const at = (rel: string): string =>
			fileURLToPath(new URL(`./epoch-1-reader/${rel}`, import.meta.url))
		const [log, records] = await Promise.all([
			import(at('session/log-hash.js')),
			import(at('types/session/records.js')),
		])
		return { log, records } as Epoch1Modules
	})()
	return loaded
}

/** Every record `type` that engine knew. */
export async function epoch1RecordTypes(): Promise<readonly string[]> {
	return (await load()).records.SESSION_RECORD_TYPES
}

/** That engine's verdict on one log line: it reads it, or its reader refuses it and says why. */
export async function epoch1Reads(
	record: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; why: string }> {
	const { log } = await load()
	try {
		log.parseSessionLogLine(`${JSON.stringify(record)}\n`)
		return { ok: true }
	} catch (error) {
		return { ok: false, why: error instanceof Error ? error.message : String(error) }
	}
}
