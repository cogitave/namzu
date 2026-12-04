import { type ToolContext, type ToolDefinition, defineTool, mcpJsonSchemaToZod } from '@namzu/sdk'

import type { ModelSwitchOutcome, ModelSwitchRequest } from './model-switch.js'

export type { ModelSwitchOutcome } from './model-switch.js'

export type RequestModelSwitch = (
	request: ModelSwitchRequest,
	context: ToolContext,
) => Promise<ModelSwitchOutcome>

/** Mounted only when the main interactive session supplies this capability. */
export function buildSwitchModelTool(requestSwitch: RequestModelSwitch): ToolDefinition {
	return defineTool({
		name: 'switch_model',
		discoveryHint:
			"Change this conversation's model, only when the user asks; they approve it first",
		description:
			'Change the current conversation model when the user requests it; the person is asked to approve the change before it is queued. Call this tool directly and alone, after any other work is finished; no tool search is needed. Supply the full model ID including its variant suffix, not just the base name, and optionally a provider ID. This tool checks available model catalogues and returns relevant choices on failure. Acceptance ends the turn automatically; the host applies the session-only change and confirms it. Do not repeat an accepted request or use this tool to change a delegated agent.',
		inputSchema: mcpJsonSchemaToZod({
			type: 'object',
			properties: {
				model: {
					type: 'string',
					minLength: 1,
					maxLength: 256,
					description: 'Exact model ID from a detected provider catalogue.',
				},
				provider: {
					type: 'string',
					minLength: 1,
					maxLength: 128,
					description:
						'Optional exact provider ID. Omit to prefer the current provider when it lists this model.',
				},
			},
			required: ['model'],
			additionalProperties: false,
		}),
		category: 'custom',
		permissions: [],
		// It performs no workspace or external write, but it changes which model
		// answers and at what price, so the person says yes to each request.
		readOnly: true,
		requiresApproval: true,
		destructive: false,
		concurrencySafe: false,
		terminal: true,
		presentCall: (input) => ({
			kind: 'generic',
			label: `${input.provider ? `${input.provider}/` : ''}${input.model}`,
		}),
		presentResult: (_input, result) =>
			result.success ? { kind: 'generic', label: result.output, visibility: 'hidden' } : undefined,
		timeoutMs: 10_000,
		async execute(input, context) {
			context.abortSignal?.throwIfAborted()
			let outcome: ModelSwitchOutcome
			try {
				outcome = await requestSwitch(input as ModelSwitchRequest, context)
			} catch {
				context.abortSignal?.throwIfAborted()
				return {
					success: false,
					output: '',
					error: 'Could not queue the model change. The active model has not changed.',
				}
			}
			context.abortSignal?.throwIfAborted()
			if (outcome.kind === 'rejected') {
				const choices = outcome.choices
					?.map((choice) => `${choice.provider}: ${choice.model}`)
					.join('; ')
				return {
					success: false,
					output: '',
					error: `${outcome.reason}${choices ? ` Available choices: ${choices}.` : ''}`,
					...(outcome.choices ? { data: { choices: outcome.choices } } : {}),
				}
			}
			return {
				success: true,
				output: `Model change queued: ${outcome.selection.id}/${outcome.selection.model}. Pending host application for this session.`,
				data: { status: 'pending', provider: outcome.selection.id, model: outcome.selection.model },
			}
		},
	})
}
