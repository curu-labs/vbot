import type { SliceCreator, UiSlice } from './types';
import { DEFAULT_MAX_THINKING_TOKENS, createSessionState, selectEffectivePermissionMode } from './helpers';
import { postMessage } from '../../bridge';
import { fetchWorkspaceEntries } from '../../hostQueries';
import { createReviewSelectionSnapshot, createReviewSourceSnapshot, formatReviewDraftComments,
    getReviewDraftScope, getReviewViewerScope, sameReviewDraftScope, selectCurrentReviewDraftComments } from '../../utils/reviewDraftScope';

export const createUiSlice: SliceCreator<UiSlice> = (set, get) => ({
    setPlanMode: (enabled) => {
        // Legacy adapter: delegate to setPermissionMode to avoid dual code paths.
        // setPlanMode(true) → setPermissionMode('plan')
        // setPlanMode(false) → setPermissionMode('default')
        get().setPermissionMode(enabled ? 'plan' : 'default');
    },

    // 权限模式只体现在 Composer 的配色上（#composer[data-mode]），不往消息流里
    // 插系统行、不弹 toast：插行会截断流式回复，连续切换还会刷屏。
    // 会话级：有当前会话时写进该会话的 SessionState；尚无会话（预会话期）时暂存在
    // AppState.permissionMode，会话建立后由 migratePreSessionState 迁入。
    setPermissionMode: (mode) => {
        const state = get();
        const sessionId = state.currentSessionId;
        if (selectEffectivePermissionMode(state) !== mode || state.planMode !== (mode === 'plan')) {
            if (sessionId) {
                const sessionStates = new Map(state.sessionStates);
                const sessionState = sessionStates.get(sessionId) ?? createSessionState(sessionId);
                sessionStates.set(sessionId, { ...sessionState, permissionMode: mode });
                set({ sessionStates, planMode: mode === 'plan' });
            } else {
                set({ permissionMode: mode, planMode: mode === 'plan' });
            }
        }
        postMessage({ type: 'setPermissionMode', mode, ...(sessionId ? { sessionId } : {}) });
    },

    // 宿主/agent 发起的切换（vcoder.permissionMode、settings.json、Enter/ExitPlanMode）。
    // 用户主动切换后 host 的回声在这里被同模式守卫拦截；不回传 postMessage，避免循环。
    // sessionId 缺省时作用于当前会话；后台会话的回声只改它自己的 SessionState，不碰顶层 planMode。
    setPermissionModeFromSystem: (mode, sessionId) => {
        const state = get();
        const targetId = sessionId ?? state.currentSessionId;
        if (targetId) {
            const sessionState = state.sessionStates.get(targetId) ?? createSessionState(targetId);
            const fromMode = sessionState.permissionMode ?? state.permissionMode ?? state.defaultPermissionMode;
            const isCurrent = targetId === state.currentSessionId;
            if (fromMode === mode && (!isCurrent || state.planMode === (mode === 'plan'))) return;
            const sessionStates = new Map(state.sessionStates);
            sessionStates.set(targetId, { ...sessionState, permissionMode: mode });
            set({
                sessionStates,
                ...(isCurrent
                    ? { planMode: mode === 'plan', systemModeChange: { fromMode, toMode: mode, id: Date.now() } }
                    : {}),
            });
            return;
        }
        const fromMode = state.permissionMode ?? state.defaultPermissionMode;
        if (fromMode === mode) return;
        set({
            permissionMode: mode,
            planMode: mode === 'plan',
            systemModeChange: { fromMode, toMode: mode, id: Date.now() },
        });
    },

    setThinkingEnabled: (enabled) => {
        set({ thinkingEnabled: enabled });
        postMessage({
            type: 'setThinking',
            enabled,
            maxThinkingTokens: enabled ? DEFAULT_MAX_THINKING_TOKENS : 0,
        });
    },

    setEffort: (effort) => {
        set({ effort });
        postMessage({ type: 'setEffort', effort });
    },

    setModel: (model) => {
        set({ model });
        postMessage({ type: 'setModel', model });
    },

    // Every terminal path already clears loading. Tie compaction cleanup to
    // the same transition so success, recoverable errors, legacy `complete`,
    // and host failures cannot leave the UI locked.
    setLoading: (isLoading) => set((state) => ({
        isLoading,
        isCompacting: isLoading ? state.isCompacting : false,
    })),
    setCompacting: (isCompacting) => set({ isCompacting }),
    setStopping: (isStopping) => set({ isStopping }),

    setError: (error) => set({ error }),

    setWorkspaceEntries: (entries) => set({
        workspaceEntries: entries,
        workspaceEntriesLoading: false,
        workspaceEntriesLoaded: true,
    }),

    requestWorkspaceEntries: () => {
        const { workspaceEntriesLoading, workspaceEntriesLoaded } = get();
        if (workspaceEntriesLoading || workspaceEntriesLoaded) return;
        set({ workspaceEntriesLoading: true });
        fetchWorkspaceEntries(() => get());
    },

    failWorkspaceEntriesRequest: () => {
        if (!get().workspaceEntriesLoading) return;
        set({ workspaceEntriesLoading: false });
    },

    setUiLanguage: (uiLanguage, source = 'user') => {
        set({ uiLanguage });
        if (source === 'user') {
            postMessage({ type: 'setUiLanguage', uiLanguage });
        }
    },

    setExperimentalAgentTeams: (enabled) => {
        set({ experimentalAgentTeams: enabled });
    },

    setMcSelectedRunId: (id) => {
        set({ mcSelectedRunId: id });
    },

    setEditorContext: (ctx) => {
        set({ editorContext: ctx });
    },

    setMgmtOpen: (open) => set(open
        ? { mgmtOpen: true, sessionHistoryOpen: false, teamsOpen: false, usageOpen: false }
        : { mgmtOpen: false }),
    setMgmtTab: (tab) => set({ mgmtTab: tab }),
    setGeneralSettings: (generalSettings) => set({ generalSettings }),
    setSessionHistoryOpen: (open) => set(open
        ? { sessionHistoryOpen: true, mgmtOpen: false, teamsOpen: false, usageOpen: false }
        : { sessionHistoryOpen: false }),
    setTeamsOpen: (open) => set(open
        ? { teamsOpen: true, mgmtOpen: false, sessionHistoryOpen: false, usageOpen: false }
        : { teamsOpen: false }),
    setProviderCatalog: (catalog) => set({ providerCatalog: catalog }),
    setEcosystemData: (data) => set(data?.cliPlugins ? { ecosystemData: data, cliPlugins: data.cliPlugins } : { ecosystemData: data }),
    setCliPlugins: (data) => set({ cliPlugins: data }),
    setCliPluginBusy: (request) => set({ cliPluginBusy: request }),
    setCliPluginResult: (result) => set({ cliPluginResult: result, cliPluginBusy: null }),

    setActiveFileIncluded: (included) => set({ activeFileIncluded: included }),

    setComposerPrefill: (prefill) => set({ composerPrefill: prefill }),

    appendToComposerDraft: (text, autoSend = false) => {
        const snippet = text.trim();
        if (!snippet) return;
        const state = get();
        const existingDraft = state.currentSessionId
            ? state.sessionStates.get(state.currentSessionId)?.composerDraft?.text ?? ''
            : state.preSessionDraft.text;
        const nextText = !autoSend && existingDraft.trimEnd()
            ? `${existingDraft.trimEnd()}\n\n${snippet}`
            : snippet;
        if (!autoSend) {
            state.updateComposerDraft(state.currentSessionId, { text: nextText });
        }
        set({
            composerPrefill: { text: nextText, autoSend, requestId: Date.now() },
        });
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(
                new CustomEvent('vcoder:insertText', {
                    detail: { text: snippet, autoSend, syncedToStore: true },
                }),
            );
        }
    },

    setUsageOpen: (open) => set(open
        ? { usageOpen: true, mgmtOpen: false, sessionHistoryOpen: false, teamsOpen: false }
        : { usageOpen: false }),
    setViewer: (viewer) => {
        if (viewer) getReviewViewerScope(viewer, get());
        set({ viewer });
    },
    setChangeLedger: (sessionId, entries) => {
        if (!sessionId) return;
        set((state) => ({
            changeLedgerBySession: {
                ...state.changeLedgerBySession,
                [sessionId]: entries,
            },
        }));
    },
    setDesktopWorkspaceState: (desktopWorkspaceState) => set({ desktopWorkspaceState }),
    addReviewDraftComment: (comment) => {
        const state = get();
        const scope = comment.scope ?? getReviewDraftScope(state);
        const viewer = state.viewer?.path === comment.path
            && sameReviewDraftScope(getReviewViewerScope(state.viewer, state), scope) ? state.viewer : null;
        const source = comment.source ?? (viewer
            ? createReviewSourceSnapshot(viewer)
            : createReviewSelectionSnapshot(comment.path, comment.snippet));
        const entry = {
            ...comment,
            scope: { ...scope },
            source: { ...source },
            lineRange: [...comment.lineRange] as [number, number],
            id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            createdAt: Date.now(),
        };
        set({ reviewDraftComments: [...state.reviewDraftComments, entry] });
        return entry.id;
    },
    removeReviewDraftComment: (id) => {
        set((state) => ({
            reviewDraftComments: state.reviewDraftComments.filter(c =>
                c.id !== id || !sameReviewDraftScope(c.scope, getReviewDraftScope(state))),
        }));
    },
    clearReviewDraftComments: () => set((state) => ({
        reviewDraftComments: state.reviewDraftComments.filter(c => !sameReviewDraftScope(c.scope, getReviewDraftScope(state))),
    })),
    submitReviewDraftComments: (autoSend = false, ids) => {
        const state = get();
        const comments = selectCurrentReviewDraftComments(state).filter(c => !ids || ids.includes(c.id));
        if (comments.length === 0) return;
        // Keep the originals until Composer claims this handoff. Switching scope,
        // closing the viewer, or replacing an unconsumed prefill cannot lose them.
        set({ composerPrefill: {
            text: formatReviewDraftComments(comments),
            autoSend,
            requestId: Math.max(Date.now(), (state.composerPrefill?.requestId ?? 0) + 1),
            reviewScope: getReviewDraftScope(state),
            reviewCommentIds: comments.map(c => c.id),
        } });
    },
    consumeReviewDraftPrefill: (requestId) => {
        const state = get();
        const prefill = state.composerPrefill;
        if (!prefill?.reviewScope || prefill.requestId !== requestId) return null;
        if (!sameReviewDraftScope(prefill.reviewScope, getReviewDraftScope(state))) {
            set({ composerPrefill: null });
            return null;
        }
        const ids = new Set(prefill.reviewCommentIds ?? []);
        const comments = selectCurrentReviewDraftComments(state).filter(c => ids.has(c.id));
        if (comments.length === 0) {
            set({ composerPrefill: null });
            return null;
        }
        const draft = state.currentSessionId
            ? state.sessionStates.get(state.currentSessionId)?.composerDraft
            : state.preSessionDraft;
        const existing = draft?.text.trimEnd() ?? '';
        const text = `${existing ? `${existing}\n\n` : ''}${formatReviewDraftComments(comments)}`;
        // An explicit review action must not send an unrelated existing draft or
        // attach unrelated files. Stage both for user confirmation in that case.
        const autoSend = prefill.autoSend === true && !existing && !draft?.attachments.length
            && !state.isCompacting && !state.editSubmitting && !state.isStopping;
        state.updateComposerDraft(state.currentSessionId, { text });
        const consumedIds = new Set(comments.map(c => c.id));
        set((latest) => ({
            composerPrefill: latest.composerPrefill?.requestId === requestId ? null : latest.composerPrefill,
            reviewDraftComments: latest.reviewDraftComments.filter(c => !consumedIds.has(c.id)),
        }));
        return { ...prefill, text, autoSend };
    },
    setAuditStats: (stats) => set({ auditStats: stats }),
    setAgentDefinitions: (definitions) => set({ agentDefinitions: definitions }),

    setFastMode: (enabled) => {
        set({ fastModeEnabled: enabled });
        postMessage({ type: 'setFastMode', enabled });
    },
});
