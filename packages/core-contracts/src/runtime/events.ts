/**
 * Unified Runtime Event Model
 * All runtimes (CLI, Server, VSCode, Desktop) emit these events.
 * UI consumes these events directly — no intermediate format.
 */

import type { ModelRole } from '../models/index.js';

// ─── Base fields ────────────────────────────────────────────────────────────

interface BaseEvent {
  sessionId: string;
  timestamp: number;
  /**
   * Instance generation of the session that produced the event (envelope v2
   * extension). A session id can be reused by a replacement instance; the
   * generation tells their events apart. Hosts that implement it stamp every
   * event; consumers drop events whose generation is older than the newest
   * one seen for the session. Absent only on hosts that predate the field.
   */
  generation?: number;
}

// ─── Core streaming events ──────────────────────────────────────────────────

export interface TextDeltaEvent extends BaseEvent {
  type: 'text_delta';
  text: string;
}

export interface ThinkingDeltaEvent extends BaseEvent {
  type: 'thinking_delta';
  text: string;
  isComplete?: boolean;
  /** 该段思考耗时（秒，UI 显示 "Thought for {seconds}s"；后端未发则省略） */
  seconds?: number;
  /** 该段思考 token 数（UI 显示 "{tokens} tokens"；后端未发则省略） */
  tokens?: string;
}

export interface ToolUseEvent extends BaseEvent {
  type: 'tool_use';
  toolCall: {
    id: string;
    name: string;
    input: Record<string, unknown>;
    status?: 'pending' | 'running' | 'completed' | 'failed';
    parentToolUseId?: string;
    /** 是否默认展开 detail（fixture/契约字段，后端未发则省略） */
    open?: boolean;
  };
}

export interface ToolResultEvent extends BaseEvent {
  type: 'tool_result';
  toolResult: {
    id: string;
    content: string | Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
}

export interface TokenUsageEvent extends BaseEvent {
  type: 'token_usage';
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheCreationInputTokens?: number;
    cacheReadInputTokens?: number;
  };
}

// ─── Permission / Confirmation ──────────────────────────────────────────────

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

export interface PermissionRequestEvent extends BaseEvent {
  type: 'permission_request';
  request: {
    id: string;
    toolName: string;
    toolInput: Record<string, unknown>;
    message?: string;
  };
}

/** 挂起的审批被宿主自动放行（如新授权规则已覆盖它），卡片应撤下且不再应答。 */
export interface PermissionResolvedEvent extends BaseEvent {
  type: 'permission_resolved';
  request: { id: string };
}

export interface ConfirmationRequestEvent extends BaseEvent {
  type: 'confirmation_request';
  request: {
    id: string;
    /** Host-stamped per-prompt nonce; the answer must echo it (stale-card guard). */
    confirmationId?: string;
    confirmationType: ConfirmationType;
    toolCallId: string;
    summary: string;
    details?: {
      command?: string;
      filePath?: string;
      diff?: string;
      content?: string;
      tasks?: Array<{ id: string; title: string; status: string; children?: unknown[] }>;
      planSummary?: string;
      riskLevel?: 'low' | 'medium' | 'high';
      riskReasons?: string[];
      outboundRequest?: {
        destination: string;
        query: string;
        allowedDomains?: string[];
        blockedDomains?: string[];
        maxResults: number;
      };
      /** Bash 两级信任（时长 → 范围）的输入；缺省时卡片不提供信任选项。 */
      bashTrust?: { exactRuleContent: string; families: string[]; prefixRule?: string };
      question?: string;
      questionOptions?: Array<string | QuestionOption>;
      questions?: UserQuestion[];
    };
  };
}

// ─── State / lifecycle ──────────────────────────────────────────────────────

export interface StateChangeEvent extends BaseEvent {
  type: 'state_change';
  state: 'idle' | 'thinking' | 'tool_executing' | 'waiting_permission' | 'error';
}

/**
 * Canonical set of error codes emitted across runtimes.
 * Defined here (not in @vcoder/shared) because shared re-exports these event
 * types from agent-core — the dependency direction forbids the reverse.
 */
export type ErrorCode =
  | 'AGENT_CRASHED'
  | 'CONNECTION_LOST'
  | 'TOOL_TIMEOUT'
  | 'TOOL_FAILED'
  | 'PERMISSION_DENIED'
  | 'SESSION_CANCELLED'
  | 'RATE_LIMITED'
  | 'CONTEXT_TOO_LARGE'
  | 'INVALID_REQUEST'
  | 'UNKNOWN_ERROR'
  | 'CLI_ERROR'
  | 'AUTH_REQUIRED'
  | 'CLI_NOT_FOUND'
  | 'PREFLIGHT_FAILED'
  | 'PERSISTENT_SESSION_CLOSED'
  | 'HOT_RESTART_FAILED'
  | 'MODEL_ERROR'
  | 'COMPACT_ERROR'
  | 'SESSION_BUSY'
  | 'NO_MESSAGES_TO_COMPACT'
  | 'MCP_CONNECTION_ERROR'
  | 'UNSUPPORTED_IMAGE_INPUT'
  | 'ATTACHMENT_ERROR';

export interface ErrorEvent extends BaseEvent {
  type: 'error';
  error: {
    code?: ErrorCode;
    message: string;
    details?: string;
    recoverable?: boolean;
    action?: { label: string; command: string };
    toolCallId?: string;
    /** 断流重连次数（CONNECTION_LOST；UI 不再从文案里正则解析） */
    reconnectAttempt?: number;
  };
}

export interface SessionBoundEvent extends BaseEvent {
  type: 'session_bound';
  runtimeSessionId?: string;
}

export interface SessionCompleteEvent extends BaseEvent {
  type: 'session_complete';
  reason: 'completed' | 'cancelled' | 'error' | 'timeout' | 'max_turns_reached' | 'blocking';
  /** Model steps taken in this turn, when the loop reported it. */
  turnCount?: number;
  message?: string;
  error?: ErrorEvent['error'];
  usage?: { inputTokens: number; outputTokens: number };
}

// ─── File changes ───────────────────────────────────────────────────────────

export interface FileChangeEvent extends BaseEvent {
  type: 'file_change';
  change: {
    changeType: 'created' | 'modified' | 'deleted';
    path: string;
    diff?: string;
    content?: string;
    proposed: boolean;
    conflict?: boolean;
  };
}

// ─── MCP ────────────────────────────────────────────────────────────────────

export interface McpCallEvent extends BaseEvent {
  type: 'mcp_call';
  call: {
    id: string;
    server: string;
    tool: string;
    input: Record<string, unknown>;
    status: 'pending' | 'running' | 'completed' | 'failed';
    result?: unknown;
    error?: string;
  };
}

// ─── Task / Subagent ────────────────────────────────────────────────────────

export interface TaskListEvent extends BaseEvent {
  type: 'task_list';
  tasks: Array<{ id: string; title: string; status: string; activeForm?: string; children?: unknown[] }>;
  currentTaskId?: string;
}

/** A Brief/SendUserMessage delivery — surfaced as assistant text in the UI. */
export interface UserMessageEvent extends BaseEvent {
  type: 'user_message';
  message: string;
  status?: 'normal' | 'proactive';
  attachments?: string[];
}

export interface SubagentRunEvent extends BaseEvent {
  type: 'subagent_run';
  run: {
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
    startedAt?: number;
    completedAt?: number;
  };
}

/**
 * 后台 shell 任务（Bash/PowerShell run_in_background、workflow 脚本）的
 * 状态变化：启动与终态（completed/failed/killed）各发一次，UI 据此提示
 * 后台任务完成。server 侧由 backgroundShellTasks 驱动。
 */
export interface BackgroundShellTaskEvent extends BaseEvent {
  type: 'background_shell_task';
  task: {
    id: string;
    command: string;
    status: 'running' | 'completed' | 'failed' | 'killed';
    outputPath?: string;
    exitCode?: number;
    error?: string;
    startedAt?: number;
    completedAt?: number;
    /** The command was started in the foreground and moved to the background. */
    autoBackgrounded?: boolean;
  };
  /**
   * Terminal event only: the completion was delivered to the model inside a
   * running turn, so hosts need not start a follow-up turn for it.
   */
  notifiedInTurn?: boolean;
}

/**
 * A message queued with `enqueueMidTurnMessage` reached the model at a
 * tool-batch boundary of the running turn.
 */
export interface QueuedMessageDeliveredEvent extends BaseEvent {
  type: 'queued_message_delivered';
  origin: string;
  text: string;
  /**
   * Queue item id of the delivered message, when it was enqueued with one
   * (`queueEnqueue`). Lets a UI replace its queue row with the user message
   * card under the same identity.
   */
  queueItemId?: string;
}

/** One row of the host-visible message queue (see `QueueChangedEvent`). */
export interface QueueItemView {
  /** Stable queue item id; also the user message id once delivered. */
  id: string;
  /** Raw text as the user typed it. */
  text: string;
  mode: 'prompt' | 'bash' | 'task-notification';
  priority: 'now' | 'next' | 'later';
  /** Whether the user may edit / reorder / remove this row. */
  editable: boolean;
}

/**
 * Full snapshot of a session's pending message queue. Emitted after every
 * queue mutation (enqueue, delivery, edit, reorder, remove, clear). `revision`
 * increases monotonically per session; consumers drop a snapshot whose version
 * is not newer than the last one applied (events can arrive out of order across
 * the host boundary). Non-user rows (`isMeta`) are omitted from `items`.
 */
export interface QueueChangedEvent extends BaseEvent {
  type: 'queue_changed';
  revision: number;
  items: QueueItemView[];
}

/**
 * A queued slash command reached the head of an idle session's queue (CLI
 * queueProcessor parity: slash commands are never delivered to the model
 * mid-turn, they run on their own once the turn is over). The runtime cannot
 * execute it — the host does — so the row is taken off the queue and handed
 * over here. After running it the host calls `resumeQueuedMessages` so the rest
 * of the queue keeps draining in order.
 */
export interface QueuedSlashDueEvent extends BaseEvent {
  type: 'queued_slash_due';
  /** Queue item id of the slash command (it has already left the queue). */
  queueItemId: string;
  /** The command exactly as the user typed it, e.g. `/compact focus on API`. */
  text: string;
}

/**
 * Stop hook 执行摘要（CLI createStopHookSummaryMessage 的 headless 等价）：
 * 一轮 Stop/SubagentStop hooks 跑完后发一次，携带 hook 数、错误与
 * prevented 摘要，UI 据此提示 turn 被 hook 阻塞（反馈注入继续跑）或终止。
 */
export interface StopHookEvent extends BaseEvent {
  type: 'stop_hook';
  stopHook: {
    /** 'Stop' | 'SubagentStop' */
    hookEvent: string;
    hookCount: number;
    errors: string[];
    preventedContinuation: boolean;
    stopReason?: string;
    hasOutput: boolean;
  };
}

// ─── Session management ─────────────────────────────────────────────────────

export interface SessionSwitchEvent extends BaseEvent {
  type: 'session_switch';
  previousSessionId: string | null;
  newSessionId: string;
}

export interface SessionRestartEvent extends BaseEvent {
  type: 'session_restart';
  reason?: string;
}

// ─── Execution summary ──────────────────────────────────────────────────────

export interface ExecutionSummaryEvent extends BaseEvent {
  type: 'execution_summary';
  summary: {
    filesModified: string[];
    filesCreated: string[];
    filesDeleted: string[];
    toolsUsed: Array<{ name: string; count: number }>;
    errors: number;
    usage?: { inputTokens: number; outputTokens: number };
    durationMs?: number;
  };
}

// ─── Team ───────────────────────────────────────────────────────────────────

export interface TeamUpdateEvent extends BaseEvent {
  type: 'team_update';
  team: {
    teamName: string;
    description?: string;
    leadSessionId: string;
    members: Array<{
      name: string;
      agentId: string;
      agentType?: string;
      model?: string;
      color?: string;
      status: 'pending' | 'starting' | 'running' | 'idle' | 'stopped' | 'failed' | 'timeout';
      sessionId?: string;
    }>;
    status: 'created' | 'member_added' | 'member_status_changed' | 'disbanded';
  };
}

// ─── Settings ───────────────────────────────────────────────────────────────

export interface SettingsChangedEvent extends BaseEvent {
  type: 'settings_changed';
  settings: {
    model?: string;
    permissionMode?: string;
    maxThinkingTokens?: number;
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'auto';
  };
}

// ─── UI metadata events ─────────────────────────────────────────────────────

export interface ContextDetailEvent extends BaseEvent {
  type: 'context_detail';
  detail: {
    model: string;
    lastOutputTokenLimit?: number;
    /** The role whose model/window this detail reports (plan vs main). */
    role?: ModelRole;
    usedTokens: number;
    contextWindow: number;
    percentage: number;
    cacheReadTokens?: number;
    cacheCreationTokens?: number;
    autoCompactThreshold?: number;
    categories: Array<{ name: string; tokens: number; percentage: number }>;
  };
}

export interface CostDetailEvent extends BaseEvent {
  type: 'cost_detail';
  detail: {
    totalCost: number;
    currency: string;
    inputTokens: number;
    outputTokens: number;
    inputCost: number;
    outputCost: number;
    model: string;
    /** The role whose model this cost detail reports (plan vs main). */
    role?: ModelRole;
  };
}

export interface SlashCommandEventItem {
  name: string;
  source: 'builtin' | 'global' | 'workspace';
  description?: string;
  category?: 'context' | 'mode' | 'review' | 'session' | 'automation' | 'config' | 'skills' | 'commands';
  risk?: 'low' | 'medium' | 'high';
  scope?: 'context' | 'session' | 'workspace' | 'changes' | 'automation' | 'config';
  shortcut?: string;
}

export interface SlashCommandsEvent extends BaseEvent {
  type: 'slash_commands';
  commands: Array<string | SlashCommandEventItem>;
}

export interface SkillItemsEvent extends BaseEvent {
  type: 'skill_items';
  items: SlashCommandEventItem[];
}

export interface IdleWarningEvent extends BaseEvent {
  type: 'idle_warning';
  remainingMs: number;
}

// ─── Context compaction ─────────────────────────────────────────────────────

/** Summarization started (it can take tens of seconds); followed by context_compacted on success. */
export interface ContextCompactingEvent extends BaseEvent {
  type: 'context_compacting';
  reason: 'reactive' | 'auto';
  /** Pre-compact token count, when known. */
  tokens?: number;
}

export interface ContextCompactedEvent extends BaseEvent {
  type: 'context_compacted';
  messagesRemoved: number;
  reason: 'reactive' | 'auto' | 'manual';
  /** Raw summary text produced by the summarizer, when one was generated. */
  summary?: string;
}

// ─── Message editing ────────────────────────────────────────────────────────

export type ConversationEditOperation = 'edit' | 'retry';

export interface ConversationEditedEvent extends BaseEvent {
  type: 'conversation_edited';
  edit: {
    /** Correlates this durable commit with the originating UI request. */
    requestId: string;
    /** Absent for legacy edits; retry preserves the original prompt. */
    operation?: ConversationEditOperation;
    /** Id of the user message that was edited (the replaced one). */
    targetMessageId: string;
    /** Id of the newly appended replacement user message. */
    replacementMessageId: string;
    /** New text of the edited message. */
    content: string;
    /** Number of messages after the target that are no longer in the active branch. */
    removedCount: number;
    /** True when workspace files were restored from a file-history snapshot. */
    filesRewound: boolean;
    /** Rewind scope requested by the host (absent = conversation). */
    mode?: 'both' | 'conversation' | 'code';
    /** Files restored by a code rewind (paths relative to the session cwd when inside it). */
    rewoundFiles?: string[];
  };
}

export interface ConversationEditGenerationFailedEvent extends BaseEvent {
  type: 'conversation_edit_generation_failed';
  edit: {
    requestId: string;
    replacementMessageId: string;
    error: string;
  };
}

// ─── Union type ─────────────────────────────────────────────────────────────

export type RuntimeEvent =
  | TextDeltaEvent
  | ThinkingDeltaEvent
  | ToolUseEvent
  | ToolResultEvent
  | TokenUsageEvent
  | PermissionRequestEvent
  | PermissionResolvedEvent
  | ConfirmationRequestEvent
  | StateChangeEvent
  | ErrorEvent
  | SessionBoundEvent
  | SessionCompleteEvent
  | FileChangeEvent
  | McpCallEvent
  | TaskListEvent
  | UserMessageEvent
  | SubagentRunEvent
  | BackgroundShellTaskEvent
  | QueuedMessageDeliveredEvent
  | QueueChangedEvent
  | QueuedSlashDueEvent
  | StopHookEvent
  | SessionSwitchEvent
  | SessionRestartEvent
  | ExecutionSummaryEvent
  | TeamUpdateEvent
  | SettingsChangedEvent
  | ContextDetailEvent
  | CostDetailEvent
  | SlashCommandsEvent
  | SkillItemsEvent
  | IdleWarningEvent
  | ContextCompactingEvent
  | ContextCompactedEvent
  | ConversationEditedEvent
  | ConversationEditGenerationFailedEvent;

export type RuntimeEventHandler = (event: RuntimeEvent) => void;
