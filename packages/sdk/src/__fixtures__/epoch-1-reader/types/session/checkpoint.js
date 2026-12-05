import { z } from 'zod';
import { isEntityId } from '../../utils/id.js';
/** Version of the checkpoint document. An older or unknown version is refused, never migrated. */
export const CHECKPOINT_DOCUMENT_VERSION = 1;
const count = z.number().int().nonnegative().safe();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const iso = z.string().datetime({ offset: false });
/** Annotated with the id's own alias, so declarations name it rather than expanding its brand. */
function id(kind) {
    return z.custom((value) => isEntityId(value, kind), {
        message: `expected a ${kind} id (UUID)`,
    });
}
export const TokenUsageSchema = z
    .object({
    promptTokens: count,
    completionTokens: count,
    totalTokens: count,
    cachedTokens: count,
    cacheWriteTokens: count,
    reasoningTokens: count.optional(),
    cacheTtlMs: count.optional(),
    cacheWriteTtlTokens: z
        .object({ fiveMin: count.optional(), oneHour: count.optional() })
        .strict()
        .optional(),
})
    .strict();
export const CostInfoSchema = z
    .object({
    inputCostPer1M: z.number().nonnegative().optional(),
    outputCostPer1M: z.number().nonnegative().optional(),
    totalCost: z.number().nonnegative(),
    cacheDiscount: z.number(),
    unpricedTokens: count,
})
    .strict();
export const TurnBudgetBindingSchema = z
    .object({
    rootSessionId: id('session'),
    rootTurnId: id('turn'),
    accountId: z.string().min(1),
})
    .strict();
export const CheckpointSchema = z
    .object({
    v: z.literal(CHECKPOINT_DOCUMENT_VERSION),
    kind: z.literal('checkpoint'),
    checkpointId: id('checkpoint'),
    sessionId: id('session'),
    turnId: id('turn'),
    iteration: count,
    throughSeq: count.positive(),
    throughSha256: sha256,
    tokenUsage: TokenUsageSchema,
    costInfo: CostInfoSchema,
    budget: z
        .object({ binding: TurnBudgetBindingSchema.optional(), accountId: z.string().min(1) })
        .strict()
        .optional(),
    guards: z.object({ iteration: count, elapsedMs: count }).strict(),
    review: z
        .object({
        structuredAttempts: count,
        answerAttempts: count,
        nativeStructuredAttempts: count,
        toolStructuredAttempts: count.optional(),
    })
        .strict(),
    latestUserMessageId: id('message').optional(),
    // Each has its own validator where it is restored; the document only
    // requires an object.
    workingState: z.custom(isPlainObject).optional(),
    trace: z.custom(isPlainObject).optional(),
    turnCreatedAt: iso,
    createdAt: iso,
})
    .strict();
function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Raised for a checkpoint document written by another version or another shape. */
export class CheckpointDocumentError extends Error {
    name = 'CheckpointDocumentError';
}
/**
 * Parse a checkpoint document. A document from the run-era layout
 * (`kind: 'run-checkpoint'`) or any other version is refused by name.
 */
export function parseCheckpoint(value) {
    if (isPlainObject(value)) {
        const record = value;
        if (record.kind !== undefined && record.kind !== 'checkpoint') {
            throw new CheckpointDocumentError(`Not a session checkpoint: kind ${JSON.stringify(record.kind)}. Checkpoints from earlier releases are not read.`);
        }
        if (record.v !== CHECKPOINT_DOCUMENT_VERSION) {
            throw new CheckpointDocumentError(`Unsupported checkpoint version ${JSON.stringify(record.v)}; this release reads version ${CHECKPOINT_DOCUMENT_VERSION}.`);
        }
    }
    const parsed = CheckpointSchema.safeParse(value);
    if (!parsed.success) {
        throw new CheckpointDocumentError(`Invalid checkpoint document: ${parsed.error.message}`);
    }
    return parsed.data;
}
