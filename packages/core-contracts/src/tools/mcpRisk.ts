import { isMcpToolName } from '../permissions/mcp.js';

export type McpToolMutationKind = 'read' | 'mutating' | 'unknown';

const READ_ONLY_MCP_VERBS = /(?:^|__|_)(read|get|list|search|find|fetch|query|view|inspect|describe|resources?|prompts?)(?:$|__|_)/i;
const MUTATING_MCP_VERBS = /(?:^|__|_)(write|edit|update|create|delete|remove|send|post|publish|execute|run|mutate|apply)(?:$|__|_)/i;

/**
 * Classify MCP tool names by likely external side effects.
 * Mutating verbs intentionally win over read-only verbs for mixed names such
 * as mcp__repo__read_and_delete.
 */
export function classifyMcpToolMutationKind(toolName: string): McpToolMutationKind {
  if (!isMcpToolName(toolName)) return 'unknown';

  if (MUTATING_MCP_VERBS.test(toolName)) return 'mutating';
  if (READ_ONLY_MCP_VERBS.test(toolName)) return 'read';
  return 'unknown';
}
