import { isInboundDeliveryRef } from './inbound-delivery.js';
import { escapeNoticeFrame } from './notice-frame.js';
/** Runtime validation for persisted model-delivery metadata. */
export function isModelContentOmission(value) {
    return (typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        (value.reason === 'provider-rejected' ||
            value.reason === 'invalid-image'));
}
export const isDocumentAttachment = (attachment) => attachment.type === 'document';
/**
 * Why the runtime, rather than the operator, inserted one user-role message.
 *
 * Providers require several pieces of host context to occupy the `user` role:
 * a continuation after an output ceiling, reviewer feedback, task completion
 * notices, and similar prompts. Role alone therefore cannot answer who wrote a
 * durable message. Keeping that provenance on the message prevents a resumed
 * transcript, export, or previous-prompt editor from presenting kernel context
 * as something the operator typed.
 */
export const RUNTIME_CONTEXT_MESSAGE_KINDS = [
    'advisory',
    'answer-review',
    'auto-continuation',
    'channel-message',
    'hook-feedback',
    'host-observation',
    'job-exit',
    'limit-finalization',
    'peer-message',
    'peer-notice',
    'person-message',
    'progress-nudge',
    'reminder',
    'repeat-call',
    'refusal-retry',
    'steering',
    'step-context',
    'structured-output',
    'task-completion',
    'turn-context',
];
/**
 * What a background job told the model, as a typed record beside the text tag
 * the envelope carries. `job-event` is a monitor's output or notice, `job-exit`
 * a job's end. One message may carry several jobs, so the ids are a list.
 */
export const RUNTIME_CONTEXT_ORIGIN_KINDS = ['job-event', 'job-exit'];
/** The most job ids one recorded origin names. */
export const MAX_RUNTIME_CONTEXT_ORIGIN_JOBS = 64;
/** The longest key a recorded context entry may carry. */
export const MAX_TURN_CONTEXT_KEY_LENGTH = 64;
const TURN_CONTEXT_KEY = /^[a-z][a-z0-9-]*$/;
/** Runtime validation for a persisted {@link RuntimeContextOrigin}. */
export function isRuntimeContextOrigin(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const candidate = value;
    return (typeof candidate.kind === 'string' &&
        RUNTIME_CONTEXT_ORIGIN_KINDS.includes(candidate.kind) &&
        Array.isArray(candidate.jobIds) &&
        candidate.jobIds.length <= MAX_RUNTIME_CONTEXT_ORIGIN_JOBS &&
        candidate.jobIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128));
}
/** A bounded source list keeps untrusted persisted metadata cheap to validate. */
export const MAX_PROJECT_INSTRUCTION_SOURCE_FILES = 256;
/** Runtime validation for persisted or JavaScript-authored instruction provenance. */
export function isProjectInstructionMessageSource(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const candidate = value;
    if (candidate.type !== 'project-instructions' ||
        !Array.isArray(candidate.files) ||
        candidate.files.length === 0 ||
        candidate.files.length > MAX_PROJECT_INSTRUCTION_SOURCE_FILES) {
        return false;
    }
    const seen = new Set();
    for (const file of candidate.files) {
        if (typeof file !== 'string' || file.length === 0 || file.length > 1024)
            return false;
        if (file.includes('\\') ||
            file.startsWith('/') ||
            /^[A-Za-z]:/.test(file) ||
            file.includes('\0') ||
            (file !== 'AGENTS.md' && !file.endsWith('/AGENTS.md'))) {
            return false;
        }
        const parts = file.split('/');
        if (parts.some((part) => part.length === 0 || part === '.' || part === '..'))
            return false;
        if (seen.has(file))
            return false;
        seen.add(file);
    }
    return true;
}
/** Runtime validation for durable host-generated user-message provenance. */
export function isRuntimeContextMessageSource(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const candidate = value;
    return (candidate.type === 'runtime-context' &&
        typeof candidate.kind === 'string' &&
        RUNTIME_CONTEXT_MESSAGE_KINDS.includes(candidate.kind) &&
        (candidate.deliveryRef === undefined || isInboundDeliveryRef(candidate.deliveryRef)) &&
        (candidate.key === undefined || isTurnContextKey(candidate.key)) &&
        (candidate.origins === undefined ||
            (Array.isArray(candidate.origins) &&
                candidate.origins.length <= RUNTIME_CONTEXT_ORIGIN_KINDS.length &&
                candidate.origins.every(isRuntimeContextOrigin))));
}
/** Select explicit final answers, retaining unphased behavior when none is identified. */
export function selectAssistantText(parts) {
    const final = parts.filter((part) => part.phase === 'final_answer');
    return (final.length ? final : parts).map((part) => part.text).join('\n\n');
}
export function createSystemMessage(content, cacheHint) {
    return {
        role: 'system',
        content,
        timestamp: Date.now(),
        ...(cacheHint !== undefined && { cacheHint }),
    };
}
export function createUserMessage(content, attachments, source) {
    return {
        role: 'user',
        content,
        timestamp: Date.now(),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(source ? { source } : {}),
    };
}
/** Build provider-visible context that no operator authored. */
export function createRuntimeContextMessage(content, kind, origins) {
    return createUserMessage(content, undefined, {
        type: 'runtime-context',
        kind,
        // The ids are a diagnostic: more than the cap are cut, never refused, so a
        // large batch of ends still stores.
        ...(origins?.some((origin) => origin.jobIds.length > 0)
            ? {
                origins: origins
                    .filter((origin) => origin.jobIds.length > 0)
                    .map((origin) => ({
                    kind: origin.kind,
                    jobIds: origin.jobIds.slice(0, MAX_RUNTIME_CONTEXT_ORIGIN_JOBS),
                })),
            }
            : {}),
    });
}
/** Whether `value` is a name a recorded context entry may be filed under. */
export function isTurnContextKey(value) {
    return (typeof value === 'string' &&
        value.length <= MAX_TURN_CONTEXT_KEY_LENGTH &&
        TURN_CONTEXT_KEY.test(value));
}
function localTime(at) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
/**
 * Build a recorded context entry: text a step learned for this turn that
 * stays in the conversation, after whatever came before it, so later requests
 * keep beginning with it. The header is written into the content once and the
 * entry is never edited afterwards; a later entry under the same key says what
 * changed. It is not an operator message and carries no authority.
 *
 * The first entry under a key says that a later one adds to or replaces it;
 * with `later` set, for an entry that follows another under the same key, the
 * header leaves that sentence out, since the conversation already holds it.
 */
export function createTurnContextEntry(key, text, at = new Date(), options = {}) {
    if (!isTurnContextKey(key))
        throw new TypeError('A recorded context key is lowercase words joined by hyphens.');
    const label = `Recorded context (runtime-generated; not a new user request) - ${key}, as of ${localTime(at)}`;
    return createUserMessage(`${label}${options.later ? ':' : '. A later entry with this key adds to or replaces what it says:'}\n${text}`, undefined, { type: 'runtime-context', kind: 'turn-context', key });
}
/** The key a recorded context entry is filed under, or undefined for any other message. */
export function turnContextKey(message) {
    if (message.role !== 'user')
        return undefined;
    const source = message.source;
    return source?.type === 'runtime-context' && source.kind === 'turn-context'
        ? source.key
        : undefined;
}
/** Whether `message` is a recorded context entry. */
export function isTurnContextEntry(message) {
    if (message.role !== 'user')
        return false;
    const source = message.source;
    return source?.type === 'runtime-context' && source.kind === 'turn-context';
}
/**
 * What a step recorded under `key`, oldest first, without each entry's header.
 * A history that was compacted holds only the entries the compaction kept, so
 * an empty list means the step may say everything again.
 */
export function turnContextEntries(messages, key) {
    const bodies = [];
    for (const message of messages) {
        if (turnContextKey(message) !== key || typeof message.content !== 'string')
            continue;
        bodies.push(message.content.slice(message.content.indexOf('\n') + 1));
    }
    return bodies;
}
/**
 * The text of the newest user-role message with plain text, skipping recorded
 * context entries: a history that ends in one (a resumed session) must not
 * take the host's own recalled text for the question.
 */
export function lastPromptText(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message?.role === 'user' &&
            typeof message.content === 'string' &&
            !isTurnContextEntry(message))
            return message.content;
    }
    return '';
}
/** Build the retained user-context message that carries live project policy. */
export function createProjectInstructionMessage(content, files) {
    const source = {
        type: 'project-instructions',
        files,
    };
    if (!isProjectInstructionMessageSource(source)) {
        throw new TypeError('Project instruction paths must be unique, canonical project-relative paths.');
    }
    return { ...createUserMessage(escapeNoticeFrame(content), undefined, source), retain: true };
}
export function createAssistantMessage(content, toolCalls, reasoning, citations, source, textParts) {
    return {
        role: 'assistant',
        content,
        toolCalls,
        ...(reasoning && reasoning.length > 0 ? { reasoning } : {}),
        ...(citations && citations.length > 0 ? { citations } : {}),
        ...(source ? { source } : {}),
        ...(textParts ? { textParts } : {}),
        timestamp: Date.now(),
    };
}
/** A tool's output can print anything; it cannot print the kernel's notice tag. */
function escapeToolResult(content) {
    if (typeof content === 'string')
        return escapeNoticeFrame(content);
    if (!content.some((block) => block.type === 'text' && block.text.includes('<')))
        return content;
    return content.map((block) => block.type === 'text' ? { ...block, text: escapeNoticeFrame(block.text) } : block);
}
export function createToolMessage(content, toolCallId, isError, revealedTools, outcome) {
    return {
        role: 'tool',
        content: escapeToolResult(content),
        toolCallId,
        ...(isError !== undefined ? { isError } : {}),
        ...(revealedTools && revealedTools.length > 0 ? { revealedTools } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
        timestamp: Date.now(),
    };
}
export { escapeNoticeFrame, frameNotice, NOTICE_TAG } from './notice-frame.js';
export { hasNonTextBlocks, toToolResultBlocks, toolResultToText, } from './content.js';
