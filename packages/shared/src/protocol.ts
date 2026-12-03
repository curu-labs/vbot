/**
 * VCoder Protocol Types
 */

import type { BashTrustDuration, BashTrustInput, BashTrustScope, ExternalPermissionMode } from '@vcoder/agent-core/permissions';
// Bash 两级信任类型随协议导出，webview 不直接依赖 agent-core。
export type { BashTrustDuration, BashTrustInput, BashTrustScope };
// ErrorCode 的唯一定义在 agent-core（ErrorEvent 的 code 字段用它做类型约束），
// 这里 re-export 保持既有 import 路径不变。
export type { ErrorCode } from '@vcoder/agent-core/runtime';
import type { ErrorCode } from '@vcoder/agent-core/runtime';

export type {
    PluginManifest,
    PluginRegistryItem,
    PluginRegistryDetail,
    PluginVersionInfo,
    PluginRegistryListParams,
    PluginRegistryListResult,
    InstalledPlugin,
    PluginDownloadProgress,
    PluginRegistryConfig,
} from './pluginRegistry';

// =============================================================================
// Session & Attachment Domain Types
// =============================================================================

export interface Session {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
}

/**
 * MCP Server configuration for agent injection.
 */
export interface McpServerConfig {
    /** Server type: stdio, http, or sse */
    type: 'stdio' | 'http' | 'sse';
    /** Server URL (for http/sse) */
    url?: string;
    /** Command to start server (for stdio) */
    command?: string;
    /** Arguments for command (for stdio) */
    args?: string[];
    /** Environment variables (for stdio) */
    env?: Record<string, string>;
    /** Server name/identifier */
    name?: string;
    /** HTTP headers (for http/sse, e.g. auth tokens) */
    headers?: Record<string, string>;
}

export interface Attachment {
    type: 'folder' | 'file' | 'selection' | 'image' | 'terminal';
    path?: string;
    content?: string;
    name?: string;
    /** selection only: 1-based inclusive line range; `end` is omitted when only a start line is known. */
    lineRange?: { start: number; end?: number };
    /** Approximate content size in bytes (display only; set by host echo / history). */
    sizeBytes?: number;
}

// =============================================================================
// Settings & Providers
// =============================================================================

export interface CustomProviderConfig {
    /** Provider adapter type. Currently expects Anthropic-compatible message APIs. */
    type?: string;
    /** Provider API base URL. */
    baseURL?: string;
    /** Provider API base URL. Alias for baseURL. */
    baseUrl?: string;
    /** Direct provider API key. Prefer apiKeyEnv or authTokenEnv for shared configs. */
    apiKey?: string;
    /** Environment variable containing the API key. */
    apiKeyEnv?: string;
    /** Environment variable containing an auth token, preferred over apiKeyEnv. */
    authTokenEnv?: string;
    /** Provider-specific default model. */
    defaultModel?: string;
    /** Concrete provider model IDs available for selection. */
    models?: string[];
    /** Declared default context window (tokens) for this provider's models. */
    contextWindow?: number;
    /** Declared per-model context window overrides (tokens). */
    contextWindows?: Record<string, number>;
}

export type CustomProviderMap = Record<string, CustomProviderConfig>;

/**
 * Permission modes a user may set.
 *
 * Derived from `@vcoder/agent-core/permissions` (`EXTERNAL_PERMISSION_MODES`)
 * so the WebView, the host runtime and the CLI share one list. agent-core also
 * knows the gated internal modes (`auto`, `bubble`), which are intentionally not
 * part of this type — see `isPermissionModeAvailable`.
 */
export type PermissionMode = ExternalPermissionMode;

/** Reasoning-effort levels a host may request; mapped onto provider thinking params. */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'auto';

// =============================================================================
// UI Metadata Types (used by RuntimeEvent payloads and UI components)
// =============================================================================

export interface ContextDetailUpdate {
    model: string;
    lastOutputTokenLimit?: number;
    usedTokens: number;
    contextWindow: number;
    percentage: number;
    cacheReadTokens?: number;
    cacheCreationTokens?: number;
    autoCompactThreshold?: number;
    categories: Array<{
        name: string;
        tokens: number;
        percentage: number;
    }>;
}

export interface CostDetailUpdate {
    totalCost: number;
    currency: string;
    inputTokens: number;
    outputTokens: number;
    inputCost: number;
    outputCost: number;
    model: string;
}

export interface PersistentSessionInfo {
    sessionId: string;
    runtimeSessionId: string | null;
    state: 'idle' | 'processing' | 'waiting' | 'closed' | 'restarting';
    messageCount: number;
    totalUsage: { inputTokens: number; outputTokens: number };
    startedAt: number;
    lastActivityAt: number;
    idleTimeoutMs: number;
}

export interface FileChangeUpdate {
    type: 'created' | 'modified' | 'deleted';
    path: string;
    diff?: string;
    /**
     * Proposed full file content (when available from the CLI).
     * When present, the extension can render a real VSCode diff and apply changes locally.
     */
    content?: string;
    proposed: boolean;
    /** Session ID (used when clearing pending changes) */
    sessionId?: string;
}

export interface Task {
    id: string;
    title: string;
    status: 'pending' | 'in_progress' | 'completed' | 'failed';
    /** Present-continuous phrase for active step display in Working status bar (CLI parity). */
    activeForm?: string;
    children?: Task[];
}

export interface SubagentRunUpdate {
    id: string;
    title: string;
    subagentType?: string;
    status: 'running' | 'completed' | 'failed';
    parentTaskId?: string;
    /** Parent Agent tool_use id; UI binds the card to that call instead of by position. */
    toolUseId?: string;
    input?: Record<string, unknown>;
    result?: unknown;
    error?: string;
    /** Timestamp (ms) when the subagent started running */
    startedAt?: number;
    /** Timestamp (ms) when the subagent completed or failed */
    completedAt?: number;
    /** 来源徽标（built-in / project，UI `.a-type` 显示；后端未发则省略） */
    source?: string;
    /** 所用模型（UI `.a-model` 显示；后端未发则省略） */
    model?: string;
}

export interface SlashMenuItem {
    name: string;
    source: 'builtin' | 'global' | 'workspace' | 'plugin';
    description?: string;
    category?: 'context' | 'mode' | 'review' | 'session' | 'automation' | 'config' | 'skills' | 'commands';
    risk?: 'low' | 'medium' | 'high';
    scope?: 'context' | 'session' | 'workspace' | 'changes' | 'automation' | 'config';
    shortcut?: string;
}

export interface ErrorUpdate {
    code: ErrorCode;
    message: string;
    /** Technical details for debugging */
    details?: string;
    /** Whether the error is recoverable */
    recoverable?: boolean;
    /** Suggested action to recover */
    action?: {
        label: string;
        command: string;
    };
    /** Related tool call ID (if applicable) */
    toolCallId?: string;
    /** 断流重连次数（CONNECTION_LOST；UI 优先于文案正则解析） */
    reconnectAttempt?: number;
}

export type ConfirmationType =
    | 'bash'
    | 'file_write'
    | 'file_delete'
    | 'plan'
    | 'mcp'
    | 'dangerous'
    | 'user_question';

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

/**
 * 审批卡片上用户选择的 Bash 信任：时长 + 范围。
 * 规则内容由宿主按审批快照重新计算，不采信 webview 传来的规则（custom 除外，仍需校验）。
 */
export interface BashTrustSelection {
    duration: BashTrustDuration;
    scope: BashTrustScope;
    /** scope 为 custom 时的规则内容（如 `npm run:*`）。 */
    customRule?: string;
}

// =============================================================================
// Session Complete Notification
// =============================================================================
export type SessionCompleteReason =
    | 'completed' // Normal completion
    | 'cancelled' // User cancelled
    | 'error' // Terminated due to error
    | 'timeout' // Timeout
    | 'max_turns_reached' // Max conversation turns reached
    | 'blocking'; // Terminated at a blocking limit (e.g. context window full)

// =============================================================================
// History API (Read-only access to VCoder runtime transcripts)
// =============================================================================

/**
 * Historical session metadata, read from ~/.vcoder/projects/<projectKey>/*.jsonl files.
 */
export interface HistorySession {
    /** Session ID (derived from jsonl filename) */
    id: string;
    /** Title derived from first user message */
    title: string;
    /** ISO timestamp of first event */
    createdAt: string;
    /** ISO timestamp of last event */
    updatedAt: string;
    /** Project key (derived from workspace path) */
    projectKey: string;
}

/**
 * A single tool call within a history message
 */
export interface HistoryToolCall {
    id: string;
    name: string;
    input?: Record<string, unknown>;
    result?: unknown;
    error?: string;
    status: 'completed' | 'failed';
    /**
     * Set on tool calls that ran inside a subagent (restored from its
     * `subagents/agent-<id>.jsonl`). Same value the live path stamps: the run id
     * (`SubagentRunUpdate.id`), so the UI groups them under the Agent card.
     */
    parentToolUseId?: string;
    /**
     * Set on an Agent/Task tool call whose subagent transcript was restored: the
     * run the UI binds to this call (`run.toolUseId === id`). Display-only
     * reconstruction — a background agent is reported by its final snapshot.
     */
    subagentRun?: SubagentRunUpdate;
}

/**
 * Ordered content blocks for history replay.
 * Preserves the original block order (text/thinking/tool_use) from the transcript.
 */
export type HistoryContentBlock =
    | { type: 'text'; content: string }
    | { type: 'thought'; content: string; isComplete: boolean }
    | { type: 'tools'; toolCallIds: string[] };

/**
 * Unified chat message format for history replay.
 * Converted from VCoder runtime JSONL events.
 */
export interface HistoryChatMessage {
    /** Unique message ID */
    id: string;
    /** Message role. 'system' carries system rows like the compaction summary root. */
    role: 'user' | 'assistant' | 'system';
    /** Text content shown to the user (displayContent when available). */
    content: string;
    /** Attachments or structured references are present; v1 editing is disabled. */
    structuredInput?: boolean;
    /** Attachment metadata (no content — bodies are not persisted to transcripts). */
    attachments?: Attachment[];
    /** Thinking content (from thinking blocks) */
    thought?: string;
    /** Tool calls (from tool_use/tool_result blocks) */
    toolCalls?: HistoryToolCall[];
    /** Ordered blocks for consistent UI replay */
    contentBlocks?: HistoryContentBlock[];
    /** ISO timestamp */
    timestamp?: string;
    /** Structured system event carried by a 'system' row (currently only the compaction summary). */
    systemEvent?: { type: 'context_compacted' };
}

/**
 * Teammate message extracted from history transcripts.
 * These are internal agent-team messages stored as `<teammate-message>` XML in user events.
 */
export interface HistoryTeammateMessage {
    teammateId: string;
    color?: string;
    summary?: string;
    content: string;
    timestamp?: string;
}

/** webview 打开历史会话时每页的消息条数（尾页优先，向前加载）。 */
export const HISTORY_PAGE_MESSAGES = 200;

/** 历史会话分页游标（尾页优先，向前翻）。 */
export interface HistoryLoadPage {
    /** 本页之前还有更早的消息。 */
    hasMore: boolean;
    /** 本页最早一条消息的 id；作为下一次请求的 `before` 传回。 */
    before?: string;
}

/** 历史会话分页参数；都不传时返回整段（旧行为）。 */
export interface HistoryLoadOptions {
    /** 每页消息条数（按轮次边界取整，单轮超过时整轮返回）。 */
    limit?: number;
    /** 只返回此 id 之前的消息；缺省为尾页。 */
    before?: string;
}

export interface HistoryLoadResult {
    messages: HistoryChatMessage[];
    teamMessages?: HistoryTeammateMessage[];
    /** Permission mode active at the end of the session (read-only display; absent when unknown). */
    permissionMode?: PermissionMode;
    /** 仅分页请求（传了 limit）才有。 */
    page?: HistoryLoadPage;
}

export interface PermissionRule {
    id: string;
    toolName?: string;
    pattern?: string;
    action: 'allow' | 'deny';
    createdAt: string;
    updatedAt: string;
    expiresAt?: string;
    description?: string;
}

// =============================================================================
// Host LSP Bridge Contracts (used by VSCode LspService)
// =============================================================================

export interface LspGoToDefinitionParams {
    /** Absolute file path */
    filePath: string;
    /** Line number (1-indexed) */
    line: number;
    /** Column number (0-indexed) */
    character: number;
    /** Session ID for access control */
    sessionId?: string;
}

export interface LspGoToDefinitionResult {
    /** Definition location */
    uri?: string;
    /** Line number (1-indexed) */
    line?: number;
    /** Column number (0-indexed) */
    character?: number;
    /** Text range around definition */
    range?: {
        start: { line: number; character: number };
        end: { line: number; character: number };
    };
}

export interface LspFindReferencesParams {
    /** Absolute file path */
    filePath: string;
    /** Line number (1-indexed) */
    line: number;
    /** Column number (0-indexed) */
    character: number;
    /** Session ID for access control */
    sessionId?: string;
}

export interface LspFindReferencesResult {
    /** Array of reference locations */
    references: Array<{
        uri: string;
        line: number;
        character: number;
        range?: {
            start: { line: number; character: number };
            end: { line: number; character: number };
        };
    }>;
}

export interface LspHoverParams {
    /** Absolute file path */
    filePath: string;
    /** Line number (1-indexed) */
    line: number;
    /** Column number (0-indexed) */
    character: number;
    /** Session ID for access control */
    sessionId?: string;
}

export interface LspHoverResult {
    /** Hover text/markdown content */
    content?: string;
    /** Documentation string */
    documentation?: string;
}

export interface LspDiagnosticsParams {
    /** Absolute file path (optional, if not provided, get workspace diagnostics) */
    filePath?: string;
    /** Session ID for access control */
    sessionId?: string;
}

export interface LspDiagnostic {
    /** Diagnostic severity */
    severity: 1 | 2 | 3 | 4; // Error, Warning, Info, Hint
    /** Diagnostic message */
    message: string;
    /** Source (e.g., 'TypeScript', 'ESLint') */
    source?: string;
    /** Code */
    code?: string | number;
    /** File location */
    uri: string;
    /** Start position */
    range: {
        start: { line: number; character: number };
        end: { line: number; character: number };
    };
}

export interface LspDiagnosticsResult {
    /** Array of diagnostics */
    diagnostics: LspDiagnostic[];
}

// =============================================================================
// Execution Summary & Agent Team Types
// =============================================================================

export interface ExecutionSummaryUpdate {
    /** Files modified during this turn */
    filesModified: string[];
    /** Files created during this turn */
    filesCreated: string[];
    /** Files deleted during this turn */
    filesDeleted: string[];
    /** Tools used with invocation counts */
    toolsUsed: Array<{ name: string; count: number }>;
    /** Number of errors encountered */
    errors: number;
    /** Token usage for this turn */
    usage?: { inputTokens: number; outputTokens: number };
    /** Duration of this turn in milliseconds */
    durationMs?: number;
}

export interface TeamMemberInfo {
    name: string;
    agentId: string;
    agentType?: string;
    model?: string;
    color?: string;
    status: 'pending' | 'starting' | 'running' | 'idle' | 'stopped' | 'failed' | 'timeout';
    sessionId?: string;
}

export interface TeamUpdate {
    teamName: string;
    description?: string;
    leadSessionId: string;
    members: TeamMemberInfo[];
    status: 'created' | 'member_added' | 'member_status_changed' | 'disbanded';
}

// =============================================================================
// Metrics Types
// =============================================================================

export interface MetricsQueryParams {
    timeRange: { from: number; to: number };
    userId?: string;
    sessionId?: string;
    groupBy?: 'day' | 'week' | 'session';
}

export interface MetricsQueryResult {
    summary: {
        totalSessions: number;
        totalTurns: number;
        totalDurationMs: number;
        totalInputTokens: number;
        totalOutputTokens: number;
        totalCost: number;
        currency: string;
        codeGenerated: { linesAdded: number; linesRemoved: number };
        fileDecisions: { accepted: number; rejected: number; acceptRate: number };
    };
    timeline?: Array<{
        period: string;
        inputTokens: number;
        outputTokens: number;
        cost: number;
        linesAdded: number;
        acceptRate: number;
        sessions: number;
    }>;
}
