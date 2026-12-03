/**
 * Newest session-instance generation seen per session id (runtime event
 * envelope v2 extension).
 *
 * A session id can be reused by a replacement instance (resume, restart). A
 * host that implements generations stamps every event it sends, so:
 *  - an event older than the newest generation seen for its session comes
 *    from a replaced instance → dropped;
 *  - an event without a generation, for a session already seen with one,
 *    is not trusted as "current" → dropped;
 *  - an event without a generation for a session never seen with one comes
 *    from a host that predates the field → accepted (explicit legacy path).
 */

export type GenerationVerdict =
    /** Same instance as before, or a legacy host. */
    | { kind: 'accept' }
    /** A newer instance replaced `previous` (undefined: first generation seen). */
    | { kind: 'advance'; previous: number | undefined }
    | { kind: 'drop'; reason: 'stale' | 'missing' };

const MAX_TRACKED_SESSIONS = 500;
const latest = new Map<string, number>();

export function admitEventGeneration(sessionId: string, generation: number | undefined): GenerationVerdict {
    const known = latest.get(sessionId);
    if (generation === undefined) {
        return known === undefined ? { kind: 'accept' } : { kind: 'drop', reason: 'missing' };
    }
    if (known !== undefined && generation < known) return { kind: 'drop', reason: 'stale' };
    if (known === generation) return { kind: 'accept' };
    latest.delete(sessionId);
    latest.set(sessionId, generation);
    if (latest.size > MAX_TRACKED_SESSIONS) {
        const oldest = latest.keys().next().value;
        if (oldest !== undefined) latest.delete(oldest);
    }
    return { kind: 'advance', previous: known };
}

export function latestEventGeneration(sessionId: string): number | undefined {
    return latest.get(sessionId);
}

export function forgetSessionGeneration(sessionId: string): void {
    latest.delete(sessionId);
}

export function resetSessionGenerations(): void {
    latest.clear();
}
