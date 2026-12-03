/**
 * Core Message Types — shared across CLI, Server, and Desktop.
 * Mirrors cli/src/types/message.ts.
 */

export type MessageOrigin = {
  kind?: string;
  [key: string]: unknown;
};

export type MessageBase = {
  uuid?: string;
  parentUuid?: string;
  timestamp?: string;
  createdAt?: string;
  isMeta?: boolean;
  isVirtual?: boolean;
  isCompactSummary?: boolean;
  isApiErrorMessage?: boolean;
  apiError?: string;
  toolUseResult?: unknown;
  origin?: MessageOrigin;
  [key: string]: unknown;
};

export type AttachmentMessage = MessageBase & {
  type: 'attachment';
  path?: string;
  attachment?: { type: string; [key: string]: unknown };
};

export type UserMessage = MessageBase & {
  type: 'user';
  message: {
    content: string | Array<{ type: string; text?: string; [key: string]: unknown }>;
    [key: string]: unknown;
  };
};

export type AssistantMessage = MessageBase & {
  type: 'assistant';
  message: {
    content?: unknown;
    usage?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

export type ProgressMessage = MessageBase & {
  type: 'progress';
  progress?: unknown;
};

export type SystemMessageLevel = 'info' | 'warning' | 'error' | string;

export type SystemMessage = MessageBase & {
  type: 'system';
  subtype?: string;
  level?: SystemMessageLevel;
  message?: string;
};

export type HookResultMessage = MessageBase & {
  type: 'hook_result';
};

export type ToolUseSummaryMessage = MessageBase & {
  type: 'tool_use_summary';
};

export type TombstoneMessage = MessageBase & {
  type: 'tombstone';
  message?: unknown;
};

export type GroupedToolUseMessage = MessageBase & {
  type: 'grouped_tool_use';
};

export type Message =
  | UserMessage
  | AssistantMessage
  | ProgressMessage
  | SystemMessage
  | AttachmentMessage
  | HookResultMessage
  | ToolUseSummaryMessage
  | TombstoneMessage
  | GroupedToolUseMessage;

export type NormalizedMessage =
  | AssistantMessage
  | UserMessage
  | ProgressMessage
  | SystemMessage
  | AttachmentMessage;
