import type { QueueItemView } from '@vcoder/shared';
import type { AppState, ChatMessage, ComposerDraft, ContentBlock, ToolCall, UiLanguage, SessionStatus, SessionState, PendingApproval, BackgroundCompletion, QueueAttachment, ReviewStats } from '../../types';
import type { Task, PermissionMode, EffortLevel, ErrorUpdate, SubagentRunUpdate, HistorySession, HistoryChatMessage, HistoryTeammateMessage, FileChangeUpdate, SessionCompleteReason, PermissionRule, PersistentSessionInfo, SlashMenuItem, CostDetailUpdate, RuntimeEvent, WorkspaceEntry } from '@vcoder/shared';

export type SetState<T extends object> = (
    partial: Partial<T> | ((state: T) => Partial<T>)
) => void;

export type GetState<T extends object> = () => T;

export interface MessagesSlice {
    addMessage: (message: ChatMessage, sessionId?: string) => void;
    updateMessage: (id: string, updates: Partial<ChatMessage>, sessionId?: string) => void;
    /** Drop a message by id (no-op when absent). */
    removeMessage: (id: string, sessionId?: string) => void;
    appendToLastMessage: (text: string, sessionId?: string) => void;
    setThought: (thought: string, isComplete: boolean, sessionId?: string) => void;
    setThoughtComplete: (sessionId?: string) => void;
    setThoughtMeta: (meta: { seconds?: number; tokens?: string }, sessionId?: string) => void;
    addToolCall: (toolCall: ToolCall, sessionId?: string) => void;
    updateToolCall: (id: string, updates: Partial<ToolCall>, sessionId?: string) => void;
    confirmTool: (toolCallId: string, confirmed: boolean, options?: { remember?: 'session' | 'global'; trustAlways?: boolean; permissionScope?: 'directory'; trust?: import('@vcoder/shared').BashTrustSelection; editedContent?: string }, sessionId?: string) => void;
    answerQuestion: (toolCallId: string, answer: string, sessionId?: string) => void;
    enqueueApproval: (approval: PendingApproval) => void;
    /** Drop the approval for (session, tool call); without a session, every approval with that tool call id. */
    dequeueApproval: (toolCallId: string, sessionId?: string) => void;
}

export interface SessionsSlice {
    setSessions: (sessions: AppState['sessions']) => void;
    setCurrentSession: (sessionId: string | null) => void;
    setTasks: (tasks: Task[], sessionId?: string) => void;
    setSubagentRuns: (runs: SubagentRunUpdate[], sessionId?: string) => void;
    clearPendingFileChanges: () => void;
    setSessionStatus: (status: SessionStatus, sessionId?: string) => void;
    handleSessionComplete: (reason: SessionCompleteReason, message?: string, error?: ErrorUpdate, sessionId?: string) => void;
    updateActivity: (sessionId?: string, markRunning?: boolean) => void;
    getCurrentSessionState: () => SessionState | null;
    getOrCreateSessionState: (sessionId: string) => SessionState;
    updateCurrentSessionState: (updates: Partial<SessionState>) => void;
    updateComposerDraft: (sessionId: string | null, updates: Partial<ComposerDraft>) => void;
    clearComposerDraft: (sessionId: string | null) => void;
    /** 追加附件；带 id 的附件若已存在则跳过 */
    addComposerAttachments: (sessionId: string | null, items: QueueAttachment[]) => void;
    removeComposerAttachment: (sessionId: string | null, attachmentId: string) => void;
    updatePersistentSession: (info: PersistentSessionInfo) => void;
    startIdleCountdown: (remainingMs: number) => void;
    resetIdleCountdown: () => void;
    switchPersistentSession: (sessionId: string) => void;
    addBackgroundCompletion: (completion: BackgroundCompletion) => void;
    markBackgroundCompletionSeen: (sessionId: string) => void;
    clearBackgroundCompletion: (sessionId: string) => void;
    removeSessionState: (sessionId: string) => void;
    setSlashCommands: (commands: Array<string | SlashMenuItem>) => void;
    setSkillItems: (items: SlashMenuItem[]) => void;
    setCostDetail: (costDetail: CostDetailUpdate | null) => void;
    setCurrentWorktree: (wt: { path: string; branch: string; sessionId: string } | null) => void;
    // ── Inline message editing ─────────────────────────────────────────────
    beginEditMessage: (sessionId: string, messageId: string, initialContent: string) => void;
    updateEditDraft: (draft: string) => void;
    cancelEditMessage: () => void;
    setEditSubmitting: (submitting: boolean) => void;
    beginEditSubmission: (sessionId: string, requestId: string) => boolean;
    rejectEditSubmission: (sessionId: string, requestId: string, error: string) => void;
    /** Host 已确认分支落盘：原子替换消息流并切换 live。 */
    applyConversationEdited: (event: import('@vcoder/shared').ConversationEditedEvent) => void;
    markEditGenerationFailed: (event: import('@vcoder/shared').ConversationEditGenerationFailedEvent) => void;
    /** 被移除的后续消息数量（确认对话框用）。 */
    getRemovedCountForEdit: (sessionId: string, targetMessageId: string) => number;
    /**
     * 提交编辑（rpc editHistoryMessage）。宿主拒绝 / 超时 / 参数非法都走 rejectEditSubmission，
     * 受理后由 conversation_edited 事件完成。返回 false 表示未发出（已有提交在途等）。
     */
    submitEdit: (sessionId: string, targetMessageId: string, content: string, rewindMode?: import('../../types').RewindMode, operation?: import('@vcoder/shared').ConversationEditOperation) => boolean;
    regenerateMessage: (sessionId: string, messageId: string) => boolean;
    /** 模型失败后以当前编辑消息为目标重试（复用同一编辑协议）。 */
    retryLastEdit: () => void;
    /** 请求代码回退预览（rpc），结果写入 rewindPreview；signal 用于退出编辑时取消。 */
    requestRewindPreview: (sessionId: string, targetMessageId: string, signal?: AbortSignal) => Promise<void>;
    setRewindPreview: (preview: import('../../types').RewindPreviewData | null) => void;
}

export interface UiSlice {
    setPlanMode: (enabled: boolean) => void;
    setPermissionMode: (mode: PermissionMode) => void;
    setPermissionModeFromSystem: (mode: PermissionMode, sessionId?: string) => void;
    setThinkingEnabled: (enabled: boolean) => void;
    setEffort: (effort: EffortLevel) => void;
    setModel: (model: string | null) => void;
    setLoading: (loading: boolean) => void;
    setCompacting: (compacting: boolean) => void;
    setStopping: (stopping: boolean) => void;
    setError: (error: ErrorUpdate | null) => void;
    setWorkspaceEntries: (entries: WorkspaceEntry[]) => void;
    requestWorkspaceEntries: () => void;
    failWorkspaceEntriesRequest: () => void;
    setUiLanguage: (uiLanguage: UiLanguage, source?: 'user' | 'extension') => void;
    setExperimentalAgentTeams: (enabled: boolean) => void;
    setMcSelectedRunId: (id: string | null) => void;
    setEditorContext: (ctx: import('../../types').EditorContext | null) => void;
    setMgmtOpen: (open: boolean) => void;
    setMgmtTab: (tab: 'general' | 'providers' | 'plugins' | 'mcp' | 'permissions') => void;
    setGeneralSettings: (data: import('@vcoder/shared').GeneralSettingsData | null) => void;
    setSessionHistoryOpen: (open: boolean) => void;
    setTeamsOpen: (open: boolean) => void;
    setProviderCatalog: (catalog: import('../../types').ProviderCatalogMessage['data'] | null) => void;
    setEcosystemData: (data: import('../../types').EcosystemData | null) => void;
    setCliPlugins: (data: import('../../types').CliPluginsSnapshot | null) => void;
    setCliPluginBusy: (request: import('../../types').CliPluginRequest | null) => void;
    setCliPluginResult: (result: { request: import('../../types').CliPluginRequest; ok: boolean; output: string } | null) => void;
    setActiveFileIncluded: (included: boolean) => void;
    setComposerPrefill: (prefill: AppState['composerPrefill']) => void;
    appendToComposerDraft: (text: string, autoSend?: boolean) => void;
    setUsageOpen: (open: boolean) => void;
    setViewer: (viewer: AppState['viewer']) => void;
    setChangeLedger: (sessionId: string | null, entries: import('@vcoder/shared').ChangeLedgerEntry[]) => void;
    setDesktopWorkspaceState: (state: AppState['desktopWorkspaceState']) => void;
    addReviewDraftComment: (comment: import('../../types').ReviewDraftInput) => string;
    removeReviewDraftComment: (id: string) => void;
    clearReviewDraftComments: () => void;
    submitReviewDraftComments: (autoSend?: boolean, ids?: string[]) => void;
    consumeReviewDraftPrefill: (requestId: number) => AppState['composerPrefill'];
    setAuditStats: (stats: AppState['auditStats']) => void;
    setAgentDefinitions: (definitions: AppState['agentDefinitions']) => void;
    setFastMode: (enabled: boolean) => void;
}

export type HistoryMessagesPage = NonNullable<import('../../types').HistoryMessagesMessage['page']>;

export interface HistorySlice {
    setHistorySessions: (sessions: HistorySession[]) => void;
    /** 立即使旧分页失效，并返回新刷新批次标识。 */
    beginHistoryRefresh: (scope?: AppState['historyScope']) => string;
    /** 应用一页历史会话：offset===0 替换，否则按 id 去重追加。 */
    applyHistoryPage: (sessions: HistorySession[], page: NonNullable<import('../../types').HistorySessionsMessage['page']>) => void;
    setHistoryLoadingMore: (loading: boolean) => void;
    loadHistorySession: (sessionId: string, messages: HistoryChatMessage[], teamMessages?: HistoryTeammateMessage[], permissionMode?: PermissionMode, page?: HistoryMessagesPage, replaceLive?: boolean) => void;
    /** 宿主返回的更早一页：前插到该会话（过期 / 错位 / 正在运行的会话一律忽略）。 */
    prependHistoryMessages: (sessionId: string, messages: HistoryChatMessage[], page: HistoryMessagesPage) => void;
    /** 请求当前会话更早一页历史；已在加载、没有更早消息或会话正在运行时返回 false。 */
    loadEarlierHistory: () => boolean;
    exitHistoryMode: () => void;
    /** 从历史只读预览返回此前活跃会话（若原会话不存在则退回空白 live 态）。 */
    returnFromHistoryPreview: () => void;
    /** 行内重命名会话（乐观更新本地历史/活跃列表并同步宿主持久化）。 */
    renameHistorySession: (sessionId: string, title: string) => void;
    /** 置顶 / 取消置顶历史会话。 */
    togglePinSession: (sessionId: string) => void;
}

export interface PermissionRulesSlice {
    setPermissionRules: (rules: PermissionRule[]) => void;
    loadPermissionRules: () => void;
    addPermissionRule: (rule: PermissionRule) => void;
    updatePermissionRule: (ruleId: string, updates: Partial<PermissionRule>) => void;
    deletePermissionRule: (ruleId: string) => void;
    clearPermissionRules: () => void;
}

export interface QueueSlice {
    /** Mirror a host `queue_changed` snapshot; stale revisions are dropped. */
    applyQueueSnapshot: (sessionId: string, revision: number, items: QueueItemView[], generation?: number) => void;
    /** Commands to the host; the list updates when its snapshot arrives. */
    removeQueuedMessage: (id: string) => void;
    steerQueuedMessage: (id: string) => void;
    updateQueuedMessage: (id: string, content: string) => void;
    moveQueuedMessage: (id: string, beforeId?: string) => void;
    clearQueue: () => void;
}

export interface UpdateSlice {
    handleRuntimeEvent: (event: RuntimeEvent) => void;
    setReviewStats: (sessionId: string, stats: ReviewStats) => void;
    reset: () => void;
}

export type { MetricsSlice } from './metricsSlice';
export type { PluginRegistrySlice } from './pluginRegistrySlice';

export type AppStore = AppState & MessagesSlice & SessionsSlice & UiSlice & HistorySlice & PermissionRulesSlice & QueueSlice & UpdateSlice & import('./metricsSlice').MetricsSlice & import('./pluginRegistrySlice').PluginRegistrySlice;

export type SliceCreator<T> = (set: SetState<AppStore>, get: GetState<AppStore>) => T;

export type {
    AppState, ChatMessage, ContentBlock, ToolCall, UiLanguage, SessionStatus, SessionState,
    Task, PermissionMode, RuntimeEvent, ErrorUpdate, SubagentRunUpdate,
    HistorySession, HistoryChatMessage, HistoryTeammateMessage, FileChangeUpdate, SessionCompleteReason, PermissionRule,
    PersistentSessionInfo, PendingApproval, BackgroundCompletion, QueueAttachment,
};
