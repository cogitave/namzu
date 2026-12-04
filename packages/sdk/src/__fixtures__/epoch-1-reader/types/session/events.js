/**
 * Event types whose volume makes durable persistence wasteful. They reach the
 * live stream and never the session log: the completed message, reasoning
 * block and tool input carry the same content once. A `monitor_event` is the
 * same case: the text the model read is already in the transcript as the
 * runtime-context message or tool result that carried it, and a noisy watch
 * would write tens of megabytes an hour of raw process output a second time.
 * `background_job_exited.monitor` is the durable record of how a watch ended.
 * `session_log_degraded` and `session_log_recovered` are ephemeral because the
 * log is what cannot be written while they matter.
 * `compaction_started` is ephemeral too: it only says a pass is about to run,
 * and the `compaction` record or `compaction_failed` that ends it is the
 * durable fact. `compaction_skills_carried` is ephemeral for the same kind of
 * reason: the text it announces is a message of its own and is in the log as
 * one, so a log carries no record an older reader would have to skip.
 */
export const EPHEMERAL_EVENT_TYPES = new Set([
    'text_delta',
    'tool_input_delta',
    'reasoning_delta',
    'tool_progress',
    'monitor_event',
    'compaction_started',
    'compaction_skills_carried',
    'session_log_degraded',
    'session_log_recovered',
]);
export function isEphemeralEvent(event) {
    return EPHEMERAL_EVENT_TYPES.has(event.type);
}
