/**
 * Every environment variable `agent/agent.cjs` reads, for the suites that
 * load it in-process.
 *
 * The agent reads these straight off `process.env` at module load, so a
 * value a case sets and a value the shell happened to export are the same
 * value as far as the agent is concerned. Both suites clear this whole
 * list before each case and restore it after — and they clear the SAME
 * list, from here, because two hand-kept lists drift and a knob missing
 * from one of them is an ambient value quietly deciding a result.
 */
export const AGENT_ENV_KEYS = [
	// Listen mode, in the order `startListening` tries them.
	'NAMZU_AGENT_UNIX_PATH',
	'NAMZU_AGENT_VSOCK_PORT',
	'NAMZU_AGENT_TCP_PORT',
	// The credential gate.
	'NAMZU_AGENT_BIND_TOKEN',
	'NAMZU_AGENT_REQUIRE_TOKEN',
	// What a peer may spend, before the gate can run and after.
	'NAMZU_AGENT_MAX_FRAME_BYTES',
	'NAMZU_AGENT_MAX_PREAUTH_FRAME_BYTES',
	'NAMZU_AGENT_MAX_PREAUTH_CONNECTIONS',
	'NAMZU_AGENT_MAX_PREAUTH_BUFFER_BYTES',
	// How many `stdio` streams one agent serves at once.
	'NAMZU_AGENT_MAX_STDIO_STREAMS',
	'NAMZU_AGENT_PREAUTH_IDLE_TIMEOUT_MS',
	'NAMZU_AGENT_PREAUTH_DEADLINE_MS',
	'NAMZU_AGENT_REFUSAL_FLUSH_GRACE_MS',
	// Execution leases and cancellation.
	'NAMZU_AGENT_EXECUTION_LEASE_TTL_MS',
	'NAMZU_AGENT_EXECUTION_TERMINAL_TTL_MS',
	'NAMZU_AGENT_MAX_TRACKED_EXECUTIONS',
	'NAMZU_AGENT_CANCEL_GRACE_MS',
	'NAMZU_AGENT_CANCEL_CONFIRM_TIMEOUT_MS',
	'NAMZU_AGENT_RESEED_HOOK',
	// Retained execution output, and how long a retained record outlives
	// its command.
	'NAMZU_AGENT_EXECUTION_LOG_BYTES',
	'NAMZU_AGENT_MAX_RETAINED_OUTPUT_LOGS',
	'NAMZU_AGENT_EXECUTION_RETAINED_TTL_MS',
	// Sessions: a terminal or program that outlives the connection that
	// started it, how much of its output is kept, how long an exited one's
	// record survives, and how long a kill waits for it to go.
	'NAMZU_AGENT_MAX_SESSIONS',
	'NAMZU_AGENT_SESSION_LOG_BYTES',
	'NAMZU_AGENT_SESSION_TERMINAL_TTL_MS',
	'NAMZU_AGENT_SESSION_KILL_CONFIRM_TIMEOUT_MS',
	// How wide the quiesce scan is allowed to claim to be.
	'NAMZU_AGENT_QUIESCE_SCOPE',
	// The flush, and the bound on the whole SIGTERM handler that runs one.
	// `NAMZU_AGENT_FLUSH_COMMAND` is the test seam for the flush itself, in
	// the same shape as `NAMZU_AGENT_RESEED_HOOK` above — a value left
	// exported by one case would make the next case's flush run a command
	// it never asked for.
	'NAMZU_AGENT_FLUSH_TIMEOUT_MS',
	'NAMZU_AGENT_SHUTDOWN_DEADLINE_MS',
	'NAMZU_AGENT_FLUSH_COMMAND',
	// The ceiling on a caller-requested command timeout.
	'NAMZU_SANDBOX_MAX_TIMEOUT_MS',
	// What one ranged read may ask for, and what one streamed `data` frame
	// carries.
	'NAMZU_AGENT_READ_FILE_RANGE_BYTES',
	'NAMZU_AGENT_READ_FILE_STREAM_CHUNK_BYTES',
	// The workspace the file ops are confined to.
	'NAMZU_SANDBOX_WORKSPACE',
	'NAMZU_SANDBOX_READ_ROOTS',
	'NAMZU_SANDBOX_WRITE_ROOTS',
] as const
