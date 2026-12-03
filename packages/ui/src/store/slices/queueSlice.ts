import type { QueueSlice, SliceCreator } from './types';
import type { QueueItemView } from '@vcoder/shared';
import { postMessage } from '../../bridge';

/**
 * Message queue view. The host (server) owns the queue: this slice only
 * mirrors the latest `queue_changed` snapshot of each session instance and sends
 * commands. It never mutates the list locally, so what the user sees is
 * always what the host will deliver.
 */
const snapshots = new Map<string, { generation: number; revision: number; items: QueueItemView[] }>();

/** Last known queue rows of a session (empty when none was ever pushed). */
export function getQueueItems(sessionId: string): QueueItemView[] {
    return snapshots.get(sessionId)?.items ?? [];
}

export const createQueueSlice: SliceCreator<QueueSlice> = (set, get) => ({
    applyQueueSnapshot: (sessionId, revision, items, generation = 0) => {
        const known = snapshots.get(sessionId);
        if (known) {
            // A replaced session instance (resume / restart) owns a fresh queue
            // whose revision starts over: its generation outranks any revision.
            if (generation < known.generation) return;
            // Within one instance revisions only grow; older or repeated is stale.
            if (generation === known.generation && revision <= known.revision) return;
        }
        snapshots.set(sessionId, { generation, revision, items });
        if (sessionId === get().currentSessionId) set({ queuedMessages: items });
    },

    removeQueuedMessage: (id) => {
        postMessage({ type: 'queueRemove', id, sessionId: get().currentSessionId ?? undefined });
    },

    steerQueuedMessage: (id) => {
        postMessage({ type: 'queueSteer', id, sessionId: get().currentSessionId ?? undefined });
    },

    updateQueuedMessage: (id, content) => {
        postMessage({ type: 'queueUpdate', id, content, sessionId: get().currentSessionId ?? undefined });
    },

    moveQueuedMessage: (id, beforeId) => {
        postMessage({ type: 'queueReorder', id, beforeId, sessionId: get().currentSessionId ?? undefined });
    },

    clearQueue: () => {
        postMessage({ type: 'queueClear', sessionId: get().currentSessionId ?? undefined });
    },
});
