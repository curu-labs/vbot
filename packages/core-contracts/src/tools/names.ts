/**
 * Canonical CLI tool name catalog — single source of truth shared between
 * the CLI bundle, the ACP server, and the agent-core query loop.
 *
 * Adding a tool to this catalog does NOT register it with the host. Hosts
 * still need to wire an executor (see cliParity.ts) or import the matching
 * Tool implementation from cli/src/tools/. The catalog exists so permission
 * filters, agent tool sets, deny rules, and analytics can refer to a single
 * stable string per tool instead of importing from a dozen per-tool
 * constants files.
 */

import { isMcpToolName } from '../permissions/mcp.js';

export const AGENT_TOOL_NAME = 'Agent';
/** Pre-rename alias retained for backwards compatibility with existing prompts. */
export const LEGACY_AGENT_TOOL_NAME = 'Task';

export const TASK_OUTPUT_TOOL_NAME = 'TaskOutput';
export const TASK_STOP_TOOL_NAME = 'TaskStop';
export const LEGACY_AGENT_OUTPUT_TOOL_NAME = 'AgentOutputTool';
export const LEGACY_BASH_OUTPUT_TOOL_NAME = 'BashOutputTool';
export const LEGACY_KILL_SHELL_TOOL_NAME = 'KillShell';
export const BASH_OUTPUT_DISPLAY_TOOL_NAME = 'BashOutput';

export const BASH_TOOL_NAME = 'Bash';
export const POWERSHELL_TOOL_NAME = 'PowerShell';

export const GLOB_TOOL_NAME = 'Glob';
export const GREP_TOOL_NAME = 'Grep';

export const FILE_READ_TOOL_NAME = 'Read';
export const FILE_EDIT_TOOL_NAME = 'Edit';
export const FILE_WRITE_TOOL_NAME = 'Write';
export const NOTEBOOK_EDIT_TOOL_NAME = 'NotebookEdit';

export const WEB_FETCH_TOOL_NAME = 'WebFetch';
export const WEB_SEARCH_TOOL_NAME = 'WebSearch';

export const TODO_WRITE_TOOL_NAME = 'TodoWrite';

export const ASK_USER_QUESTION_TOOL_NAME = 'AskUserQuestion';

export const SLEEP_TOOL_NAME = 'Sleep';

export const SKILL_TOOL_NAME = 'Skill';

export const SEND_MESSAGE_TOOL_NAME = 'SendMessage';

export const LSP_GOTO_DEFINITION_TOOL_NAME = 'lsp_go_to_definition';
export const LSP_FIND_REFERENCES_TOOL_NAME = 'lsp_find_references';
export const LSP_HOVER_TOOL_NAME = 'lsp_hover';
export const LSP_DIAGNOSTICS_TOOL_NAME = 'lsp_diagnostics';
export const LSP_TOOL_NAME = 'LSP';
export const LIST_MCP_RESOURCES_TOOL_NAME = 'ListMcpResourcesTool';
export const READ_MCP_RESOURCE_TOOL_NAME = 'ReadMcpResourceTool';

/**
 * Renamed from Brief → SendUserMessage. The legacy name is kept as an
 * alias so existing transcripts/prompts continue to resolve.
 */
export const BRIEF_TOOL_NAME = 'SendUserMessage';
export const LEGACY_BRIEF_TOOL_NAME = 'Brief';

export const ENTER_PLAN_MODE_TOOL_NAME = 'EnterPlanMode';
export const EXIT_PLAN_MODE_TOOL_NAME = 'ExitPlanMode';
/** Alias of EXIT_PLAN_MODE_TOOL_NAME kept for callers that still reference V2. */
export const EXIT_PLAN_MODE_V2_TOOL_NAME = EXIT_PLAN_MODE_TOOL_NAME;

export const ENTER_WORKTREE_TOOL_NAME = 'EnterWorktree';
export const EXIT_WORKTREE_TOOL_NAME = 'ExitWorktree';

export const SYNTHETIC_OUTPUT_TOOL_NAME = 'StructuredOutput';
export const TOOL_SEARCH_TOOL_NAME = 'ToolSearch';

export const WORKFLOW_TOOL_NAME = 'workflow';

export const TASK_CREATE_TOOL_NAME = 'TaskCreate';
export const TASK_GET_TOOL_NAME = 'TaskGet';
export const TASK_LIST_TOOL_NAME = 'TaskList';
export const TASK_UPDATE_TOOL_NAME = 'TaskUpdate';

export const CRON_CREATE_TOOL_NAME = 'CronCreate';
export const CRON_DELETE_TOOL_NAME = 'CronDelete';
export const CRON_LIST_TOOL_NAME = 'CronList';

export const SHELL_TOOL_NAMES: readonly string[] = [
  BASH_TOOL_NAME,
  POWERSHELL_TOOL_NAME,
];

/**
 * Flat record of every canonical tool name. Useful when you need to enumerate
 * the catalog (e.g. analytics dimensions, schema validation).
 */
export const TOOL_NAMES = {
  AGENT: AGENT_TOOL_NAME,
  LEGACY_AGENT: LEGACY_AGENT_TOOL_NAME,
  TASK_OUTPUT: TASK_OUTPUT_TOOL_NAME,
  TASK_STOP: TASK_STOP_TOOL_NAME,
  LEGACY_AGENT_OUTPUT: LEGACY_AGENT_OUTPUT_TOOL_NAME,
  LEGACY_BASH_OUTPUT: LEGACY_BASH_OUTPUT_TOOL_NAME,
  LEGACY_KILL_SHELL: LEGACY_KILL_SHELL_TOOL_NAME,
  BASH_OUTPUT_DISPLAY: BASH_OUTPUT_DISPLAY_TOOL_NAME,
  BASH: BASH_TOOL_NAME,
  POWERSHELL: POWERSHELL_TOOL_NAME,
  GLOB: GLOB_TOOL_NAME,
  GREP: GREP_TOOL_NAME,
  FILE_READ: FILE_READ_TOOL_NAME,
  FILE_EDIT: FILE_EDIT_TOOL_NAME,
  FILE_WRITE: FILE_WRITE_TOOL_NAME,
  NOTEBOOK_EDIT: NOTEBOOK_EDIT_TOOL_NAME,
  WEB_FETCH: WEB_FETCH_TOOL_NAME,
  WEB_SEARCH: WEB_SEARCH_TOOL_NAME,
  TODO_WRITE: TODO_WRITE_TOOL_NAME,
  ASK_USER_QUESTION: ASK_USER_QUESTION_TOOL_NAME,
  SLEEP: SLEEP_TOOL_NAME,
  SKILL: SKILL_TOOL_NAME,
  SEND_MESSAGE: SEND_MESSAGE_TOOL_NAME,
  LSP_GOTO_DEFINITION: LSP_GOTO_DEFINITION_TOOL_NAME,
  LSP_FIND_REFERENCES: LSP_FIND_REFERENCES_TOOL_NAME,
  LSP_HOVER: LSP_HOVER_TOOL_NAME,
  LSP_DIAGNOSTICS: LSP_DIAGNOSTICS_TOOL_NAME,
  LSP: LSP_TOOL_NAME,
  LIST_MCP_RESOURCES: LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE: READ_MCP_RESOURCE_TOOL_NAME,
  BRIEF: BRIEF_TOOL_NAME,
  LEGACY_BRIEF: LEGACY_BRIEF_TOOL_NAME,
  ENTER_PLAN_MODE: ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE: EXIT_PLAN_MODE_TOOL_NAME,
  ENTER_WORKTREE: ENTER_WORKTREE_TOOL_NAME,
  EXIT_WORKTREE: EXIT_WORKTREE_TOOL_NAME,
  SYNTHETIC_OUTPUT: SYNTHETIC_OUTPUT_TOOL_NAME,
  TOOL_SEARCH: TOOL_SEARCH_TOOL_NAME,
  WORKFLOW: WORKFLOW_TOOL_NAME,
  TASK_CREATE: TASK_CREATE_TOOL_NAME,
  TASK_GET: TASK_GET_TOOL_NAME,
  TASK_LIST: TASK_LIST_TOOL_NAME,
  TASK_UPDATE: TASK_UPDATE_TOOL_NAME,
  CRON_CREATE: CRON_CREATE_TOOL_NAME,
  CRON_DELETE: CRON_DELETE_TOOL_NAME,
  CRON_LIST: CRON_LIST_TOOL_NAME,
} as const;

export type CanonicalToolName = (typeof TOOL_NAMES)[keyof typeof TOOL_NAMES];

export type PermissionRuleToolCategory = 'file' | 'terminal' | 'mcp' | 'other';

const DISPLAY_TOOL_NAME_ALIASES: Readonly<Record<string, string>> = {
  bash: BASH_TOOL_NAME,
  bash_request: BASH_TOOL_NAME,
  shell: BASH_TOOL_NAME,
  bashoutput: BASH_OUTPUT_DISPLAY_TOOL_NAME,
  bash_output: BASH_OUTPUT_DISPLAY_TOOL_NAME,
  bashoutputtool: LEGACY_BASH_OUTPUT_TOOL_NAME,
  bash_output_tool: LEGACY_BASH_OUTPUT_TOOL_NAME,
  agentoutputtool: LEGACY_AGENT_OUTPUT_TOOL_NAME,
  agent_output_tool: LEGACY_AGENT_OUTPUT_TOOL_NAME,
  killshell: LEGACY_KILL_SHELL_TOOL_NAME,
  kill_shell: LEGACY_KILL_SHELL_TOOL_NAME,
  read: FILE_READ_TOOL_NAME,
  write: FILE_WRITE_TOOL_NAME,
  edit: FILE_EDIT_TOOL_NAME,
  notebookedit: NOTEBOOK_EDIT_TOOL_NAME,
  notebook_edit: NOTEBOOK_EDIT_TOOL_NAME,
  glob: GLOB_TOOL_NAME,
  grep: GREP_TOOL_NAME,
  agent: AGENT_TOOL_NAME,
  task: LEGACY_AGENT_TOOL_NAME,
  todowrite: TODO_WRITE_TOOL_NAME,
  todo_write: TODO_WRITE_TOOL_NAME,
};

/**
 * Normalize model/runtime tool-name variants for UI display and store payloads
 * without changing unknown extension tool names.
 */
export function normalizeDisplayToolName(name: string): string {
  const raw = (name ?? '').trim();
  if (!raw) return 'Tool';
  if (isMcpToolName(raw)) return raw;

  return DISPLAY_TOOL_NAME_ALIASES[raw.toLowerCase()] ?? raw;
}

const FILE_PERMISSION_TOOL_NAMES = new Set([
  FILE_READ_TOOL_NAME.toLowerCase(),
  FILE_WRITE_TOOL_NAME.toLowerCase(),
  FILE_EDIT_TOOL_NAME.toLowerCase(),
  GLOB_TOOL_NAME.toLowerCase(),
  GREP_TOOL_NAME.toLowerCase(),
  NOTEBOOK_EDIT_TOOL_NAME.toLowerCase(),
  'notebookread',
]);

const TERMINAL_PERMISSION_TOOL_NAMES = new Set([
  BASH_TOOL_NAME.toLowerCase(),
  POWERSHELL_TOOL_NAME.toLowerCase(),
]);

/**
 * Categorize saved permission-rule tool names for app/webview filtering.
 * Preserves the existing UI priority: file-like names, terminal-like names,
 * MCP names, then other extension tools.
 */
export function categorizePermissionRuleToolName(toolName: string): PermissionRuleToolCategory {
  const lower = toolName.toLowerCase();
  if (
    FILE_PERMISSION_TOOL_NAMES.has(lower) ||
    lower.includes('file') ||
    lower.includes('write') ||
    lower.includes('read') ||
    lower.includes('edit')
  ) {
    return 'file';
  }
  if (
    TERMINAL_PERMISSION_TOOL_NAMES.has(lower) ||
    lower.includes('bash') ||
    lower.includes('terminal') ||
    lower.includes('shell')
  ) {
    return 'terminal';
  }
  if (isMcpToolName(toolName)) {
    return 'mcp';
  }
  return 'other';
}
