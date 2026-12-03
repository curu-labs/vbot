/**
 * Webview → Host message protocol (single source of truth).
 *
 * Both hosts (VSCode extension webviewMessageRouter, desktop-shell) and UI
 * bundles consume this closed discriminated union.
 *
 * 本文件只含类型与纯函数（zod 仅 `import type`，编译期擦除），webview 可安全 import。
 * 关键消息的类型由 `./webviewMessageSchemas` 的 zod schema 推导，宿主入口
 * `parseWebviewMessage`（`@vcoder/shared/webview-messages`，仅宿主）用同一份 schema 校验。
 */

import type { z } from 'zod';
import type { SchemaMessageType, WebviewMessageSchemas } from './webviewMessageSchemas.js';
import type { PluginRegistryListParams } from './pluginRegistry.js';
import type { PermissionRule } from './protocol.js';
import type { WorkspaceEntriesQuery } from './hostMessages.js';

/** Bump when the webview↔host message shapes change incompatibly. */
export const BRIDGE_PROTOCOL_VERSION = 1;

export type UiLanguage = 'auto' | 'en-US' | 'zh-CN';

// ── Schema-backed variants（类型由 ./webviewMessageSchemas 推导，与运行时校验同源）──

/** 宿主处理器拿到的形态（缺省值已填充）。 */
type Parsed<K extends SchemaMessageType> = z.output<WebviewMessageSchemas[K]>;
/** webview 发送时的形态（有缺省值的字段可省略）。 */
type Sent<K extends SchemaMessageType> = z.input<WebviewMessageSchemas[K]>;

export type SendAttachment = Parsed<'send'>['attachments'][number];
/**
 * content / attachments 在入口规范化为 string / 数组；无文本也无附件的空发送被拒绝。
 * 纯附件消息合法。
 */
export type SendMessage = Parsed<'send'>;
export type ConfirmToolMessage = Parsed<'confirmTool'>;
export type AnswerQuestionMessage = Parsed<'answerQuestion'>;
/** Cancel the active turn; sessionId optional for older webview bundles. */
export type CancelMessage = Parsed<'cancel'>;
export type NewSessionMessage = Parsed<'newSession'>;
export type SwitchSessionMessage = Parsed<'switchSession'>;
export type ForkSessionMessage = Parsed<'forkSession'>;
export type DeleteSessionMessage = Parsed<'deleteSession'>;
export type RestoreSessionMessage = Parsed<'restoreSession'>;
export type LoadHistoryMessage = Parsed<'loadHistory'>;
export type DeleteHistoryMessage = Parsed<'deleteHistory'>;
export type ResumeHistoryMessage = Parsed<'resumeHistory'>;
export type SetPermissionModeMessage = Parsed<'setPermissionMode'>;
export type DeletePermissionRuleMessage = Parsed<'deletePermissionRule'>;
export type CompactContextMessage = Parsed<'compactContext'>;
export type QueueEnqueueMessage = Parsed<'queueEnqueue'>;
export type QueueRemoveMessage = Parsed<'queueRemove'>;
export type QueueSteerMessage = Parsed<'queueSteer'>;
export type QueueUpdateMessage = Parsed<'queueUpdate'>;
export type QueueReorderMessage = Parsed<'queueReorder'>;
export type QueueClearMessage = Parsed<'queueClear'>;

/** 宿主侧：已校验、已规范化的 schema 消息联合（`switch (m.type)` 可正常收窄）。 */
export type SchemaWebviewMessage = { [K in SchemaMessageType]: Parsed<K> }[SchemaMessageType];
/** webview 侧：发送 schema 消息时的输入形态。 */
export type SchemaWebviewMessageInput = { [K in SchemaMessageType]: Sent<K> }[SchemaWebviewMessageInputKey];
type SchemaWebviewMessageInputKey = SchemaMessageType;

// ── Precise non-schema variants（由 parseWebviewMessage 字段表校验）────────────

/** CLI /rewind scope: conversation only, files only, or both. */
export type RewindMode = 'both' | 'conversation' | 'code';

/** editHistoryMessage / rewindPreview 已迁至类型化 RPC（./rpc），不再走本消息联合。 */
export interface SetModelMessage { type: 'setModel'; model: string | null; role?: 'main' | 'plan' }
export interface SetProviderMessage { type: 'setProvider'; providerId: string; role?: 'main' | 'plan' }
export interface SetProviderCredentialMessage { type: 'setProviderCredential'; providerId: string; value: string }
export interface ClearProviderCredentialMessage { type: 'clearProviderCredential'; providerId: string }

export interface CreateWorktreeSessionMessage { type: 'createWorktreeSession'; name?: string }

export type WebviewLineRange = [number, number] | { start: number; end?: number };

/**
 * Normalize a tuple `[start, end]` or `{ start, end }` lineRange into a 1-based closed `[start, end]` tuple.
 */
export function normalizeLineRange(value: unknown): [number, number] | undefined {
    let start: unknown;
    let end: unknown;
    if (Array.isArray(value) && value.length >= 1) {
        start = value[0];
        end = value[1] ?? value[0];
    } else if (typeof value === 'object' && value !== null) {
        const rec = value as Record<string, unknown>;
        start = rec.start;
        end = rec.end ?? rec.start;
    } else {
        return undefined;
    }
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
        return undefined;
    }
    const s = Math.max(1, Math.floor(start));
    const e = Math.max(s, Math.floor(end));
    return [s, e];
}

export type DiffBaseline = 'session' | 'head' | 'upstream' | 'lastTurn';

export interface OpenFileMessage {
    type: 'openFile';
    path: string;
    lineRange?: WebviewLineRange;
}
export interface OpenDiffMessage {
    type: 'openDiff';
    path: string;
    diff?: string;
    content?: string;
    proposed?: boolean;
    lineRange?: WebviewLineRange;
    sessionId?: string;
    baseline?: DiffBaseline;
}
export interface OpenExternalMessage { type: 'openExternal'; url: string }
/** 桌面端内嵌查看器"在系统中打开"：交由宿主用系统默认程序打开文件。 */
export interface OpenFileExternalMessage { type: 'openFileExternal'; path: string }
/** 在资源管理器中定位并高亮文件/文件夹。 */
export interface RevealInExplorerMessage { type: 'revealInExplorer'; fsPath: string }
export interface OpenPlanDocMessage { type: 'openPlanDoc'; sessionId?: string; content?: string }
export interface InsertTextMessage { type: 'insertText'; text: string }

export interface SetPlanModeMessage { type: 'setPlanMode'; enabled: boolean }
export interface SetEffortMessage { type: 'setEffort'; effort: string }
export interface SetThinkingMessage { type: 'setThinking'; enabled: boolean; maxThinkingTokens?: number }
export interface SetFastModeMessage { type: 'setFastMode'; enabled: boolean }
export interface SetUiLanguageMessage { type: 'setUiLanguage'; uiLanguage: UiLanguage | (string & {}) }

export interface SendMessageToSubagentMessage { type: 'sendMessageToSubagent'; to: string; message: string }
export interface StopSubagentMessage { type: 'stopSubagent'; taskId: string }

export interface AddPermissionRuleMessage {
    type: 'addPermissionRule';
    rule: Record<string, unknown> | PermissionRule;
}
export interface UpdatePermissionRuleMessage {
    type: 'updatePermissionRule';
    ruleId: string;
    updates: Record<string, unknown> | Partial<PermissionRule>;
}
export interface GetPermissionRulesMessage { type: 'getPermissionRules' }
export interface ClearPermissionRulesMessage { type: 'clearPermissionRules' }
export interface PermissionResponseMessage {
    type: 'permissionResponse';
    requestId: string;
    outcome: 'allow' | 'deny';
    trustAlways?: boolean;
}

export interface AcceptChangeMessage { type: 'acceptChange'; path: string; sessionId?: string }
export interface RejectChangeMessage { type: 'rejectChange'; path: string; sessionId?: string }
export interface AcceptAllChangesMessage { type: 'acceptAllChanges'; sessionId?: string }
export interface RejectAllChangesMessage { type: 'rejectAllChanges'; sessionId?: string }
/** Changes 台账(编辑区 tab):把已落盘的改动回退到 agent 首次触碰前的快照。 */
export interface RevertChangeMessage { type: 'revertChange'; path: string; sessionId?: string }
export interface GetChangeLedgerMessage { type: 'getChangeLedger'; sessionId?: string }

// ── Desktop workspace & multi-buffer diff commands ───────────────────────────
export interface GetDesktopWorkspaceStateMessage { type: 'getDesktopWorkspaceState' }
export interface SwitchWorkspaceMessage { type: 'switchWorkspace'; path: string }
export interface RemoveRecentProjectMessage { type: 'removeRecentProject'; path: string }
export interface CommitWorkspaceChangesMessage { type: 'commitWorkspaceChanges'; message: string; cwd?: string }
export interface SyncWorktreeToMainMessage { type: 'syncWorktreeToMain'; sourcePath?: string; branch?: string }
export interface CleanupWorktreeMessage { type: 'cleanupWorktree'; path: string; force?: boolean }
export interface GetMultiBufferDiffsMessage {
    type: 'getMultiBufferDiffs';
    baseline?: DiffBaseline;
    sessionId?: string;
    paths?: string[];
}
export interface OpenProjectThreadMessage {
    type: 'openProjectThread';
    projectPath: string;
    sessionId?: string;
    createNew?: boolean;
    worktreeName?: string;
}
export interface SetThreadArchivedMessage {
    type: 'setThreadArchived';
    sessionId: string;
    archived: boolean;
}
export interface ForkThreadMessage {
    type: 'forkThread';
    sourceSessionId: string;
    createWorktree?: boolean;
    worktreeName?: string;
    projectPath?: string;
}
export interface AttachWorktreeMessage {
    type: 'attachWorktree';
    worktreePath: string;
    branch?: string;
    sessionId?: string;
}
export interface DetachWorktreeMessage {
    type: 'detachWorktree';
    sessionId?: string;
}
export interface DiscardThreadChangesMessage {
    type: 'discardThreadChanges';
    sessionId?: string;
    removeWorktree?: boolean;
}
export interface GetFileAttributionMessage {
    type: 'getFileAttribution';
    path: string;
    sessionId?: string;
}
export interface AddFileNoteMessage {
    type: 'addFileNote';
    path: string;
    lineRange: WebviewLineRange;
    text: string;
    kind?: 'comment' | 'todo' | 'issue' | 'rationale';
    sessionId?: string;
}
export interface RemoveFileNoteMessage {
    type: 'removeFileNote';
    noteId: string;
}

// ── Plugin Registry Messages (WebView → Host) ────────────────────────────────
export interface PluginRegistryConfigureMessage {
    type: 'pluginRegistry:configure';
    config: { url: string; apiKey?: string } | Record<string, unknown>;
}
export interface PluginRegistryListMessage {
    type: 'pluginRegistry:list';
    params?: PluginRegistryListParams | Record<string, unknown>;
}
export interface PluginRegistryDetailMessage {
    type: 'pluginRegistry:detail';
    name: string;
}
export interface PluginRegistryInstallMessage {
    type: 'pluginRegistry:install';
    name: string;
    version: string;
    sha256?: string;
}
export interface PluginRegistryUninstallMessage {
    type: 'pluginRegistry:uninstall';
    name: string;
}
export interface PluginRegistryCheckUpdatesMessage {
    type: 'pluginRegistry:check-updates';
}
export type PluginRegistryMessage =
    | PluginRegistryConfigureMessage
    | PluginRegistryListMessage
    | PluginRegistryDetailMessage
    | PluginRegistryInstallMessage
    | PluginRegistryUninstallMessage
    | PluginRegistryCheckUpdatesMessage;

/** MCP management with CLI semantics (toggle / `.mcp.json` approval / reconnect). */
export interface McpSetEnabledMessage { type: 'mcp:setEnabled'; name: string; enabled: boolean }
export interface McpApproveMessage { type: 'mcp:approve'; name: string; choice: 'approve' | 'approve_all' | 'reject' }
export interface McpReloadMessage { type: 'mcp:reload' }
export type McpManagementMessage = McpSetEnabledMessage | McpApproveMessage | McpReloadMessage;

export type CliPluginRequest =
    | { action: 'install' | 'uninstall' | 'enable' | 'disable' | 'update'; plugin: string; scope?: 'user' | 'project' | 'local' }
    | { action: 'marketplace-add'; source: string }
    | { action: 'marketplace-remove'; name: string }
    | { action: 'marketplace-update'; name?: string };

/** CLI marketplace plugins: list from disk, mutate through `vcoder plugin ...`. */
export interface CliPluginsListMessage { type: 'cliPlugins:list' }
export interface CliPluginsRunMessage { type: 'cliPlugins:run'; request: CliPluginRequest }
export type CliPluginMessage = CliPluginsListMessage | CliPluginsRunMessage;

// ── Shared Ecosystem & Host-Webview Domain Types ────────────────────────────
export interface EcosystemMcpServer {
    id: string;
    type: 'stdio' | 'http' | 'sse' | 'ws';
    name?: string;
    command?: string;
    url?: string;
    args?: string[];
    readonly?: boolean;
    /** Config source (CLI scopes + legacy HTTP registry). */
    scope?: 'enterprise' | 'user' | 'project' | 'local' | 'plugin' | 'registry';
    /** Effective state after approval / toggle / policy / dedup. */
    status?: 'active' | 'disabled' | 'pending' | 'rejected' | 'blocked' | 'duplicate';
    reason?: string;
    pluginId?: string;
    sourcePath?: string;
}

export interface EcosystemMcpError {
    scope: string;
    serverName?: string;
    severity: 'fatal' | 'warning' | 'error';
    message: string;
}

/** Live connection result for the current session. */
export interface EcosystemMcpStatus {
    name: string;
    status: 'connected' | 'failed';
    toolCount: number;
    error?: string;
}

export interface CliPluginSummary {
    id: string;
    name: string;
    marketplace: string;
    enabled: boolean;
    version?: string;
    description?: string;
    path: string;
    components: { mcpServers: string[]; skills: string[]; commands: string[]; agents: string[] };
}

export interface CliMarketplaceCatalog {
    name: string;
    installLocation?: string;
    plugins: { id: string; name: string; marketplace: string; description?: string; version?: string; category?: string }[];
}

export interface CliPluginsSnapshot {
    plugins: CliPluginSummary[];
    errors: { pluginId: string; message: string }[];
    marketplaces: CliMarketplaceCatalog[];
    cliAvailable: boolean;
}

export interface EcosystemSkill {
    name: string;
    description?: string;
    source: 'global' | 'workspace';
    path: string;
}

export interface EcosystemHook {
    event: string;
    command: string;
    matcher?: string;
}

export interface EcosystemPlugin {
    name: string;
    version?: string;
    path: string;
    source: 'global' | 'workspace';
}

export interface EcosystemData {
    mcp: EcosystemMcpServer[];
    mcpErrors?: EcosystemMcpError[];
    mcpStatus?: EcosystemMcpStatus[];
    cliPlugins?: CliPluginsSnapshot;
    skills: EcosystemSkill[];
    hooks: EcosystemHook[];
    plugins: EcosystemPlugin[];
}

export interface RewindPreviewData {
    sessionId: string;
    targetMessageId: string;
    canRestore: boolean;
    filesChanged: string[];
    insertions: number;
    deletions: number;
}

export interface AgentDefinitionUI {
    agentType: string;
    name?: string;
    description?: string;
    tools?: string[];
    model?: string;
    effort?: string;
    permissionMode?: string;
    maxTurns?: number;
}

/** Webview capability advertisement. Missing versions means legacy v1 only. */
export interface UiReadyMessage {
    type: 'uiReady';
    runtimeEventEnvelopeVersions?: number[];
}

/** 单项耗时汇总（webview 侧性能采样）。 */
export interface WebviewPerfStat {
    count: number;
    totalMs: number;
    maxMs: number;
}

/**
 * webview → 宿主：一个采样窗口内的 webview 性能数据（仅在宿主开启
 * `vcoder.perf.enabled` 后发送）。宿主把它并入同窗口的宿主快照。
 */
export interface PerfReportMessage {
    type: 'perfReport';
    data: {
        windowMs: number;
        /** PerformanceObserver('longtask')：主线程 >50ms 的任务。 */
        longTasks: WebviewPerfStat;
        /** 每次收到宿主 postMessage 的同步分发耗时（含 store 更新）。 */
        hostDispatch: WebviewPerfStat & { messages: number };
        /** Chromium performance.memory；不可用时省略。 */
        heapUsedMb?: number;
    };
}

// ── Query / Command messages ─────────────────────────────────────────────────
export interface ListSessionsMessage { type: 'listSessions' }
export interface ClearContextMessage { type: 'clearContext' }
export interface RefreshContextMessage { type: 'refreshContext'; invalidate?: boolean }
export interface KeepAliveMessage { type: 'keepAlive'; sessionId?: string }
export interface ExecuteCommandMessage { type: 'executeCommand'; command: string }
export interface GetWorkspaceEntriesMessage extends WorkspaceEntriesQuery { type: 'getWorkspaceEntries' }
export interface ReadFileMessage { type: 'readFile'; path: string }
export interface GetSelectionMessage { type: 'getSelection' }
export interface GetTerminalOutputMessage { type: 'getTerminalOutput' }
export interface OpenSettingsMessage { type: 'openSettings'; setting?: string }
export interface OpenMcpConfigMessage { type: 'openMcpConfig'; path?: string }
export interface RenameSessionMessage {
    type: 'renameSession';
    sessionId: string;
    title: string;
    requestId?: string;
}
export interface GetGeneralSettingsMessage { type: 'getGeneralSettings' }
export interface SetGeneralSettingsMessage {
    type: 'setGeneralSettings';
    defaultPermissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions';
    autoOpenChangesEditor?: boolean;
    ideEnabled?: boolean;
}
export interface ListHistoryMessage {
    type: 'listHistory';
    query?: string;
    toolName?: string;
    /** 为 true 时跨全部项目列出历史；缺省仅列出当前工作区历史。 */
    allProjects?: boolean;
    /** 一次刷新及其后续分页共享的标识，用于丢弃旧响应。 */
    requestId?: string;
    /** 分页：文件游标，缺省 0。仅在传入 limit 时生效。 */
    offset?: number;
    /** 分页：每页条数；缺省则宿主返回完整列表（桌面端侧栏沿用）。 */
    limit?: number;
}
export interface GetEcosystemDataMessage { type: 'getEcosystemData' }
export interface ShowEcosystemCommandMessage { type: 'showEcosystem' }
export interface GetAuditStatsMessage { type: 'getAuditStats' }
export interface ExportAuditLogMessage { type: 'exportAuditLog' }
export interface GetAgentDefinitionsMessage { type: 'getAgentDefinitions' }
export interface GetProviderCatalogMessage { type: 'getProviderCatalog' }
export interface GetPerfConfigMessage { type: 'getPerfConfig' }
export interface GetEditorContextMessage { type: 'getEditorContext' }
/** 存活心跳：宿主看门狗据此判断 webview 渲染进程是否卡死（不依赖性能采样开关）。 */
export interface WebviewHeartbeatMessage { type: 'webviewHeartbeat' }
export interface StopPersistentSessionMessage { type: 'stopPersistentSession' }
export interface LoginWithSsoMessage { type: 'loginWithSso' }
export interface LogoutSsoMessage { type: 'logoutSso' }
export interface RefreshSkillItemsMessage { type: 'refreshSkillItems' }
export interface ChangesEditorReadyMessage { type: 'changesEditorReady' }
export interface PreloadReadyMessage { type: 'preloadReady' }
export interface InitWebviewMessage { type: 'init'; protocolVersion?: number }
export interface InitCompleteWebviewMessage { type: 'init-complete' }
export interface HighlightWebviewMessage { type: 'highlight' }
export interface HighlightCompleteWebviewMessage { type: 'highlight-complete' }
export interface ErrorWebviewMessage { type: 'error'; message?: string }

export type SimpleCommandMessage =
    | ListSessionsMessage
    | ClearContextMessage
    | RefreshContextMessage
    | KeepAliveMessage
    | ExecuteCommandMessage
    | GetWorkspaceEntriesMessage
    | ReadFileMessage
    | GetSelectionMessage
    | GetTerminalOutputMessage
    | OpenSettingsMessage
    | OpenMcpConfigMessage
    | RenameSessionMessage
    | GetGeneralSettingsMessage
    | SetGeneralSettingsMessage
    | ListHistoryMessage
    | GetEcosystemDataMessage
    | ShowEcosystemCommandMessage
    | GetAuditStatsMessage
    | ExportAuditLogMessage
    | GetAgentDefinitionsMessage
    | GetProviderCatalogMessage
    | GetPerfConfigMessage
    | GetEditorContextMessage
    | WebviewHeartbeatMessage
    | StopPersistentSessionMessage
    | LoginWithSsoMessage
    | LogoutSsoMessage
    | RefreshSkillItemsMessage
    | ChangesEditorReadyMessage
    | PreloadReadyMessage
    | InitWebviewMessage
    | InitCompleteWebviewMessage
    | HighlightWebviewMessage
    | HighlightCompleteWebviewMessage
    | ErrorWebviewMessage;

export type KnownLegacyWebviewMessage =
    | SetModelMessage
    | SetProviderMessage
    | SetProviderCredentialMessage
    | ClearProviderCredentialMessage
    | CreateWorktreeSessionMessage
    | OpenFileMessage
    | OpenDiffMessage
    | OpenExternalMessage
    | OpenFileExternalMessage
    | RevealInExplorerMessage
    | OpenPlanDocMessage
    | InsertTextMessage
    | SetPlanModeMessage
    | SetEffortMessage
    | SetThinkingMessage
    | SetFastModeMessage
    | SetUiLanguageMessage
    | SendMessageToSubagentMessage
    | StopSubagentMessage
    | AddPermissionRuleMessage
    | UpdatePermissionRuleMessage
    | GetPermissionRulesMessage
    | ClearPermissionRulesMessage
    | PermissionResponseMessage
    | AcceptChangeMessage
    | RejectChangeMessage
    | AcceptAllChangesMessage
    | RejectAllChangesMessage
    | RevertChangeMessage
    | GetChangeLedgerMessage
    | GetDesktopWorkspaceStateMessage
    | SwitchWorkspaceMessage
    | RemoveRecentProjectMessage
    | CommitWorkspaceChangesMessage
    | SyncWorktreeToMainMessage
    | CleanupWorktreeMessage
    | GetMultiBufferDiffsMessage
    | OpenProjectThreadMessage
    | SetThreadArchivedMessage
    | ForkThreadMessage
    | AttachWorktreeMessage
    | DetachWorktreeMessage
    | DiscardThreadChangesMessage
    | GetFileAttributionMessage
    | AddFileNoteMessage
    | RemoveFileNoteMessage
    | PluginRegistryMessage
    | McpManagementMessage
    | CliPluginMessage
    | UiReadyMessage
    | PerfReportMessage
    | SimpleCommandMessage;

/**
 * Strongly-typed closed union of all webview → host messages.
 * Used by `packages/ui/src/bridge.ts` to enforce compile-time type safety on `postMessage`.
 */
export type KnownWebviewMessage = SchemaWebviewMessageInput | KnownLegacyWebviewMessage;

/** webview 发出的消息契约（强类型闭合判别联合）。 */
export type WebviewToHostMessage = KnownWebviewMessage;

/** 桥接层线协议载荷（业务消息或 RPC 请求信封，带可选 `_protocol` 版本戳）。 */
export type WebviewToHostWireMessage =
    (WebviewToHostMessage | import('./rpc/protocol.js').RpcRequestEnvelope) & {
        _protocol?: number;
    };

/** 宿主入口校验后拿到的消息（schema 消息已规范化，支持 `switch (m.type)` 直接自动收窄）。 */
export type ParsedWebviewMessage = SchemaWebviewMessage | KnownLegacyWebviewMessage;

/**
 * 把已通过 `parseWebviewMessage` 的消息收窄到某个 schema 消息类型。
 */
export function isWebviewMessage<K extends SchemaMessageType>(
    message: ParsedWebviewMessage,
    type: K,
): message is Parsed<K> {
    return message.type === type;
}
