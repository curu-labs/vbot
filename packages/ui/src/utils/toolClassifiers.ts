/**
 * Tool name classification utilities.
 * Determines whether a tool call is a terminal command, file edit, etc.
 * Shared across StepEntry, StepItem, and stepAggregator.
 */

import type { ToolCall } from '../types';
import {
    AGENT_TOOL_NAME,
    BASH_TOOL_NAME,
    FILE_MUTATION_TOOL_NAMES,
    LEGACY_AGENT_TOOL_NAME,
    LSP_DIAGNOSTICS_TOOL_NAME,
    LSP_FIND_REFERENCES_TOOL_NAME,
    LSP_GOTO_DEFINITION_TOOL_NAME,
    LSP_HOVER_TOOL_NAME,
    NOTEBOOK_EDIT_TOOL_NAME,
    POWERSHELL_TOOL_NAME,
    READ_SEARCH_TOOL_NAMES,
    SKILL_TOOL_NAME,
    TODO_WRITE_TOOL_NAME,
    TOOL_SEARCH_TOOL_NAME,
    WEB_FETCH_TOOL_NAME,
    WEB_SEARCH_TOOL_NAME,
    classifyMcpToolMutationKind,
} from '@vcoder/shared';
import { isMcpToolName } from '@vcoder/shared/permissions';

function lowerToolName(name: string): string {
    return name.toLowerCase();
}

const TERMINAL_TOOL_NAMES = new Set([
    lowerToolName(BASH_TOOL_NAME),
    lowerToolName(POWERSHELL_TOOL_NAME),
    'bashoutput',
    'bash_output',
    'run_command',
    'mcp__acp__bashoutput',
]);

const FILE_EDIT_TOOL_NAMES = new Set([
    ...FILE_MUTATION_TOOL_NAMES.map(lowerToolName),
    'strreplace',
    'multiedit',
    'write_to_file',
    'replace_file_content',
    'multi_replace_file_content',
    'apply_patch',
    'str_replace',
    'mcp__acp__write',
    'mcp__acp__edit',
]);

export function isTerminalToolName(name: string): boolean {
    const lower = lowerToolName(name);
    return TERMINAL_TOOL_NAMES.has(lower) || lower.includes('terminal');
}

export function isFileEditToolName(name: string): boolean {
    return FILE_EDIT_TOOL_NAMES.has(lowerToolName(name));
}

/** 白名单：这些工具在 Step 级别默认展开 */
const AUTO_EXPAND_TOOL_NAMES = new Set([
    // 文件编辑始终展开（用户需要看到修改）
    ...FILE_EDIT_TOOL_NAMES,
    // 需要审批的工具展开
    lowerToolName(TODO_WRITE_TOOL_NAME),
]);

export function shouldAutoExpandTool(name: string): boolean {
    return AUTO_EXPAND_TOOL_NAMES.has(lowerToolName(name));
}

// ─── Criticality classification ─────────────────────────────────────────────

/**
 * Whitelist of bash commands considered non-critical (read-only / no side effects).
 * Any command not in this set defaults to critical (safe).
 */
const NON_CRITICAL_BASH_COMMANDS = new Set([
    'ls', 'dir', 'find', 'tree',
    'cat', 'head', 'tail', 'less', 'more', 'bat',
    'pwd', 'whoami', 'uname', 'hostname', 'date', 'cal',
    'echo', 'printf',
    'env', 'printenv',
    'which', 'where', 'type', 'command',
    'ps', 'top', 'htop',
    'df', 'du', 'free', 'uptime',
    'wc', 'sort', 'uniq', 'diff', 'comm',
    'file', 'stat', 'readlink', 'realpath',
    'cd', 'true', 'false',
    'grep', 'rg', 'ag', 'ack',
    'awk', 'cut', 'tr', 'tee',
    'jq', 'yq',
    'xargs', 'sed',
]);

/**
 * Git subcommands that are read-only (no side effects).
 */
const NON_CRITICAL_GIT_SUBCOMMANDS = new Set([
    'status', 'log', 'diff', 'show', 'branch', 'remote', 'tag',
    'describe', 'rev-parse', 'ls-files', 'ls-tree', 'blame',
    'shortlog', 'reflog',
]);

/**
 * Classify a single command segment (no pipes/chains) as critical or not.
 */
function isSingleCommandCritical(cmd: string): boolean {
    const trimmed = cmd.trim();
    if (!trimmed) return false;

    // Extract the base command (first token)
    const tokens = trimmed.split(/\s+/);
    const base = tokens[0].toLowerCase();

    // Handle git specially: check the subcommand
    if (base === 'git') {
        const subcommand = tokens[1]?.toLowerCase();
        if (subcommand && NON_CRITICAL_GIT_SUBCOMMANDS.has(subcommand)) {
            return false;
        }
        return true;
    }

    return !NON_CRITICAL_BASH_COMMANDS.has(base);
}

/**
 * Classifies a bash command string as critical (has side effects) or
 * non-critical (read-only). Handles pipes (|), logical chains (&&, ||),
 * and sequential chains (;).
 *
 * Non-critical commands are whitelisted; unknown commands default to critical.
 * For piped/chained commands, critical if ANY segment is critical.
 * Empty command → non-critical (false).
 */
export function isCriticalBashCommand(command: string): boolean {
    const trimmed = command.trim();
    if (!trimmed) return false;

    // Split on pipe, &&, ||, and ; operators
    const segments = trimmed.split(/\s*(?:\|(?!\|)|\|\||&&|;)\s*/);

    return segments.some(seg => isSingleCommandCritical(seg));
}

/**
 * Non-critical (read-only / search) tool names.
 * Case-insensitive matching.
 */
const NON_CRITICAL_TOOL_NAMES = new Set([
    ...READ_SEARCH_TOOL_NAMES.map(lowerToolName),
    'read_file',
    'view_file',
    'search',
    'grep_search',
    'codebase_search',
    'search_files',
    'list_dir',
    lowerToolName(WEB_SEARCH_TOOL_NAME),
    lowerToolName(WEB_FETCH_TOOL_NAME),
    lowerToolName(SKILL_TOOL_NAME),
    'lsp',
    lowerToolName(LSP_GOTO_DEFINITION_TOOL_NAME),
    lowerToolName(LSP_FIND_REFERENCES_TOOL_NAME),
    lowerToolName(LSP_HOVER_TOOL_NAME),
    lowerToolName(LSP_DIAGNOSTICS_TOOL_NAME),
    lowerToolName(TOOL_SEARCH_TOOL_NAME),
    'mcpsearch',
]);

/**
 * Classifies a tool call as critical (has side effects, needs user attention)
 * or non-critical (read-only, can be visually de-emphasized).
 *
 * Classification rules:
 * - Failed / awaiting_confirmation → always critical
 * - File edit tools → critical
 * - NotebookEdit → critical
 * - Task-backed agent → critical
 * - TodoWrite → critical
 * - Terminal tools → delegates to isCriticalBashCommand
 * - Read/Search/Grep/Glob/WebSearch/WebFetch/Skill → non-critical
 * - MCP tools → classify by keyword in name
 * - Default → critical (safe)
 */
export function isCriticalTool(toolCall: ToolCall): boolean {
    // Status-based: failed or awaiting confirmation is always critical
    if (toolCall.status === 'failed' || toolCall.status === 'awaiting_confirmation') {
        return true;
    }

    const lower = lowerToolName(toolCall.name);

    // File edit tools → critical
    if (isFileEditToolName(toolCall.name)) {
        return true;
    }

    // NotebookEdit → critical
    if (lower === lowerToolName(NOTEBOOK_EDIT_TOOL_NAME)) {
        return true;
    }

    // Agent / legacy Task calls → critical
    if (
        lower === lowerToolName(AGENT_TOOL_NAME) ||
        lower === lowerToolName(LEGACY_AGENT_TOOL_NAME)
    ) {
        return true;
    }

    // TodoWrite → non-critical (surfaced in Working status bar & TodoWidget)
    if (lower === lowerToolName(TODO_WRITE_TOOL_NAME)) {
        return false;
    }

    // Terminal tools → depends on the command content
    if (isTerminalToolName(toolCall.name)) {
        const input = toolCall.input;
        if (input && typeof input === 'object' && 'command' in input) {
            const command = (input as { command: unknown }).command;
            if (typeof command === 'string') {
                return isCriticalBashCommand(command);
            }
        }
        // No parseable command → critical (safe default)
        return true;
    }

    // Known non-critical tools
    if (NON_CRITICAL_TOOL_NAMES.has(lower)) {
        return false;
    }

    // MCP tools (name format: mcp__server__action)
    if (isMcpToolName(toolCall.name)) {
        return classifyMcpToolMutationKind(toolCall.name) !== 'read';
    }

    // Default: critical (safe)
    return true;
}
