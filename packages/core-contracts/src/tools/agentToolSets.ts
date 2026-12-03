/**
 * Canonical agent tool permission sets — single source of truth for which
 * tools subagents may use, used by both the CLI and the agent-core query
 * loop.
 *
 * The `*_BASE` variants are the framework defaults: stable across hosts.
 * The CLI layers `feature()` and `USER_TYPE` conditionals on top
 * (see cli/src/constants/tools.ts) — those layered sets live next to the
 * gates because they are inherently host-specific.
 */

import {
  AGENT_TOOL_NAME,
  ASK_USER_QUESTION_TOOL_NAME,
  BASH_TOOL_NAME,
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  ENTER_WORKTREE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  EXIT_WORKTREE_TOOL_NAME,
  FILE_EDIT_TOOL_NAME,
  FILE_READ_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
  POWERSHELL_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  SKILL_TOOL_NAME,
  SYNTHETIC_OUTPUT_TOOL_NAME,
  TASK_CREATE_TOOL_NAME,
  TASK_GET_TOOL_NAME,
  TASK_LIST_TOOL_NAME,
  TASK_OUTPUT_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
  TASK_UPDATE_TOOL_NAME,
  TODO_WRITE_TOOL_NAME,
  TOOL_SEARCH_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
} from './names.js';

/**
 * Tools every subagent is forbidden from invoking — recursion guards plus
 * main-thread-only abstractions (plan mode, AskUserQuestion, TaskStop,
 * Agent itself).
 *
 * Callers that need to allow nested Agent calls (ant-only) should layer
 * their own set by subtracting AGENT_TOOL_NAME locally — see
 * cli/src/constants/tools.ts.
 */
export const ALL_AGENT_DISALLOWED_TOOLS_BASE: ReadonlySet<string> = new Set([
  TASK_OUTPUT_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  AGENT_TOOL_NAME,
  ASK_USER_QUESTION_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
]);

/**
 * Same as ALL_AGENT_DISALLOWED_TOOLS_BASE today, but reserved for any
 * future custom-agent-specific overrides — keeping the two named sets
 * separate matches the CLI shape and avoids churn at the call site.
 */
export const CUSTOM_AGENT_DISALLOWED_TOOLS_BASE: ReadonlySet<string> = new Set(
  ALL_AGENT_DISALLOWED_TOOLS_BASE,
);

/**
 * Async-agent (sub-agent running in background) tool allowlist. These tools
 * are safe to run without main-thread UI affordances. MCP tools
 * (`mcp__*`) are allowed in addition to this set — apply that filter at
 * the call site rather than enumerating MCP names here.
 */
export const ASYNC_AGENT_ALLOWED_TOOLS_BASE: ReadonlySet<string> = new Set([
  FILE_READ_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
  TODO_WRITE_TOOL_NAME,
  GREP_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  GLOB_TOOL_NAME,
  BASH_TOOL_NAME,
  POWERSHELL_TOOL_NAME,
  FILE_EDIT_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
  SKILL_TOOL_NAME,
  SYNTHETIC_OUTPUT_TOOL_NAME,
  TOOL_SEARCH_TOOL_NAME,
  ENTER_WORKTREE_TOOL_NAME,
  EXIT_WORKTREE_TOOL_NAME,
]);

/**
 * Tools allowed only for in-process teammates (richer than async agents —
 * teammates need TaskCreate/Get/List/Update and SendMessage to coordinate
 * inside the leader's process). Cron tools are added by the CLI when the
 * AGENT_TRIGGERS feature is enabled — keep them out of the base set.
 */
export const IN_PROCESS_TEAMMATE_ALLOWED_TOOLS_BASE: ReadonlySet<string> =
  new Set([
    TASK_CREATE_TOOL_NAME,
    TASK_GET_TOOL_NAME,
    TASK_LIST_TOOL_NAME,
    TASK_UPDATE_TOOL_NAME,
    SEND_MESSAGE_TOOL_NAME,
  ]);

/**
 * Cron tools that are layered into IN_PROCESS_TEAMMATE_ALLOWED_TOOLS when
 * the host enables the AGENT_TRIGGERS feature. Exported separately so
 * hosts can compose without re-declaring the names.
 */
export const CRON_TOOL_NAMES: ReadonlySet<string> = new Set([
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
]);

/**
 * Tools available in coordinator mode — the coordinator only spawns work
 * and routes messages; it does not invoke worker tools directly.
 */
export const COORDINATOR_MODE_ALLOWED_TOOLS_BASE: ReadonlySet<string> = new Set([
  AGENT_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  SYNTHETIC_OUTPUT_TOOL_NAME,
]);
