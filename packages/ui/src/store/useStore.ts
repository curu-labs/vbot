import { create } from './createStore';
import type { AppState, UiLanguage } from '../types';
import type { EffortLevel } from '@vcoder/shared';
import { loadPersistedState, savePersistedState } from '../utils/persist';
import { getHostInitialModel, getHostInitialUiLanguage } from '../utils/hostGlobals';
import type { AppStore } from './slices';
import {
    createMessagesSlice,
    createSessionsSlice,
    createUiSlice,
    createHistorySlice,
    createPermissionRulesSlice,
    createUpdateSlice,
    createMetricsSlice,
    createPluginRegistrySlice,
    createQueueSlice,
    flushTextBuffer as _flushTextBuffer,
    cleanupTextBuffer as _cleanupTextBuffer,
    cleanupAllTextBuffers as _cleanupAllTextBuffers,
    flushThoughtBuffer as _flushThoughtBuffer,
} from './slices';

export { _flushTextBuffer as flushTextBuffer, _cleanupTextBuffer as cleanupTextBuffer, _cleanupAllTextBuffers as cleanupAllTextBuffers, _flushThoughtBuffer as flushThoughtBuffer };

const persisted = loadPersistedState();

function isUiLanguage(value: unknown): value is UiLanguage {
    return value === 'auto' || value === 'en-US' || value === 'zh-CN';
}

function isBoolean(value: unknown): value is boolean {
    return value === true || value === false;
}

function isEffortLevel(value: unknown): value is EffortLevel {
    return value === 'low' || value === 'medium' || value === 'high'
        || value === 'xhigh' || value === 'max' || value === 'auto';
}


function getInitialUiLanguage(): UiLanguage {
    if (isUiLanguage(persisted.uiLanguage)) return persisted.uiLanguage;
    return getHostInitialUiLanguage() ?? 'auto';
}

function getInitialModel(): string | null {
    if (typeof persisted.model === 'string' && persisted.model.trim()) return persisted.model;
    return getHostInitialModel() ?? null;
}

const initialState: AppState = {
    sessions: [],
    currentSessionId: null,
    sessionStates: new Map(),
    preSessionDraft: { text: '', attachments: [] },
    messages: [],
    tasks: [],
    subagentRuns: [],
    pendingFileChanges: [],
    reviewStatsBySession: {},
    changeLedgerBySession: {},
    desktopWorkspaceState: null,
    reviewDraftComments: [],
    planMode: false,
    permissionMode: null,
    bypassPermissionsAvailable: true,
    defaultPermissionMode: 'default',
    systemModeChange: null,
    thinkingEnabled: false,
    effort: 'auto',
    model: null,
    isLoading: false,
    isCompacting: false,
    isStopping: false,
    error: null,
    workspaceEntries: [],
    workspaceEntriesLoading: false,
    workspaceEntriesLoaded: false,
    uiLanguage: 'auto',
    sessionStatus: 'idle',
    sessionCompleteReason: undefined,
    sessionCompleteMessage: undefined,
    lastActivityTime: Date.now(),
    historySessions: [],
    historyScope: 'current',
    historyRequestId: null,
    historyHasMore: false,
    historyNextOffset: 0,
    historyLoadingMore: false,
    pinnedSessionIds: [],
    viewMode: 'live',
    previousLiveSessionId: null,
    permissionRules: [],
    experimentalAgentTeams: false,
    activeTeams: new Map(),
    pendingApprovals: [],
    queuedMessages: [],
    mcSelectedRunId: null,
    editorContext: null,
    persistentSessions: new Map(),
    idleRemainingMs: null,
    _idleCountdownInterval: null,
    backgroundCompletions: new Map(),
    slashCommands: [],
    skillItems: [],
    contextDetail: null,
    costDetail: null,
    currentSessionMetrics: null,
    dailySummary: null,
    metricsLoading: false,
    mgmtOpen: false,
    mgmtTab: 'providers',
    generalSettings: null,
    sessionHistoryOpen: false,
    teamsOpen: false,
    providerCatalog: null,
    ecosystemData: null,
    cliPlugins: null,
    cliPluginBusy: null,
    cliPluginResult: null,
    activeFileIncluded: true,
    composerPrefill: null,
    usageOpen: false,
    viewer: null,
    auditStats: null,
    agentDefinitions: [],
    fastModeEnabled: false,
    currentWorktree: null,
    editingMessageId: null,
    editingSessionId: null,
    editRequestId: null,
    editDraft: null,
    editSubmitting: false,
    lastEditedTurn: null,
    rewindPreview: null,
};

const restoredState: AppState = {
    ...initialState,
    model: getInitialModel(),
    planMode: false,           // 始终以 default 模式启动，不恢复上次的模式
    permissionMode: null,      // 不恢复上次的模式；未显式选择时跟随 defaultPermissionMode
    thinkingEnabled: isBoolean(persisted.thinkingEnabled) ? persisted.thinkingEnabled : initialState.thinkingEnabled,
    effort: isEffortLevel(persisted.effort) ? persisted.effort : initialState.effort,
    currentSessionId: persisted.currentSessionId ?? initialState.currentSessionId,
    uiLanguage: getInitialUiLanguage(),
    experimentalAgentTeams: isBoolean(persisted.experimentalAgentTeams) ? persisted.experimentalAgentTeams : false,
    pinnedSessionIds: Array.isArray(persisted.pinnedSessionIds)
        ? persisted.pinnedSessionIds.filter((id): id is string => typeof id === 'string')
        : [],
};

export const useStore = create<AppStore>((set, get) => ({
    ...restoredState,
    ...createMessagesSlice(set, get),
    ...createSessionsSlice(set, get),
    ...createUiSlice(set, get),
    ...createHistorySlice(set, get),
    ...createPermissionRulesSlice(set, get),
    ...createUpdateSlice(set, get),
    ...createMetricsSlice(set, get),
    ...createPluginRegistrySlice(set, get),
    ...createQueueSlice(set, get),
}));

let prevPersistedFields = {
    model: restoredState.model,
    planMode: restoredState.planMode,
    thinkingEnabled: restoredState.thinkingEnabled,
    effort: restoredState.effort,
    currentSessionId: restoredState.currentSessionId,
    uiLanguage: restoredState.uiLanguage,
    experimentalAgentTeams: restoredState.experimentalAgentTeams,
    pinnedSessionIds: restoredState.pinnedSessionIds,
};

useStore.subscribe(() => {
    const state = useStore.getState();
    if (
        state.model !== prevPersistedFields.model ||
        state.planMode !== prevPersistedFields.planMode ||
        state.thinkingEnabled !== prevPersistedFields.thinkingEnabled ||
        state.effort !== prevPersistedFields.effort ||
        state.currentSessionId !== prevPersistedFields.currentSessionId ||
        state.uiLanguage !== prevPersistedFields.uiLanguage ||
        state.experimentalAgentTeams !== prevPersistedFields.experimentalAgentTeams ||
        state.pinnedSessionIds !== prevPersistedFields.pinnedSessionIds
    ) {
        prevPersistedFields = {
            model: state.model,
            planMode: state.planMode,
            thinkingEnabled: state.thinkingEnabled,
            effort: state.effort,
            currentSessionId: state.currentSessionId,
            uiLanguage: state.uiLanguage,
            experimentalAgentTeams: state.experimentalAgentTeams,
            pinnedSessionIds: state.pinnedSessionIds,
        };
        savePersistedState(prevPersistedFields);
    }
});
