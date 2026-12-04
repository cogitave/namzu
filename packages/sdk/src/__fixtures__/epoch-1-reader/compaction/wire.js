import { WorkingStateManager } from './manager.js';
export function snapshotWorkingState(manager) {
    const state = manager.getState();
    return {
        task: state.task,
        plan: [...state.plan],
        pins: [...(state.pins?.values() ?? [])],
        files: [...state.files.values()],
        decisions: [...state.decisions],
        failures: [...state.failures],
        discoveries: [...state.discoveries],
        environment: [...state.environment],
        toolResults: [...state.toolResults],
        userRequirements: [...state.userRequirements],
        assistantNotes: [...state.assistantNotes],
        evicted: { ...state.evicted },
        ...(state.restorable
            ? {
                restorable: {
                    skills: state.restorable.skills.map((skill) => ({ ...skill })),
                    files: state.restorable.files.map((file) => ({ ...file })),
                    ...(state.restorable.commands ? { commands: [...state.restorable.commands] } : {}),
                },
            }
            : {}),
    };
}
/**
 * Rebuild a manager from a snapshot.
 *
 * Restores the state DIRECTLY rather than replaying the extractors over
 * the restored messages. Re-extraction would be both lossy — the messages
 * the first pass compacted away are gone, so there is nothing left to
 * extract them from — and non-idempotent, producing a state that differs
 * from the one that was summarized.
 */
export function restoreWorkingState(snapshot, config) {
    const manager = new WorkingStateManager(config);
    const state = {
        task: snapshot.task,
        plan: [...snapshot.plan],
        pins: new Map((snapshot.pins ?? []).map((p) => [p.key, p])),
        files: new Map(snapshot.files.map((f) => [f.path, f])),
        decisions: [...snapshot.decisions],
        failures: [...snapshot.failures],
        discoveries: [...snapshot.discoveries],
        environment: [...snapshot.environment],
        toolResults: [...snapshot.toolResults],
        userRequirements: [...snapshot.userRequirements],
        assistantNotes: [...snapshot.assistantNotes],
        evicted: { ...snapshot.evicted },
        ...(snapshot.restorable
            ? {
                restorable: {
                    skills: snapshot.restorable.skills.map((skill) => ({ ...skill })),
                    files: snapshot.restorable.files.map((file) => ({ ...file })),
                    ...(snapshot.restorable.commands
                        ? { commands: [...snapshot.restorable.commands] }
                        : {}),
                },
            }
            : {}),
    };
    manager.replaceState(state);
    return manager;
}
