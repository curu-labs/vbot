/**
 * Host → Webview message protocol (single source of truth).
 *
 * Runtime code, hosts (`apps/vscode-extension`, `apps/desktop-shell`), and UI
 * stores consume this closed discriminated union. The wire boundary accepts
 * legacy bare v1 events and versioned v2 envelopes, then normalizes both
 * before dispatch. Batch parsing is bounded and isolates an invalid item
 * instead of dropping every valid sibling.
 */

import type {
    Attachment,
    ErrorUpdate,
    HistoryChatMessage,
    HistorySession,
    HistoryTeammateMessage,
    PermissionMode,
    PermissionRule,
    Session,
    SessionCompleteReason,
    SlashMenuItem,
} from './protocol.js';
import type { ChangeLedgerSnapshotMessage } from './changeLedger.js';
import type { PluginDownloadProgress } from './pluginRegistry.js';
import type { RpcResponseEnvelope } from './rpc/protocol.js';
import {
    decodeRuntimeEventEnvelope,
    encodeRuntimeEventEnvelope,
    type RuntimeEvent,
    type RuntimeEventEnvelope,
    type RuntimeEventEnvelopeVersion,
    type SettingsChangedEvent,
} from '@vcoder/agent-core/runtime';
import {
    BRIDGE_PROTOCOL_VERSION,
    type AgentDefinitionUI,
    type CliPluginRequest,
    type CliPluginsSnapshot,
    type DiffBaseline,
    type EcosystemData,
    type UiLanguage,
} from './webviewMessages.js';

// ── Shared Host → Webview Domain Types ──────────────────────────────────────

/** Per-model picker metadata (mirrors the CLI `/model` picker columns). */
export interface CatalogModelCapabilities {
    supportsVision: boolean;
    /** Human display name, e.g. `Claude Opus 5.5`. */
    displayName?: string;
    contextWindow?: number;
    /** Default-tier context badge, e.g. `328K`. */
    contextBadge?: string;
    /** `[1m]` long-context tier badge when the model offers one, e.g. `1M`. */
    longContextBadge?: string;
    /** `$5/$25` input/output USD per Mtok. */
    priceLabel?: string;
    intelligenceTier?: 'ultra' | 'highest' | 'high' | 'fast';
    /** Gateway-verified effort levels (weakest → strongest); `[]` = no effort. */
    effortLevels?: string[];
}

export type CredentialSource = 'secret' | 'settings' | 'env' | null;

export interface ProviderCatalogEntry {
    id: string;
    name: string;
    models: string[];
    defaultModel?: string;
    smallFastModel?: string;
    /** Flag-ship model prefilled in the plan slot (UI prefill, not a runtime default). */
    planModel?: string;
    /** Provider-wide fallback; mixed fleets may override it per model. */
    supportsVision?: boolean;
    modelCapabilities?: Record<string, CatalogModelCapabilities>;
    /** Env var the panel-saved credential is injected under (display label). */
    credentialEnvName?: string;
    /** Where the current credential comes from, if any. */
    credentialSource: CredentialSource;
}

export interface ProviderCatalogData {
    providers: ProviderCatalogEntry[];
    activeProvider: string;
    activeModel?: string;
    /** Effective plan slot: configured value, or the active provider's planModel prefill. */
    planProvider?: string;
    planModel?: string;
    /** Set when the panel was requested before the webview existed. */
    openSettings?: boolean;
}

export interface DesktopProjectEntry {
    path: string;
    name: string;
    gitBranch?: string | null;
    isGitRepo?: boolean;
    lastOpenedAt: number;
}

export interface DesktopWorktreeEntry {
    path: string;
    branch: string;
    head?: string;
    isMain?: boolean;
    isCurrent?: boolean;
}

export type DesktopDiffBaseline = DiffBaseline;

export interface DesktopGitChangeEntry {
    path: string;
    status: 'modified' | 'created' | 'added' | 'deleted' | 'untracked' | 'renamed';
    staged?: boolean;
}

export interface DesktopLineAttribution {
    startLine: number;
    endLine: number;
    source: 'agent' | 'git' | 'uncommitted';
    label: string;
    detail?: string;
    toolCallId?: string;
    toolName?: string;
    commitHash?: string;
    author?: string;
    timestamp?: string;
}

export interface DesktopFileNote {
    id: string;
    repoRoot: string;
    path: string;
    lineRange: [number, number];
    kind: 'comment' | 'todo' | 'issue' | 'rationale';
    text: string;
    author: 'user' | 'agent';
    sessionId?: string;
    createdAt: number;
}

export interface DesktopWorkspaceActionResult {
    action:
        | 'commit'
        | 'syncWorktree'
        | 'cleanupWorktree'
        | 'discardChanges'
        | 'attachWorktree'
        | 'detachWorktree'
        | 'forkThread';
    ok: boolean;
    message: string;
    timestamp: number;
}

export interface DesktopWorkspaceState {
    workspaceRoot: string;
    workspaceName: string;
    gitBranch: string | null;
    upstreamBranch?: string | null;
    isGitRepo?: boolean;
    recentProjects: DesktopProjectEntry[];
    worktrees: DesktopWorktreeEntry[];
    gitChanges: DesktopGitChangeEntry[];
    upstreamChanges?: DesktopGitChangeEntry[];
    lastTurnChanges?: DesktopGitChangeEntry[];
    projectThreads?: Record<string, HistorySession[]>;
    archivedThreadIds?: string[];
    sessionWorktrees?: Record<string, { path: string; branch: string }>;
    fileNotes?: DesktopFileNote[];
    lastActionResult?: DesktopWorkspaceActionResult | null;
}

export interface MultiBufferDiffItem {
    path: string;
    diff: string;
    diffSource?: string;
    status?: string;
    linesAdded?: number;
    linesRemoved?: number;
}

export interface ReviewStats {
    pending: number;
    accepted: number;
    rejected: number;
    total: number;
}

export interface AuditStatsData {
    totalEvents: number;
    sessionCount: number;
    errorCount: number;
    fileSize: number;
}

export interface EditorContext {
    activeFile: string;
    languageId: string;
    /** 1-based inclusive line range of a non-empty selection */
    selection?: { startLine: number; endLine: number };
}

/** 桌面端内嵌只读查看器载荷（宿主读取文件 / 生成 diff 后回传）。 */
export interface FileViewerData {
    mode: 'file' | 'diff' | 'image';
    /** 展示用路径（与请求一致，通常为工作区相对路径） */
    path: string;
    /** mode=file：文件文本 */
    content?: string;
    /** mode=image：图片 data URL（宿主读取后内联，webview 不直接访问 file://） */
    imageSrc?: string;
    /** 文件字节数（image 模式展示用） */
    size?: number;
    /** Markdown 内引用的本地图片：原始 src → data URL（宿主解析相对路径后内联） */
    assets?: Record<string, string>;
    /** mode=diff：unified diff 文本 */
    diff?: string;
    /** diff 来源：调用方直传 / 当前↔提议 / git HEAD↔工作区 */
    diffSource?: 'provided' | 'proposed' | 'git';
    /** 1-based 闭区间，用于滚动定位与高亮 */
    lineRange?: [number, number];
    /** 内容超过上限被截断 */
    truncated?: boolean;
    /** 提示：无可显示的变更（已退回显示当前文件） */
    notice?: 'noChanges';
    /** 错误码，UI 负责本地化 */
    error?: 'outsideWorkspace' | 'notFound' | 'binary' | 'readFailed' | 'tooLarge';
    errorDetail?: string;
    /** 行级代码归因（AI 工具调用 vs Git Blame vs 本地未提交修改） */
    attributions?: DesktopLineAttribution[];
    /** 当前文件的锚定批注（对齐 Delta note） */
    notes?: DesktopFileNote[];
}

// ── Normalized Host → Webview Messages ──────────────────────────────────────

/** In-process host message. `data` is always normalized, never an envelope. */
export interface RuntimeEventHostMessage {
    type: 'runtimeEvent';
    data: RuntimeEvent;
}
export type RuntimeEventMessage = RuntimeEventHostMessage;

export interface BatchHostMessage {
    type: 'batch';
    messages: HostToWebviewMessage[];
}
export type BatchMessage = BatchHostMessage;

export interface ComposerPrefillHostMessage {
    type: 'prefillComposer';
    data: { text: string; autoSend?: boolean };
}
export type ComposerPrefillMessage = ComposerPrefillHostMessage;

export interface AddChatAttachmentHostMessage {
    type: 'addChatAttachment';
    data: Attachment[];
}
export type AddChatAttachmentMessage = AddChatAttachmentHostMessage;

export interface FileViewerContentHostMessage {
    type: 'fileViewerContent';
    data: FileViewerData;
}
export type FileViewerContentMessage = FileViewerContentHostMessage;

export interface CompleteMessage {
    type: 'complete';
    data: {
        sessionId: string;
        reason: SessionCompleteReason;
        message?: string;
        error?: ErrorUpdate;
        usage?: { inputTokens: number; outputTokens: number };
        durationMs?: number;
        tokenUsage?: unknown;
    };
}

export interface SessionsMessage {
    type: 'sessions';
    data: Session[];
}

export interface CurrentSessionMessage {
    type: 'currentSession';
    data: { sessionId: string | null };
}

export type WorkspaceEntryType = 'file' | 'folder';

/** 工作区条目：文件或文件夹。`relativePath` 以 `/` 分隔，相对工作区根目录。 */
export interface WorkspaceEntry {
    name: string;
    /** 绝对路径 */
    path: string;
    relativePath: string;
    type: WorkspaceEntryType;
}

/** `getWorkspaceEntries` 请求参数：query 按名称/相对路径过滤。 */
export interface WorkspaceEntriesQuery {
    query?: string;
    /** 无搜索词时递归列出工作区，供文件树/全局搜索使用；默认只列根目录。 */
    recursive?: boolean;
}

export interface WorkspaceEntriesMessage {
    type: 'workspaceEntries';
    data: WorkspaceEntry[];
}

export interface FileContentMessage {
    type: 'fileContent';
    data: {
        path: string;
        content: string | null;
        tooLarge?: boolean;
        error?: boolean;
    };
}

export interface SelectionContentMessage {
    type: 'selectionContent';
    data: {
        path: string;
        content: string | null;
        lineRange: [number, number];
    } | null;
}

export interface TerminalOutputMessage {
    type: 'terminalOutput';
    data: { content: string | null };
}

export interface ShowHistoryMessage {
    type: 'showHistory';
    /** 顶栏按钮触发时传 true：若历史抽屉已打开则收起。 */
    toggle?: boolean;
}

/**
 * Host 本地执行了 slash 命令（无模型回合）：复位 Composer 的 loading/压缩态。
 * 排队的 slash 到期执行时带 `queueItemId`（撤掉 webview 乐观添加的 assistant 占位）；
 * `keepLoading` 表示队列里还有后续消息即将开新一轮，保持 loading 避免闪断。
 */
export interface SlashCommandHandledMessage {
    type: 'slashCommandHandled';
    queueItemId?: string;
    keepLoading?: boolean;
}

/**
 * 宿主在 send 流程解析出的 mention 附件（@terminal/@file 展开结果），
 * 按 messageId 合并进对应用户消息，供消息卡展示。
 */
export interface MessageAttachmentsMessage {
    type: 'messageAttachments';
    data: { messageId: string; attachments: Attachment[] };
}

export interface ShowEcosystemMessage {
    type: 'showEcosystem';
}

export interface ShowAgentTeamsMessage {
    type: 'showAgentTeams';
}

export interface UiLanguageMessage {
    type: 'uiLanguage';
    data: { uiLanguage: UiLanguage };
}

export interface WorktreeSessionCreatedMessage {
    type: 'worktreeSessionCreated';
    data: { path: string; branch: string; sessionId: string };
}

export interface EcosystemDataMessage {
    type: 'ecosystemData';
    data: EcosystemData;
}

export interface CliPluginsStateMessage {
    type: 'cliPlugins:state';
    data: CliPluginsSnapshot;
}

export interface CliPluginsBusyMessage {
    type: 'cliPlugins:busy';
    data: { request: CliPluginRequest };
}

export interface CliPluginsResultMessage {
    type: 'cliPlugins:result';
    data: { request: CliPluginRequest; ok: boolean; output: string };
}

export interface PluginRegistryResultMessage {
    type: 'pluginRegistry:result';
    action: 'list' | 'detail' | 'install' | 'uninstall' | 'check-updates' | 'configure';
    data: unknown;
}

export interface PluginRegistryProgressMessage {
    type: 'pluginRegistry:progress';
    data: PluginDownloadProgress;
}

export interface PluginRegistryErrorMessage {
    type: 'pluginRegistry:error';
    action: string;
    error: string;
}

export interface PermissionRulesMessage {
    type: 'permissionRules';
    data: PermissionRule[];
}

export interface PermissionRequestMessage {
    type: 'permissionRequest';
    data: {
        requestId: string;
        sessionId: string;
        toolCallId: string;
        toolName: string;
        toolInput: Record<string, unknown>;
        metadata?: {
            riskLevel?: 'low' | 'medium' | 'high';
            summary?: string;
            command?: string;
            filePath?: string;
        };
    };
}

export interface HistorySessionsMessage {
    type: 'historySessions';
    data: HistorySession[];
    /** 分页响应才带：offset 为本页请求游标，offset>0 时追加到现有列表。 */
    page?: {
        offset: number;
        nextOffset: number;
        hasMore: boolean;
        /** 原样回传刷新批次，包含失败响应。 */
        requestId?: string;
        /** 读取失败时保留已有列表，只结束当前批次的加载。 */
        failed?: boolean;
    };
}

export interface HistoryMessagesMessage {
    type: 'historyMessages';
    data: HistoryChatMessage[];
    sessionId: string;
    teamMessages?: HistoryTeammateMessage[];
    permissionMode?: PermissionMode;
    /** 宿主以最新快照权威替换本地会话状态（例如断线重连追平后），不再保留旧 live 残片。 */
    replaceLive?: boolean;
    /** 分页响应才带；旧宿主不带时视为整段已加载。 */
    page?: {
        hasMore: boolean;
        /** 本页最早一条消息的 id，下一次请求更早消息时作为 before 传回。 */
        before?: string;
        /** 本页是更早的消息（请求带了 before），应前插而不是替换。 */
        prepend?: boolean;
        /** 本次请求的 before 原样回传，用于丢弃过期响应。 */
        requestBefore?: string;
        /** 更早一页读取失败：保留已加载内容，只结束加载状态。 */
        failed?: boolean;
    };
}

export interface ErrorMessage {
    type: 'error';
    data: {
        title?: string;
        message: string;
        action?: {
            label: string;
            command: string;
        };
    };
}

export interface SettingsChangedMessage {
    type: 'settingsChanged';
    /** 事件所属会话；缺省表示宿主级变更（作用于当前会话）。 */
    sessionId?: string;
    data: SettingsChangedEvent['settings'] & {
        planMode?: boolean;
        fastMode?: boolean;
        bypassPermissionsAvailable?: boolean;
        /** 宿主按 vcoder.permissionMode / settings.json 解析出的新会话默认模式。 */
        defaultPermissionMode?: PermissionMode;
        modelRoles?: Record<string, { provider?: string; model?: string }>;
    };
}

export type MgmtTabId = 'general' | 'providers' | 'plugins' | 'mcp' | 'permissions';

export interface ShowSettingsMessage {
    type: 'showSettings';
    tab?: MgmtTabId;
    /** 顶栏按钮触发时传 true：若管理抽屉已打开则收起。 */
    toggle?: boolean;
}

export interface OpenModelPickerMessage {
    type: 'openModelPicker';
}

export interface GeneralSettingsData {
    defaultPermissionMode?: PermissionMode;
    autoOpenChangesEditor?: boolean;
    ideEnabled?: boolean;
    ssoStatus?: {
        signedIn: boolean;
        accountLabel?: string;
    };
}

export interface GeneralSettingsMessage {
    type: 'generalSettings';
    data: GeneralSettingsData;
}

export interface ProviderCatalogMessage {
    type: 'providerCatalog';
    data: ProviderCatalogData;
}

/** 宿主 → webview：打开用量面板（/cost /usage 命令）。 */
export interface ShowUsageMessage {
    type: 'showUsage';
}

export interface ReviewStatsMessage {
    type: 'reviewStats';
    data: { sessionId: string; stats: ReviewStats };
}

export interface AuditStatsMessage {
    type: 'auditStats';
    data: AuditStatsData;
}

/** 宿主 → webview：开启 / 关闭 webview 侧性能采样（vcoder.perf.enabled）。 */
export interface PerfConfigMessage {
    type: 'perfConfig';
    data: { enabled: boolean; windowMs?: number };
}

export interface EditorContextMessage {
    type: 'editorContext';
    data: EditorContext | null;
}

export interface SkillItemsMessage {
    type: 'skillItems';
    data: SlashMenuItem[];
}

/** 宿主 → webview：自定义 agent 定义列表（.vcoder/agents/*.md）。 */
export interface AgentDefinitionsMessage {
    type: 'agentDefinitions';
    data: AgentDefinitionUI[];
}

export interface DesktopWorkspaceStateMessage {
    type: 'desktopWorkspaceState';
    data: DesktopWorkspaceState;
}

export interface MultiBufferDiffsMessage {
    type: 'multiBufferDiffs';
    data: {
        baseline: DiffBaseline;
        files: MultiBufferDiffItem[];
    };
    files?: MultiBufferDiffItem[];
}

export interface RestoreSessionResultMessage {
    type: 'restoreSessionResult';
    data: { success: boolean; error?: string };
}

export interface DesktopMenuActionMessage {
    type: 'desktopMenuAction';
    action: string;
}

export interface FileAttributionMessage {
    type: 'fileAttribution';
    data: {
        path: string;
        attributions: DesktopLineAttribution[];
    };
}

export type HostToWebviewMessage =
    | RuntimeEventHostMessage
    | BatchHostMessage
    | ComposerPrefillHostMessage
    | AddChatAttachmentHostMessage
    | FileViewerContentHostMessage
    | CompleteMessage
    | SessionsMessage
    | CurrentSessionMessage
    | WorkspaceEntriesMessage
    | FileContentMessage
    | SelectionContentMessage
    | TerminalOutputMessage
    | ShowHistoryMessage
    | SlashCommandHandledMessage
    | MessageAttachmentsMessage
    | ShowEcosystemMessage
    | ShowAgentTeamsMessage
    | UiLanguageMessage
    | WorktreeSessionCreatedMessage
    | EcosystemDataMessage
    | CliPluginsStateMessage
    | CliPluginsBusyMessage
    | CliPluginsResultMessage
    | PluginRegistryResultMessage
    | PluginRegistryProgressMessage
    | PluginRegistryErrorMessage
    | PermissionRulesMessage
    | PermissionRequestMessage
    | HistorySessionsMessage
    | HistoryMessagesMessage
    | ErrorMessage
    | SettingsChangedMessage
    | ShowSettingsMessage
    | OpenModelPickerMessage
    | GeneralSettingsMessage
    | ProviderCatalogMessage
    | ShowUsageMessage
    | ReviewStatsMessage
    | AuditStatsMessage
    | PerfConfigMessage
    | EditorContextMessage
    | SkillItemsMessage
    | AgentDefinitionsMessage
    | ChangeLedgerSnapshotMessage
    | DesktopWorkspaceStateMessage
    | MultiBufferDiffsMessage
    | RestoreSessionResultMessage
    | DesktopMenuActionMessage
    | FileAttributionMessage
    | RpcResponseEnvelope;

export type ExtensionMessage = HostToWebviewMessage;

// ── Serialized wire messages ────────────────────────────────────────────────

export interface RuntimeEventWireHostMessage {
    type: 'runtimeEvent';
    data: RuntimeEventEnvelope;
    [key: string]: unknown;
}

export interface BatchWireHostMessage {
    type: 'batch';
    messages: HostToWebviewWireMessage[];
    [key: string]: unknown;
}

export type HostToWebviewWireMessage =
    | RuntimeEventWireHostMessage
    | BatchWireHostMessage
    | Exclude<HostToWebviewMessage, RuntimeEventHostMessage | BatchHostMessage>;

/** Encode only runtime-event payloads; all other host messages stay unchanged. */
export function encodeHostMessageForWire(
    message: HostToWebviewMessage,
    version: RuntimeEventEnvelopeVersion,
): HostToWebviewWireMessage {
    if (message.type === 'runtimeEvent') {
        return {
            ...message,
            data: encodeRuntimeEventEnvelope(message.data, version),
        };
    }
    if (message.type === 'batch') {
        return {
            ...message,
            messages: message.messages.map((entry) => encodeHostMessageForWire(entry, version)),
        };
    }
    return message;
}

/**
 * Select the highest mutually supported RuntimeEvent envelope version.
 * Missing, malformed, or non-overlapping capability lists fail safe to v1.
 */
export function negotiateRuntimeEventEnvelopeVersion(
    advertisedVersions: unknown,
): RuntimeEventEnvelopeVersion {
    if (!Array.isArray(advertisedVersions)) return 1;
    return advertisedVersions.includes(2) ? 2 : 1;
}

/** Build the single wire message emitted by a MessageQueue flush. */
export function encodeHostMessagesForWire(
    messages: readonly HostToWebviewMessage[],
    version: RuntimeEventEnvelopeVersion,
): HostToWebviewWireMessage {
    const message: HostToWebviewMessage = messages.length === 1
        ? messages[0]
        : { type: 'batch', messages: [...messages] };
    return encodeHostMessageForWire(message, version);
}

// ── Version stamping ────────────────────────────────────────────────────────

export function stampHostMessage<T extends { type: string }>(
    message: T,
): T & { _protocol: number } {
    return { ...message, _protocol: BRIDGE_PROTOCOL_VERSION };
}

// ── Runtime validation and normalization ───────────────────────────────────

export type ParseHostMessageResult =
    | {
        ok: true;
        /** A single normalized message. Batch children are normalized by normalizeHostMessages. */
        message: HostToWebviewMessage;
        runtimeEventVersion?: RuntimeEventEnvelopeVersion;
        protocolMismatch?: { expected: number; actual: number };
    }
    | { ok: false; error: string };

export interface HostMessageDiagnostic {
    path: string;
    error: string;
}

export interface NormalizeHostMessagesResult {
    /** Ordered, normalized, non-batch messages safe to dispatch to UI consumers. */
    messages: HostToWebviewMessage[];
    diagnostics: HostMessageDiagnostic[];
    protocolMismatches: Array<{ expected: number; actual: number }>;
}

export const MAX_HOST_BATCH_MESSAGES = 50;
const MAX_HOST_BATCH_DEPTH = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function protocolMismatchFor(raw: Record<string, unknown>) {
    const protocol = raw._protocol;
    return typeof protocol === 'number' && protocol !== BRIDGE_PROTOCOL_VERSION
        ? { expected: BRIDGE_PROTOCOL_VERSION, actual: protocol }
        : undefined;
}

/** Validate and normalize one envelope. */
export function parseHostMessage(raw: unknown): ParseHostMessageResult {
    if (!isRecord(raw)) {
        return { ok: false, error: 'host message is not an object' };
    }
    const type = raw.type;
    if (typeof type !== 'string' || type.length === 0) {
        return { ok: false, error: 'host message has no string type' };
    }

    const protocolMismatch = protocolMismatchFor(raw);

    if (type === 'runtimeEvent') {
        const decoded = decodeRuntimeEventEnvelope(raw.data);
        if (decoded.kind === 'error') {
            return { ok: false, error: `invalid runtimeEvent data: ${decoded.reason}` };
        }
        return {
            ok: true,
            message: { ...raw, type: 'runtimeEvent', data: decoded.event } as RuntimeEventHostMessage,
            runtimeEventVersion: decoded.version,
            protocolMismatch,
        };
    }

    if (type === 'batch') {
        if (!Array.isArray(raw.messages)) {
            return { ok: false, error: "host message 'batch' is missing required array field 'messages'" };
        }
        return {
            ok: true,
            message: raw as unknown as BatchHostMessage,
            protocolMismatch,
        };
    }

    return {
        ok: true,
        message: raw as unknown as HostToWebviewMessage,
        protocolMismatch,
    };
}

/**
 * Parse a single message or batch into ordered normalized messages.
 *
 * A malformed child is reported and skipped without dropping valid siblings.
 * Nested batches beyond the single host batching layer are rejected, and a
 * maliciously oversized batch is truncated at the sender's configured limit.
 */
export function normalizeHostMessages(
    raw: unknown,
    maxBatchMessages = MAX_HOST_BATCH_MESSAGES,
): NormalizeHostMessagesResult {
    const messages: HostToWebviewMessage[] = [];
    const diagnostics: HostMessageDiagnostic[] = [];
    const protocolMismatches: Array<{ expected: number; actual: number }> = [];

    const visit = (value: unknown, depth: number, path: string) => {
        const parsed = parseHostMessage(value);
        if (!parsed.ok) {
            diagnostics.push({ path, error: parsed.error });
            return;
        }
        if (parsed.protocolMismatch) protocolMismatches.push(parsed.protocolMismatch);

        if (parsed.message.type !== 'batch') {
            messages.push(parsed.message);
            return;
        }

        if (depth >= MAX_HOST_BATCH_DEPTH) {
            diagnostics.push({ path, error: 'nested host message batch exceeds maximum depth' });
            return;
        }

        const entries = parsed.message.messages as unknown[];
        if (entries.length > maxBatchMessages) {
            diagnostics.push({
                path,
                error: `host message batch exceeds maximum size ${maxBatchMessages}`,
            });
        }
        entries.slice(0, maxBatchMessages).forEach((entry, index) => {
            visit(entry, depth + 1, `${path}.messages[${index}]`);
        });
    };

    visit(raw, 0, '$');
    return { messages, diagnostics, protocolMismatches };
}
