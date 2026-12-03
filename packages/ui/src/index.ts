/**
 * @vcoder/ui - Shared UI components
 *
 * This is a source-only package. Consumers use Vite aliases
 * to import directly from TypeScript source.
 */
export { ChatView, MessageStream, AssistantMessage, UserMessage, TurnNav } from './chat';
export type { TurnNavEntry } from './chat';
export { EmptyState, DesktopGettingStarted } from './components/EmptyState';
export type { EmptyStateProps, DesktopGettingStartedProps } from './components/EmptyState';
export { UIHostProvider, useUIHost, resolveDefaultUIHostCapabilities, resolvePortalContainer } from './context/UIHostContext';
export type { UIHostType, DesktopQuickAction, UIHostCapabilities, UIHostProviderProps } from './context/UIHostContext';
export { useChatStageController } from './hooks/useChatStageController';
export type { UseChatStageControllerOptions } from './hooks/useChatStageController';
export { useUserMessageEdit, autosizeTextarea } from './hooks/useUserMessageEdit';
export { PlanArchivedLine, renderAssistantTools, legacyBlocks } from './utils/assistantBlocks';
export {
  projectWorkflowItems,
  LIVE_TAIL_COUNT,
  PROCESS_GROUP_MIN_STEPS,
  PROCESS_OVERFLOW_THRESHOLD,
  type ProcessEntry,
  type ProcessSegmentItem,
  type ProcessSegmentStats,
  type WorkflowItem,
} from './utils/workflowProjection';
export { ThinkingBlock } from './components/ThinkingBlock';
export {
  ToolLine,
  ToolsGroup,
  AgentCard,
  BackgroundAgentLine,
  isBackgroundAgentCall,
  toolLineSummary,
  TOOL_RESULT_DISPLAY_LIMIT,
  AGENT_PREVIEW_TOOL_COUNT,
  AGENT_RESULT_DISPLAY_LIMIT,
  type AgentRunInfo,
} from './chat/tool';
export { ResultLine, ErrorLine } from './components/ResultLine';
export { WorkingIndicator } from './components/WorkingIndicator';
export { TodoWidget } from './components/TodoWidget';
export { PermissionCard, approvalIdentityKey } from './components/PermissionCard';
export { QuestionCard } from './components/QuestionCard';
export { Composer } from './components/Composer';
export { RewindPopover } from './components/composer/RewindPopover';
export { MentionMenu } from './components/MentionMenu';
export { CtxPop } from './components/CtxPop';
export { MgmtPanel } from './components/MgmtPanel';
export { SubagentSubView } from './components/SubagentSubView';
export type { SubagentSubViewProps } from './components/SubagentSubView';
export { SessionHistory } from './components/SessionHistory';
export { TeamsPanel } from './components/TeamsPanel';
export { UsagePanel } from './components/UsagePanel';
export { PendingChangesBar } from './components/PendingChangesBar';
export { CompactSuggestion } from './components/CompactSuggestion';
export { ErrorToasts } from './components/ErrorToasts';
export { FileViewerContent, extractSelectedSnippet, formatLineReference } from './components/FileViewerPanel';
export { ChangesRoster } from './components/ChangesRoster';
export { subscribeHostMessages, type HostMessageListener } from './hostMessageBus';

// === Base UI / Headless Primitives (shadcn-style) ===
export * from './components/button';
export * from './components/dialog';
export * from './components/hover-card';
export * from './components/tabs';
export * from './components/popover';
export * from './components/collapsible';
export * from './components/separator';
export * from './components/command';
export * from './components/attachment';
export * from './components/message';
export * from './components/message-scroller';
export * from './components/virtual-list';
