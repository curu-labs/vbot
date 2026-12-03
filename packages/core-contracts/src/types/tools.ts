/**
 * Core Tool Progress Types — shared across CLI, Server, and Desktop.
 * Mirrors cli/src/types/tools.ts.
 */

export type ToolProgressData = {
  kind?: string;
  [key: string]: unknown;
};

export type BashProgress = ToolProgressData;
export type MCPProgress = ToolProgressData;
export type SkillToolProgress = ToolProgressData;
export type TaskOutputProgress = ToolProgressData;
export type WebSearchProgress = ToolProgressData;
export type AgentToolProgress = ToolProgressData;
export type REPLToolProgress = ToolProgressData;
