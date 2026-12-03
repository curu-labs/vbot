/**
 * Webview Types
 *
 * All Host ↔ Webview wire/domain types are canonically defined in `@vcoder/shared`
 * and re-exported here for UI store and component convenience.
 */

import type {
    Session, Task, PermissionMode, EffortLevel, ErrorUpdate, SubagentRunUpdate,
    HistorySession, HistoryChatMessage, HistoryTeammateMessage, FileChangeUpdate,
    SessionCompleteReason, ConfirmationType, PermissionRule, TeamMemberInfo,
    PersistentSessionInfo, ContextDetailUpdate, CostDetailUpdate, SlashMenuItem, WorkspaceEntry,
    PluginRegistryListParams, PluginDownloadProgress, RuntimeEvent, Attachment,
    FileViewerData, ChangeLedgerEntry, ChangeLedgerSnapshotMessage,
    QueueItemView, BashTrustInput, BashTrustSelection,
    QueueEnqueueMessage, QueueRemoveMessage, QueueUpdateMessage, QueueReorderMessage, QueueClearMessage,
    SendMessage, NewSessionMessage, CreateWorktreeSessionMessage,
    SwitchSessionMessage, DeleteSessionMessage, AcceptChangeMessage,
    RejectChangeMessage, AcceptAllChangesMessage, RejectAllChangesMessage,
    RevertChangeMessage, SetModelMessage, SetPlanModeMessage,
    SetPermissionModeMessage, SetThinkingMessage, SetFastModeMessage,
    SetEffortMessage, CompactContextMessage, CancelMessage,
    LoadHistoryMessage, ResumeHistoryMessage, DeleteHistoryMessage,
    OpenFileMessage, OpenDiffMessage, OpenFileExternalMessage, RevealInExplorerMessage, OpenPlanDocMessage,
    DeletePermissionRuleMessage, AddPermissionRuleMessage, UpdatePermissionRuleMessage,
    ConfirmToolMessage, ForkSessionMessage, AnswerQuestionMessage,
    StopSubagentMessage, SendMessageToSubagentMessage,
    ListHistoryMessage, ExecuteCommandMessage, SetUiLanguageMessage,
    OpenSettingsMessage, PermissionResponseMessage,
    McpSetEnabledMessage, McpApproveMessage, CliPluginsRunMessage,
    PluginRegistryConfigureMessage, PluginRegistryListMessage, PluginRegistryDetailMessage,
    PluginRegistryInstallMessage, PluginRegistryUninstallMessage,
    EcosystemMcpServer, EcosystemMcpError, EcosystemMcpStatus,
    CliPluginSummary, CliMarketplaceCatalog, CliPluginsSnapshot, CliPluginRequest,
    EcosystemSkill, EcosystemHook, EcosystemPlugin, EcosystemData,
    RewindMode, RewindPreviewData, AgentDefinitionUI, KnownWebviewMessage, WebviewToHostMessage,
    UiLanguage, CatalogModelCapabilities, CredentialSource, ProviderCatalogEntry, ProviderCatalogData,
    DesktopProjectEntry, DesktopWorktreeEntry, DesktopDiffBaseline, DesktopGitChangeEntry,
    DesktopLineAttribution, DesktopFileNote,
    DesktopWorkspaceActionResult, DesktopWorkspaceState, MultiBufferDiffItem,
    ReviewStats, AuditStatsData, EditorContext,
    RuntimeEventMessage, BatchMessage, ComposerPrefillMessage, AddChatAttachmentMessage,
    FileViewerContentMessage, CompleteMessage, SessionsMessage, CurrentSessionMessage,
    WorkspaceEntriesMessage, FileContentMessage, SelectionContentMessage, TerminalOutputMessage,
    ShowHistoryMessage, SlashCommandHandledMessage, MessageAttachmentsMessage,
    ShowEcosystemMessage, ShowAgentTeamsMessage, UiLanguageMessage, WorktreeSessionCreatedMessage,
    EcosystemDataMessage, CliPluginsStateMessage, CliPluginsBusyMessage, CliPluginsResultMessage,
    PluginRegistryResultMessage, PluginRegistryProgressMessage, PluginRegistryErrorMessage,
    PermissionRulesMessage, PermissionRequestMessage, HistorySessionsMessage, HistoryMessagesMessage,
    ErrorMessage, SettingsChangedMessage, ShowSettingsMessage, ProviderCatalogMessage,
    ShowUsageMessage, ReviewStatsMessage, AuditStatsMessage, PerfConfigMessage,
    EditorContextMessage, SkillItemsMessage, AgentDefinitionsMessage, DesktopWorkspaceStateMessage,
    MultiBufferDiffsMessage, RestoreSessionResultMessage, DesktopMenuActionMessage,
    HostToWebviewMessage, ExtensionMessage,
} from '@vcoder/shared';

export type {
    Session, Task, PermissionMode, EffortLevel, ErrorUpdate, SubagentRunUpdate,
    HistorySession, HistoryChatMessage, HistoryTeammateMessage, FileChangeUpdate,
    SessionCompleteReason, ConfirmationType, PermissionRule, TeamMemberInfo,
    PersistentSessionInfo, ContextDetailUpdate, CostDetailUpdate, SlashMenuItem,
    PluginRegistryListParams, PluginDownloadProgress, RuntimeEvent, Attachment,
    FileViewerData, ChangeLedgerEntry, ChangeLedgerSnapshotMessage,
    QueueItemView, BashTrustInput, BashTrustSelection,
    QueueEnqueueMessage, QueueRemoveMessage, QueueUpdateMessage, QueueReorderMessage, QueueClearMessage,
    SendMessage, NewSessionMessage, CreateWorktreeSessionMessage,
    SwitchSessionMessage, DeleteSessionMessage, AcceptChangeMessage,
    RejectChangeMessage, AcceptAllChangesMessage, RejectAllChangesMessage,
    RevertChangeMessage, SetModelMessage, SetPlanModeMessage,
    SetPermissionModeMessage, SetThinkingMessage, SetFastModeMessage,
    SetEffortMessage, CompactContextMessage, CancelMessage,
    LoadHistoryMessage, ResumeHistoryMessage, DeleteHistoryMessage,
    OpenFileMessage, OpenDiffMessage, OpenFileExternalMessage, RevealInExplorerMessage, OpenPlanDocMessage,
    DeletePermissionRuleMessage, AddPermissionRuleMessage, UpdatePermissionRuleMessage,
    ConfirmToolMessage, ForkSessionMessage, AnswerQuestionMessage,
    StopSubagentMessage, SendMessageToSubagentMessage,
    ListHistoryMessage, ExecuteCommandMessage, SetUiLanguageMessage,
    OpenSettingsMessage, PermissionResponseMessage,
    McpSetEnabledMessage, McpApproveMessage, CliPluginsRunMessage,
    PluginRegistryConfigureMessage, PluginRegistryListMessage, PluginRegistryDetailMessage,
    PluginRegistryInstallMessage, PluginRegistryUninstallMessage,
    EcosystemMcpServer, EcosystemMcpError, EcosystemMcpStatus,
    CliPluginSummary, CliMarketplaceCatalog, CliPluginsSnapshot, CliPluginRequest,
    EcosystemSkill, EcosystemHook, EcosystemPlugin, EcosystemData,
    RewindMode, RewindPreviewData, AgentDefinitionUI, KnownWebviewMessage, WebviewToHostMessage,
    UiLanguage, CatalogModelCapabilities, CredentialSource, ProviderCatalogEntry, ProviderCatalogData,
    DesktopProjectEntry, DesktopWorktreeEntry, DesktopDiffBaseline, DesktopGitChangeEntry,
    DesktopLineAttribution, DesktopFileNote,
    DesktopWorkspaceActionResult, DesktopWorkspaceState, MultiBufferDiffItem,
    ReviewStats, AuditStatsData, EditorContext,
    RuntimeEventMessage, BatchMessage, ComposerPrefillMessage, AddChatAttachmentMessage,
    FileViewerContentMessage, CompleteMessage, SessionsMessage, CurrentSessionMessage,
    WorkspaceEntriesMessage, FileContentMessage, SelectionContentMessage, TerminalOutputMessage,
    ShowHistoryMessage, SlashCommandHandledMessage, MessageAttachmentsMessage,
    ShowEcosystemMessage, ShowAgentTeamsMessage, UiLanguageMessage, WorktreeSessionCreatedMessage,
    EcosystemDataMessage, CliPluginsStateMessage, CliPluginsBusyMessage, CliPluginsResultMessage,
    PluginRegistryResultMessage, PluginRegistryProgressMessage, PluginRegistryErrorMessage,
    PermissionRulesMessage, PermissionRequestMessage, HistorySessionsMessage, HistoryMessagesMessage,
    ErrorMessage, SettingsChangedMessage, ShowSettingsMessage, ProviderCatalogMessage,
    ShowUsageMessage, ReviewStatsMessage, AuditStatsMessage, PerfConfigMessage,
    EditorContextMessage, SkillItemsMessage, AgentDefinitionsMessage, DesktopWorkspaceStateMessage,
    MultiBufferDiffsMessage, RestoreSessionResultMessage, DesktopMenuActionMessage,
    HostToWebviewMessage, ExtensionMessage,
};

export type WebviewMessage = KnownWebviewMessage;

export interface ReviewDraftScope {
    sessionId: string | null;
    workspaceRoot: string;
    worktreePath: string;
}

export interface ReviewSourceSnapshot {
    kind: 'file' | 'diff' | 'selection';
    revision: string;
    baseline?: string;
    capturedAt: number;
}

export interface ReviewDraftInput {
    path: string;
    lineRange: [number, number];
    snippet: string;
    language: string;
    comment: string;
    /** Capture when the reviewed content is rendered, not after a session switch. */
    scope?: ReviewDraftScope;
    source?: ReviewSourceSnapshot;
}

export interface ReviewDraftComment {
    id: string;
    path: string;
    lineRange: [number, number];
    snippet: string;
    language: string;
    comment: string;
    createdAt: number;
    scope: ReviewDraftScope;
    source: ReviewSourceSnapshot;
}

export interface ChatMessage {
    id: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    /** ISO timestamp for message metadata display. */
    timestamp?: string;
    /** True when the original user turn contains attachments or structured references. */
    structuredInput?: boolean;
    /**
     * 本条用户消息携带的附件（拖图/选文件 + 宿主回显的 @terminal/@file 解析结果）。
     * 实时消息带 content 可展开预览；历史会话只有元数据（chip 不可展开）。
     */
    attachments?: Attachment[];
    /** 仅 role==='system' 时使用，描述系统事件类型 */
    systemEvent?: {
        type: 'plan_mode_enter' | 'plan_mode_exit' | 'mode_switch' | 'session_restart' | 'context_compacted';
        /** 通用模式切换时携带的来源/目标模式 */
        fromMode?: PermissionMode;
        toMode?: PermissionMode;
    };
    thought?: string;
    thoughtIsComplete?: boolean;
    /** 内联编辑状态（committed / generation_failed / retry 等，渲染 .edited-tag） */
    editStatus?: string;
    /** 回退是否恢复了工作区文件（.edited-tag 附加 " · files rewound"） */
    filesRewound?: boolean;
    toolCalls?: ToolCall[];
    isComplete: boolean;
    /** 当前 assistant 回合以 error 终止时的结构化错误。 */
    error?: ErrorUpdate;
    /** 按时间顺序的内容块序列（用于按时序混合显示文本和工具） */
    contentBlocks?: ContentBlock[];
    /** Token usage for this turn (set when complete) */
    usage?: { inputTokens: number; outputTokens: number };
}

/** 内容块类型 - 按时间顺序混合显示 */
export type ContentBlock =
    | { type: 'text'; content: string }
    | { type: 'thought'; content: string; isComplete: boolean; seconds?: number; tokens?: string }
    | { type: 'tools'; toolCallIds: string[] }
    | { type: 'session_status'; status: 'interrupted' };

export interface ToolCall {
    id: string;
    name: string;
    status: 'pending' | 'running' | 'completed' | 'failed' | 'awaiting_confirmation';
    input?: unknown;
    result?: unknown;
    error?: string;
    /** Parent tool use ID for nested tool calls (e.g., Task-backed agent) */
    parentToolUseId?: string;
    /** 是否默认展开 detail（契约字段，后端未发则省略） */
    open?: boolean;

    /** 需要确认的操作类型 */
    confirmationType?: ConfirmationType;

    /** 确认相关的额外信息 */
    confirmationData?: ConfirmationData;
}

export interface QuestionOption {
    label: string;
    value?: string;
    description?: string;
    preview?: string;
}

export interface UserQuestion {
    question: string;
    header?: string;
    options?: Array<string | QuestionOption>;
    multiSelect?: boolean;
}

export interface ConfirmationData {
    /** Bash 命令内容 */
    command?: string;

    /** 文件路径 */
    filePath?: string;

    /** 文件 diff 内容 */
    diff?: string;

    /** 完整文件内容（用于预览） */
    content?: string;

    /** 计划任务列表 */
    tasks?: Task[];

    /** 计划摘要 */
    planSummary?: string;

    /** 计划 meta（如 "12 steps · 4 files"，契约原文，替代客户端步骤计算） */
    planMeta?: string;

    /** 风险等级 */
    riskLevel?: 'low' | 'medium' | 'high';

    /** 风险原因列表 */
    riskReasons?: string[];

    /** Exact external request shown for per-call network approval. */
    outboundRequest?: {
        destination: string;
        query: string;
        allowedDomains?: string[];
        blockedDomains?: string[];
        maxResults: number;
    };

    /** Bash 两级信任的输入；缺省时卡片只提供 Yes / No。 */
    bashTrust?: BashTrustInput;

    /** AskUserQuestion: 问题文本 */
    question?: string;

    /** AskUserQuestion: 预设选项列表 */
    questionOptions?: Array<string | QuestionOption>;

    /** AskUserQuestion: one or more structured questions */
    questions?: UserQuestion[];
}

/**
 * A pending approval entry in the floating approval queue.
 * Populated when a `confirmation_request` update arrives; removed when the
 * user approves/denies or the tool call status changes away from
 * `awaiting_confirmation`.
 */
export interface PendingApproval {
    /** Confirmation request ID */
    id: string;
    /** Host nonce for this prompt; echoed on confirmTool */
    confirmationId?: string;
    /** Related tool call ID */
    toolCallId: string;
    /** Tool name (e.g. "Bash", "Write") */
    toolName: string;
    /** Confirmation type */
    type: ConfirmationType;
    /** Human-readable summary */
    summary: string;
    /** Optional file path */
    filePath?: string;
    /** Optional diff content */
    diff?: string;
    /** Optional bash command */
    command?: string;
    /** Risk level */
    riskLevel?: 'low' | 'medium' | 'high';
    /** Exact outbound request for fresh network approval. */
    outboundRequest?: ConfirmationData['outboundRequest'];
    /** Bash 两级信任的输入；缺省时卡片只提供 Yes / No。 */
    bashTrust?: BashTrustInput;
    /** AskUserQuestion: question text */
    question?: string;
    /** AskUserQuestion: preset option list */
    questionOptions?: Array<string | QuestionOption>;
    /** AskUserQuestion: one or more structured questions */
    questions?: UserQuestion[];
    /** Parent tool use ID for nested tool calls (e.g., Task-backed agent) */
    parentToolUseId?: string;
    /** Source label (e.g. agent title or "team / member") */
    source?: string;
    /** Session that owns this approval */
    sessionId: string;
    /** Instance generation of the session that showed the prompt; echoed on the answer */
    generation?: number;
    /** Timestamp when enqueued */
    enqueuedAt: number;
}

export interface QueueAttachment {
    /** 稳定标识（宿主命令添加的附件带 id，用于去重与按 id 删除） */
    id?: string;
    type: 'folder' | 'file' | 'selection' | 'image' | 'terminal';
    name: string;
    path?: string;
    content?: string;
    /** selection 专用：1-based 起止行（闭区间） */
    lineRange?: { start: number; end?: number };
}

export type ComposerAttachment = QueueAttachment;

export interface ComposerDraft {
    text: string;
    attachments: ComposerAttachment[];
}

/**
 * Tracks a background session completion notification.
 * Created when a session that is not currently active finishes its task.
 */
export interface BackgroundCompletion {
    sessionId: string;
    title: string;
    completedAt: number;
    seen: boolean;
}

export type SessionStatus = 'idle' | 'active' | 'completed' | 'cancelled' | 'error' | 'timeout';

// Session-specific state
export interface SessionState {
    id: string;
    messages: ChatMessage[];
    composerDraft: ComposerDraft;
    tasks: Task[];
    subagentRuns: SubagentRunUpdate[];
    pendingFileChanges: Array<FileChangeUpdate & { sessionId: string; receivedAt: number; conflict?: boolean }>;
    reviewStats?: ReviewStats;
    // Session status tracking
    sessionStatus: SessionStatus;
    sessionCompleteReason?: SessionCompleteReason;
    sessionCompleteMessage?: string;
    lastActivityTime: number;
    createdAt: number;
    updatedAt: number;
    /** Execution summary for the last completed turn */
    executionSummary?: import('@vcoder/shared').ExecutionSummaryUpdate;
    /** Cumulative token usage across all turns */
    cumulativeUsage?: { inputTokens: number; outputTokens: number };
    /** Team messages extracted from history transcripts */
    historyTeamMessages?: HistoryTeammateMessage[];
    /** 历史分页：已加载部分之前还有更早的消息（仅分页加载的历史会话才有）。 */
    historyHasMoreBefore?: boolean;
    /** 历史分页：已加载部分最早一条消息的 id，请求更早一页时作为 before。 */
    historyBeforeCursor?: string;
    /** 历史分页：正在加载更早一页。 */
    historyLoadingBefore?: boolean;
    /**
     * 会话级权限模式。undefined 表示该会话没有显式选择，生效值跟随
     * `AppState.permissionMode`（预会话暂存）再回落到 `defaultPermissionMode`。
     */
    permissionMode?: PermissionMode;
}

export interface AppState {
    sessions: Session[];
    currentSessionId: string | null;
    // Session data - organized by session ID
    sessionStates: Map<string, SessionState>;
    /** Draft entered before the host assigns the first session ID. */
    preSessionDraft: ComposerDraft;
    // Legacy fields for backward compatibility during migration
    messages: ChatMessage[];
    tasks: Task[];
    subagentRuns: SubagentRunUpdate[];
    sessionStatus: SessionStatus;
    sessionCompleteReason?: SessionCompleteReason;
    sessionCompleteMessage?: string;
    lastActivityTime: number;
    // Global state (not session-specific)
    pendingFileChanges: Array<FileChangeUpdate & { sessionId: string; receivedAt: number; conflict?: boolean }>;
    /** Host 推送的逐 session 审查进度（reviewStats 消息）。 */
    reviewStatsBySession: Record<string, ReviewStats>;
    /** Host 推送的逐 session 变更台账（changeLedger 消息）。 */
    changeLedgerBySession: Record<string, ChangeLedgerEntry[]>;
    /** 桌面端工作区/Git/最近项目状态（desktopWorkspaceState 消息）。 */
    desktopWorkspaceState: DesktopWorkspaceState | null;
    /** 多文件行级审查待发批注草稿箱（Review Comment Batching）。 */
    reviewDraftComments: ReviewDraftComment[];
    planMode: boolean;
    /**
     * 用户/宿主显式选择的权限模式；null 表示未显式选择，生效值跟随 `defaultPermissionMode`。
     * 读取请用 `permissionMode ?? defaultPermissionMode`。
     */
    permissionMode: PermissionMode | null;
    /**
     * Host-reported: bypassPermissions may join the mode cycle
     * (false when `permissions.disableBypassPermissionsMode` is "disable").
     */
    bypassPermissionsAvailable: boolean;
    /**
     * Host-reported: 新会话的默认权限模式，与 `vcoder.permissionMode` /
     * settings.json `permissions.defaultMode` 的解析结果保持一致。
     * 宿主策略，不属于任何会话，不随用户在会话内的切换而变化。
     */
    defaultPermissionMode: PermissionMode;
    systemModeChange: { fromMode: PermissionMode; toMode: PermissionMode; id: number } | null;
    thinkingEnabled: boolean;
    effort: EffortLevel;
    model: string | null;
    isLoading: boolean;
    /** A manual context compaction is in flight; blocks duplicate commands. */
    isCompacting: boolean;
    isStopping: boolean;
    error: ErrorUpdate | null;
    workspaceEntries: WorkspaceEntry[];
    workspaceEntriesLoading: boolean;
    workspaceEntriesLoaded: boolean;
    uiLanguage: UiLanguage;
    // History
    historySessions: HistorySession[];
    historyScope: 'current' | 'all';
    historyRequestId: string | null;
    historyHasMore: boolean;
    historyNextOffset: number;
    historyLoadingMore: boolean;
    pinnedSessionIds: string[];
    viewMode: 'live' | 'history';
    /** 进入历史预览前所在的活跃会话 ID，供顶部「返回当前会话」恢复现场。 */
    previousLiveSessionId: string | null;
    // Permission rules
    permissionRules: PermissionRule[];
    // Experimental features
    experimentalAgentTeams: boolean;
    // Active teams
    activeTeams: Map<string, { teamName: string; description?: string; leadSessionId: string; members: TeamMemberInfo[] }>;
    // Approval queue for FloatingApprovalCard
    pendingApprovals: PendingApproval[];
    // Current session's message queue: a view of the host's `queue_changed` snapshot
    queuedMessages: QueueItemView[];
    // Task center navigation: when set, navigates to this agent run's detail view
    mcSelectedRunId: string | null;
    // Editor context pushed from extension host
    editorContext: EditorContext | null;
    // Persistent session tracking
    persistentSessions: Map<string, PersistentSessionInfo>;
    idleRemainingMs: number | null;
    _idleCountdownInterval: ReturnType<typeof setInterval> | null;
    // Background completion notifications (keyed by sessionId)
    backgroundCompletions: Map<string, BackgroundCompletion>;
    // Slash commands available from CLI
    slashCommands: Array<string | SlashMenuItem>;
    skillItems: SlashMenuItem[];
    // Context detail (token usage breakdown)
    contextDetail: ContextDetailUpdate | null;
    // Cost detail (session cost breakdown)
    costDetail: CostDetailUpdate | null;
    // Metrics
    currentSessionMetrics: import('./store/slices/metricsSlice').SessionMetricsStats | null;
    dailySummary: import('./store/slices/metricsSlice').MetricsSummary | null;
    metricsLoading: boolean;
    // Overlay state (mgmt panel / sessionHistory / teams)
    mgmtOpen: boolean;
    mgmtTab: 'general' | 'providers' | 'plugins' | 'mcp' | 'permissions';
    generalSettings: import('@vcoder/shared').GeneralSettingsData | null;
    sessionHistoryOpen: boolean;
    teamsOpen: boolean;
    providerCatalog: ProviderCatalogMessage['data'] | null;
    ecosystemData: EcosystemData | null;
    /** CLI marketplace plugins (`vcoder plugin ...`) and the in-flight action. */
    cliPlugins: CliPluginsSnapshot | null;
    cliPluginBusy: CliPluginRequest | null;
    cliPluginResult: { request: CliPluginRequest; ok: boolean; output: string } | null;
    /** 是否把当前编辑文件引用到上下文（composer ctx-file chip 开关） */
    activeFileIncluded: boolean;
    /** 宿主请求的 composer 预填（消费后置 null;requestId 保证相同文本也能重复触发） */
    composerPrefill: {
        text: string;
        autoSend?: boolean;
        requestId: number;
        /** Review handoff is claimed only by the originating scope. */
        reviewScope?: ReviewDraftScope;
        reviewCommentIds?: string[];
    } | null;
    /** 用量面板开关（/cost /usage） */
    usageOpen: boolean;
    /** 内嵌只读查看器内容（桌面端；null = 关闭） */
    viewer: FileViewerData | null;
    /** 审计统计（宿主 auditStats 消息） */
    auditStats: { totalEvents: number; sessionCount: number; errorCount: number; fileSize: number } | null;
    /** 自定义 agent 定义（.vcoder/agents/*.md，宿主 agentDefinitions 消息） */
    agentDefinitions: AgentDefinitionUI[];
    /** Fast mode（快速输出）开关：仅 Opus 4.6 + 有 entitlement 时有效，由宿主 gate */
    fastModeEnabled: boolean;
    /** 当前会话所在的 git worktree（Create Worktree Session 后置位） */
    currentWorktree: { path: string; branch: string; sessionId: string } | null;
    // ── Inline message editing ────────────────────────────────────────────
    /** 正在内联编辑的用户消息 id（null = 无活动编辑）。 */
    editingMessageId: string | null;
    /** Owns the active draft/submission; prevents background events from clearing it. */
    editingSessionId: string | null;
    /** Correlation id of the in-flight edit request. */
    editRequestId: string | null;
    /** 当前编辑草稿文本。 */
    editDraft: string | null;
    /** 编辑请求提交中（锁定输入，防重复提交）。 */
    editSubmitting: boolean;
    /** 最近一次编辑回合元数据（模型失败后的 Retry 依据）。 */
    lastEditedTurn: {
        requestId: string;
        operation?: import('@vcoder/shared').ConversationEditOperation;
        sessionId: string;
        targetMessageId: string;
        replacementMessageId: string;
        content: string;
        removedCount: number;
        generationFailed?: boolean;
        generationError?: string;
    } | null;
    /** 最近一次 rewindPreview 结果（确认对话框按 sessionId + targetMessageId 认领）。 */
    rewindPreview: RewindPreviewData | null;
}
