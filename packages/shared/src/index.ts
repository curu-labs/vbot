/**
 * VCoder Shared Contracts (100% browser-safe & Node-safe single entry)
 *
 * Pure protocol types, discriminated message unions, and pure helper functions.
 * Host-only runtime validators (`zod` schemas / `parseWebviewMessage`) live on
 * `@vcoder/shared/webview-messages` and `@vcoder/shared/rpc/server`; host-side
 * stateful services live in `@vcoder/server/host`.
 */

export * from './protocol';
export * from './attachment';
export * from './changeLedger';
export * from './diffStats';
export * from './hostBridge';
export * from './models';
export * from './permissions';
export * from './slashCommands';
export * from './webviewMessages';
export * from './hostMessages';
export * from './pluginRegistry';
export * from './sdk';
export * from './toolCatalog';

// Re-export RuntimeEvent and all event subtypes from agent-core for UI consumption
export type {
    RuntimeEvent, RuntimeEventHandler, RuntimeEventEnvelopeVersion,
    TextDeltaEvent, ThinkingDeltaEvent, ToolUseEvent, ToolResultEvent, TokenUsageEvent,
    PermissionRequestEvent, PermissionResolvedEvent, ConfirmationRequestEvent, StateChangeEvent, ErrorEvent,
    SessionBoundEvent, SessionCompleteEvent, FileChangeEvent, McpCallEvent,
    TaskListEvent, SubagentRunEvent, SessionSwitchEvent, SessionRestartEvent,
    BackgroundShellTaskEvent, StopHookEvent, QueueItemView, QueueChangedEvent, QueuedMessageDeliveredEvent, QueuedSlashDueEvent,
    ExecutionSummaryEvent, TeamUpdateEvent, SettingsChangedEvent,
    ContextDetailEvent, CostDetailEvent, SlashCommandsEvent, SkillItemsEvent, IdleWarningEvent,
    ContextCompactingEvent, ContextCompactedEvent, ConversationEditedEvent, ConversationEditGenerationFailedEvent, ConversationEditOperation,
} from '@vcoder/agent-core/runtime';
