import { unsafeId } from '../types/ids/brand.js';
import { entityIdPattern } from './id-format.js';
import { uuidv7 } from './uuidv7.js';
/**
 * Factories supply the nominal type; the wire identity carries no kind.
 *
 * Every factory mints a UUIDv7 (`./uuidv7.ts`), so ids sort by creation time
 * and ids minted by one process sort in the order it minted them. The checks
 * below accept any RFC 9562 version, so ids minted before this still read.
 */
function generateId() {
    return unsafeId(uuidv7());
}
export function generateProjectId() {
    return generateId();
}
export function generateTopicId() {
    return generateId();
}
export function generateTurnId() {
    return generateId();
}
/** The id of one session-log record (its `id` field). */
export function generateRecordId() {
    return generateId();
}
export function generateMessageId() {
    return generateId();
}
export function generateSessionId() {
    return generateId();
}
export function generateGoalId() {
    return generateId();
}
export function generateToolCallId() {
    return generateId();
}
export function generateActivityId() {
    return generateId();
}
export function generateTaskId() {
    return generateId();
}
export function generatePlanId() {
    return generateId();
}
export function generateKnowledgeBaseId() {
    return generateId();
}
export function generateDocumentId() {
    return generateId();
}
export function generateChunkId() {
    return generateId();
}
export function generateConnectorId() {
    return generateId();
}
export function generateConnectorInstanceId() {
    return generateId();
}
export function generateTenantId() {
    return generateId();
}
export function generateCredentialId() {
    return generateId();
}
export function generateExecutionContextId() {
    return generateId();
}
export function generateMCPServerId() {
    return generateId();
}
export function generateMCPClientId() {
    return generateId();
}
export function generateMCPSessionId() {
    return generateId();
}
export function generateEnvironmentId() {
    return generateId();
}
export function generateCheckpointId() {
    return generateId();
}
export function generateAdvisoryId() {
    return generateId();
}
export function generateAdvisoryCallId() {
    return generateId();
}
export function generateAuditEventId() {
    return generateId();
}
export function generateMemoryId() {
    return generateId();
}
export function generatePluginId() {
    return generateId();
}
export function generateSandboxId() {
    return generateId();
}
export function generateWorkspaceId() {
    return generateId();
}
export function generateSubSessionId() {
    return generateId();
}
export function generateSummaryId() {
    return generateId();
}
export function generateHandoffId() {
    return generateId();
}
export function generateDeliverableId() {
    return generateId();
}
/**
 * The id of a scheduled job, for a host that stores schedules (the CLI's
 * `NAMZU_HOME/schedule/`). A plain UUIDv7 string: jobs are the host's records,
 * not a kernel entity, so there is no branded kind for them.
 */
export function generateScheduleJobId() {
    return uuidv7();
}
/** The id of one run of a scheduled job. See {@link generateScheduleJobId}. */
export function generateScheduleRunId() {
    return uuidv7();
}
const ENTITY_KINDS = new Set([
    'turn',
    'record',
    'message',
    'session',
    'goal',
    'toolCall',
    'activity',
    'task',
    'plan',
    'knowledgeBase',
    'document',
    'chunk',
    'connector',
    'connectorInstance',
    'tenant',
    'credential',
    'executionContext',
    'mcpServer',
    'mcpClient',
    'mcpSession',
    'environment',
    'checkpoint',
    'lock',
    'advisory',
    'advisoryCall',
    'memory',
    'plugin',
    'sandbox',
    'auditEvent',
    'user',
    'agent',
    'memoryStoreRef',
    'vaultRef',
    'knowledgeBaseRef',
    'project',
    'topic',
    'subSession',
    'handoff',
    'workspace',
    'summary',
    'deliverable',
]);
const ID_PATTERN = entityIdPattern();
/**
 * Checks an id without throwing or rewriting it. UUIDs identify opaque
 * entities; the kind comes from the caller's field or collection.
 * This validates spelling, not existence, ownership, or access permission.
 */
export function isEntityId(value, kind) {
    if (typeof value !== 'string')
        return false;
    return ENTITY_KINDS.has(kind) && ID_PATTERN.test(value);
}
function parseId(raw, kind, typeName) {
    if (!isEntityId(raw, kind)) {
        throw new Error(`Invalid ${typeName}: expected a UUID, got ${JSON.stringify(raw)}`);
    }
    return raw;
}
/** @deprecated Use the `as*Id` constructor of the same type; this family throws a plain Error and is removed in the next major. */
export function parseProjectId(raw) {
    return parseId(raw, 'project', 'ProjectId');
}
/** @deprecated Use the `as*Id` constructor of the same type; this family throws a plain Error and is removed in the next major. */
export function parseTurnId(raw) {
    return parseId(raw, 'turn', 'TurnId');
}
/** @deprecated Use the `as*Id` constructor of the same type; this family throws a plain Error and is removed in the next major. */
export function parseConnectorInstanceId(raw) {
    return parseId(raw, 'connectorInstance', 'ConnectorInstanceId');
}
/** @deprecated Use the `as*Id` constructor of the same type; this family throws a plain Error and is removed in the next major. */
export function parsePluginId(raw) {
    return parseId(raw, 'plugin', 'PluginId');
}
/** @deprecated Use the `as*Id` constructor of the same type; this family throws a plain Error and is removed in the next major. */
export function parseSandboxId(raw) {
    return parseId(raw, 'sandbox', 'SandboxId');
}
// Brands do not validate JSON, JavaScript callers, or type assertions.
// Storage boundaries must check again before using an id as a path segment.
/** A value that cannot represent an entity id because it is not a UUID. */
export class InvalidIdError extends Error {
    value;
    expectedKind;
    constructor(value, 
    /** The typed field or collection that required an identity. */
    expectedKind) {
        super(`Invalid ${expectedKind} id: ${JSON.stringify(value)} must be a UUID. Prefixed IDs are not supported. Use the matching generate*Id() factory to mint an id.`);
        this.value = value;
        this.expectedKind = expectedKind;
        this.name = 'InvalidIdError';
    }
}
function makeIdParser(kind) {
    return (value) => {
        if (!isEntityId(value, kind))
            throw new InvalidIdError(value, kind);
        return value;
    };
}
export const asTurnId = makeIdParser('turn');
export const asRecordId = makeIdParser('record');
export const asMessageId = makeIdParser('message');
export const asSessionId = makeIdParser('session');
export const asGoalId = makeIdParser('goal');
export const asToolCallId = makeIdParser('toolCall');
export const asActivityId = makeIdParser('activity');
export const asTaskId = makeIdParser('task');
export const asPlanId = makeIdParser('plan');
export const asKnowledgeBaseId = makeIdParser('knowledgeBase');
export const asDocumentId = makeIdParser('document');
export const asChunkId = makeIdParser('chunk');
export const asConnectorId = makeIdParser('connector');
export const asConnectorInstanceId = makeIdParser('connectorInstance');
export const asTenantId = makeIdParser('tenant');
export const asCredentialId = makeIdParser('credential');
export const asExecutionContextId = makeIdParser('executionContext');
export const asMCPServerId = makeIdParser('mcpServer');
export const asMCPClientId = makeIdParser('mcpClient');
export const asMCPSessionId = makeIdParser('mcpSession');
export const asEnvironmentId = makeIdParser('environment');
export const asCheckpointId = makeIdParser('checkpoint');
export const asLockId = makeIdParser('lock');
export const asAdvisoryId = makeIdParser('advisory');
export const asAdvisoryCallId = makeIdParser('advisoryCall');
export const asMemoryId = makeIdParser('memory');
export const asPluginId = makeIdParser('plugin');
export const asSandboxId = makeIdParser('sandbox');
export const asAuditEventId = makeIdParser('auditEvent');
export const asUserId = makeIdParser('user');
/**
 * @deprecated Agents are named by their registry keys, which have no entity-id
 * spelling contract. Use the registry key as a string. See {@link AgentId}.
 * Removal is a later major.
 */
export const asAgentId = makeIdParser('agent');
export const asMemoryStoreRef = makeIdParser('memoryStoreRef');
export const asVaultRef = makeIdParser('vaultRef');
export const asKnowledgeBaseRef = makeIdParser('knowledgeBaseRef');
export const asProjectId = makeIdParser('project');
export const asTopicId = makeIdParser('topic');
export const asSubSessionId = makeIdParser('subSession');
export const asHandoffId = makeIdParser('handoff');
export const asWorkspaceId = makeIdParser('workspace');
export const asSummaryId = makeIdParser('summary');
export const asDeliverableId = makeIdParser('deliverable');
// No asThreadId: the ambiguous thd_ container prefix remains retired.
// `ToolUseId` is a bare `string` — it comes from a provider, which chooses
// its own shape, so there is no prefix to check and a constructor here would
// be a check that cannot fail.
