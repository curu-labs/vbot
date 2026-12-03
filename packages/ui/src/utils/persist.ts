/**
 * State Persistence Utilities
 * Persists selected UI state to VSCode webview state
 */

import { getState, setState } from '../bridge';

import type { EffortLevel, PermissionMode } from '@vcoder/shared';

// Keys to persist
export type PersistedState = {
    model?: string | null;
    planMode?: boolean;
    permissionMode?: PermissionMode;
    thinkingEnabled?: boolean;
    effort?: EffortLevel;
    currentSessionId?: string | null;
    uiLanguage?: string;
    inputDraft?: string;
    experimentalAgentTeams?: boolean;
    sidebarCollapsed?: boolean;
    pinnedSessionIds?: string[];
};

const PERSIST_KEY = 'vcoder-ui-state';

/**
 * Load persisted state from VSCode
 */
export function loadPersistedState(): PersistedState {
    try {
        const stored = getState<{ [PERSIST_KEY]: PersistedState }>();
        return stored?.[PERSIST_KEY] ?? {};
    } catch {
        /* expected: getState may fail if WebView state API is unavailable */
        return {};
    }
}

/**
 * Save state to VSCode
 */
export function savePersistedState(state: PersistedState): void {
    try {
        const current = getState<Record<string, unknown>>() ?? {};
        const existing = { ...((current[PERSIST_KEY] as PersistedState) ?? {}) } as PersistedState & Record<string, unknown>;
        delete existing.modelAlias;
        delete existing.modelMapping;
        setState({
            ...current,
            [PERSIST_KEY]: {
                ...existing,
                ...state,
            },
        });
    } catch (err) {
        console.warn('[VCoder UI] Failed to persist state:', err);
    }
}

/**
 * Clear persisted state
 */
export function clearPersistedState(): void {
    try {
        const current = getState<Record<string, unknown>>() ?? {};
        delete current[PERSIST_KEY];
        setState(current);
    } catch {
        /* expected: state API may be unavailable during cleanup */
    }
}
