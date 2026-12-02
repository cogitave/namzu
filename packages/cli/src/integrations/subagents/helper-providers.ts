/**
 * Which providers a scheduled run's helpers may use. A scheduled job names its own provider and,
 * optionally, others for its helpers (`namzu schedule add --child-provider`). A helper that asks
 * for any other provider, or one that is named but has no credential, gets one plain sentence
 * that names the provider and the fix. It is never moved onto another model.
 */

export interface HelperProviderPolicy {
	readonly jobName: string
	/** The providers the job names for its helpers, signed in or not. */
	readonly named: readonly string[]
	/** The named ones with no credential in the job's home. */
	readonly unsigned: readonly string[]
	/** Where a key for the job's providers can be put. */
	readonly credentialFile: string
}

/** The sentence refusing a helper's provider, or `undefined` when the helper may use it. */
export function helperProviderRefusal(
	policy: HelperProviderPolicy,
	ownProvider: string,
	requested: string | undefined,
): string | undefined {
	const id = requested?.trim()
	if (!id || id === ownProvider) return undefined
	if (policy.unsigned.includes(id)) {
		return `The job "${policy.jobName}" lets its helpers use ${id}, but no credential for ${id} was found in the job's home. Run namzu auth login ${id} with that home, or put its key in ${policy.credentialFile}.`
	}
	if (policy.named.includes(id)) return undefined
	const allowed = [ownProvider, ...policy.named].join(', ')
	return `A helper of the job "${policy.jobName}" asked for the provider ${id}, which the job does not name. Its helpers can use ${allowed}. To allow ${id}, run namzu schedule edit ${policy.jobName} --child-provider ${id}.`
}
