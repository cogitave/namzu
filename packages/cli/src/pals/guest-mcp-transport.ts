import {
	type MCPJsonRpcMessage,
	type SandboxStdioChannel,
	type SandboxStdioReplyVerdict,
	SandboxStdioTransport,
} from '@namzu/sdk'

/**
 * What a reply means for a Pal computer. An application bridge can lose its
 * editor socket while the editor is still running, so a protocol reply is then
 * an honest unknown outcome, not quiescence.
 */
function settlePalReply(
	rpc: MCPJsonRpcMessage,
	request: { readonly method: string } | undefined,
): SandboxStdioReplyVerdict {
	const result = rpc.result as Record<string, unknown> | undefined
	const metadata = result?._meta as Record<string, unknown> | undefined
	const outcome = metadata?.['namzu/outcome']
	const unknown =
		outcome === 'unknown' ||
		(request?.method === 'tools/call' &&
			(rpc.error !== undefined || (outcome !== 'settled' && outcome !== 'not_dispatched')))
	if (!unknown) return { confirmed: true }
	if (request?.method !== 'tools/call' || rpc.error) return { confirmed: false }
	return {
		confirmed: false,
		reply: {
			...rpc,
			result: {
				...result,
				isError: true,
				_meta: { ...metadata, 'namzu/outcome': 'unknown' },
				content: [
					...(Array.isArray(result?.content) ? result.content : []),
					{
						type: 'text',
						text: 'The guest application did not confirm operation completion. Do not repeat the action or take over; stop and restart this computer before further work.',
					},
				],
			},
		},
	}
}

/** An idle guest server owns no computer input; each issued RPC owns its effect barrier. */
export class PalGuestMcpTransport extends SandboxStdioTransport {
	constructor(open: () => Promise<SandboxStdioChannel>) {
		super({ open, settleReply: settlePalReply })
	}
}
