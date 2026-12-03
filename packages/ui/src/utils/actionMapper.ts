/**
 * Action Mapper - Maps tool names to semantic actions and types
 * Used by Step Progress View for human-readable action labels
 *
 * Covers all Claude Code CLI built-in tools:
 * - File: Read, Write, Edit, NotebookEdit
 * - Search: Glob, Grep
 * - Command: Bash, BashOutput, KillShell
 * - Web: WebSearch
 * - Agent: Task
 * - Planning: TodoWrite, ExitPlanMode
 * - Extensions: Skill, SlashCommand
 * - MCP: mcp__<server>__<tool>
 */

import type { ToolCall } from '../types';
import {
    AGENT_TOOL_NAME,
    ASK_USER_QUESTION_TOOL_NAME,
    BASH_TOOL_NAME,
    BASH_OUTPUT_DISPLAY_TOOL_NAME,
    ENTER_PLAN_MODE_TOOL_NAME,
    EXIT_PLAN_MODE_TOOL_NAME,
    FILE_EDIT_TOOL_NAME,
    FILE_MUTATION_TOOL_NAMES,
    FILE_READ_TOOL_NAME,
    FILE_WRITE_TOOL_NAME,
    GLOB_TOOL_NAME,
    GREP_TOOL_NAME,
    LEGACY_AGENT_TOOL_NAME,
    LEGACY_KILL_SHELL_TOOL_NAME,
    LSP_TOOL_NAME,
    NOTEBOOK_EDIT_TOOL_NAME,
    POWERSHELL_TOOL_NAME,
    READ_SEARCH_TOOL_NAMES,
    SKILL_TOOL_NAME,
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
} from '@vcoder/shared';
import { isMcpToolName, mcpInfoFromString } from '@vcoder/shared/permissions';

/** Entry type categories */
export type StepEntryType =
    | 'file'      // File operations
    | 'command'   // Shell commands
    | 'search'    // Search operations
    | 'browser'   // Web/browser
    | 'task'      // Sub-agent/task
    | 'plan'      // Planning/TODO
    | 'mcp'       // MCP tools
    | 'notebook'  // Notebook operations
    | 'skill'     // Skill tools
    | 'other';    // Other tools

/** Action mapping result */
export interface ActionInfo {
    /** i18n key for action label (e.g., 'StepProgress.Analyzed') */
    actionKey: string;
    /** Entry type for icon selection */
    type: StepEntryType;
}

/** Target extraction result */
export interface TargetInfo {
    /** Display name (filename or command summary) */
    name: string;
    /** Full path for tooltip/navigation */
    fullPath?: string;
    /** Line range [start, end] if available */
    lineRange?: [number, number];
    /** Sub-agent type for Task tools */
    subagentType?: string;
}

/**
 * Action mapping table: tool name -> action info
 * Complete mapping for all Claude Code CLI tools
 */
const ACTION_MAP: Record<string, ActionInfo> = {
    // ========== File Operations ==========
    [FILE_READ_TOOL_NAME]: { actionKey: 'StepProgress.Analyzed', type: 'file' },
    'read_file': { actionKey: 'StepProgress.Analyzed', type: 'file' },
    'view_file': { actionKey: 'StepProgress.Analyzed', type: 'file' },
    'view_file_outline': { actionKey: 'StepProgress.Explored', type: 'file' },
    'view_code_item': { actionKey: 'StepProgress.Analyzed', type: 'file' },

    [FILE_WRITE_TOOL_NAME]: { actionKey: 'StepProgress.Created', type: 'file' },
    'write_to_file': { actionKey: 'StepProgress.Created', type: 'file' },

    [FILE_EDIT_TOOL_NAME]: { actionKey: 'StepProgress.Edited', type: 'file' },
    'replace_file_content': { actionKey: 'StepProgress.Edited', type: 'file' },
    'multi_replace_file_content': { actionKey: 'StepProgress.Edited', type: 'file' },

    'list_dir': { actionKey: 'StepProgress.Listed', type: 'file' },

    // ========== Notebook Operations ==========
    [NOTEBOOK_EDIT_TOOL_NAME]: { actionKey: 'StepProgress.Edited', type: 'notebook' },

    // ========== Search Operations ==========
    [GLOB_TOOL_NAME]: { actionKey: 'StepProgress.Located', type: 'search' },
    [GREP_TOOL_NAME]: { actionKey: 'StepProgress.Searched', type: 'search' },
    'grep_search': { actionKey: 'StepProgress.Searched', type: 'search' },
    'find_by_name': { actionKey: 'StepProgress.Located', type: 'search' },
    'codebase_search': { actionKey: 'StepProgress.Searched', type: 'search' },

    // ========== Shell Commands ==========
    [BASH_TOOL_NAME]: { actionKey: 'StepProgress.Executed', type: 'command' },
    [POWERSHELL_TOOL_NAME]: { actionKey: 'StepProgress.Executed', type: 'command' },
    'run_command': { actionKey: 'StepProgress.Executed', type: 'command' },
    [BASH_OUTPUT_DISPLAY_TOOL_NAME]: { actionKey: 'StepProgress.Fetched', type: 'command' },
    [LEGACY_KILL_SHELL_TOOL_NAME]: { actionKey: 'StepProgress.Stopped', type: 'command' },
    'command_status': { actionKey: 'StepProgress.Checked', type: 'command' },
    'send_command_input': { actionKey: 'StepProgress.Executed', type: 'command' },

    // ========== Web/Browser Operations ==========
    [WEB_SEARCH_TOOL_NAME]: { actionKey: 'StepProgress.Searched', type: 'browser' },
    [WEB_FETCH_TOOL_NAME]: { actionKey: 'StepProgress.Fetched', type: 'browser' },
    'browser_subagent': { actionKey: 'StepProgress.Browsed', type: 'browser' },
    'read_url_content': { actionKey: 'StepProgress.Fetched', type: 'browser' },
    'read_browser_page': { actionKey: 'StepProgress.Browsed', type: 'browser' },

    // ========== Sub-agent/Task Operations ==========
    [AGENT_TOOL_NAME]: { actionKey: 'StepProgress.Delegated', type: 'task' },
    [LEGACY_AGENT_TOOL_NAME]: { actionKey: 'StepProgress.Delegated', type: 'task' },
    [TASK_CREATE_TOOL_NAME]: { actionKey: 'StepProgress.Created', type: 'task' },
    [TASK_GET_TOOL_NAME]: { actionKey: 'StepProgress.Checked', type: 'task' },
    [TASK_LIST_TOOL_NAME]: { actionKey: 'StepProgress.Checked', type: 'task' },
    [TASK_OUTPUT_TOOL_NAME]: { actionKey: 'StepProgress.Fetched', type: 'task' },
    [TASK_UPDATE_TOOL_NAME]: { actionKey: 'StepProgress.Edited', type: 'task' },
    [TASK_STOP_TOOL_NAME]: { actionKey: 'StepProgress.Stopped', type: 'task' },
    'task_boundary': { actionKey: 'StepProgress.Planned', type: 'task' },

    // ========== Planning/TODO Operations ==========
    [TODO_WRITE_TOOL_NAME]: { actionKey: 'StepProgress.Planned', type: 'plan' },
    [ENTER_PLAN_MODE_TOOL_NAME]: { actionKey: 'StepProgress.Planned', type: 'plan' },
    [EXIT_PLAN_MODE_TOOL_NAME]: { actionKey: 'StepProgress.Planned', type: 'plan' },

    // ========== Extension Tools ==========
    [SKILL_TOOL_NAME]: { actionKey: 'StepProgress.LoadedSkill', type: 'skill' },
    'SlashCommand': { actionKey: 'StepProgress.Invoked', type: 'other' },

    // ========== Other Tools ==========
    [ASK_USER_QUESTION_TOOL_NAME]: { actionKey: 'StepProgress.Invoked', type: 'other' },
    [LSP_TOOL_NAME]: { actionKey: 'StepProgress.Analyzed', type: 'search' },
    [TOOL_SEARCH_TOOL_NAME]: { actionKey: 'StepProgress.Searched', type: 'search' },
    'MCPSearch': { actionKey: 'StepProgress.Searched', type: 'mcp' },
    'notify_user': { actionKey: 'StepProgress.Notified', type: 'other' },
    'generate_image': { actionKey: 'StepProgress.Generated', type: 'other' },
};

// MCP keyword -> actionKey mapping (order matters: first match wins)
const MCP_KEYWORD_MAP: [string[], string][] = [
    [['read', 'get', 'fetch'], 'StepProgress.Fetched'],
    [['write', 'create', 'post'], 'StepProgress.Created'],
    [['search', 'query', 'find'], 'StepProgress.Searched'],
    [['analyze', 'process'], 'StepProgress.Analyzed'],
    [['edit', 'update', 'modify'], 'StepProgress.Edited'],
    [['delete', 'remove'], 'StepProgress.Deleted'],
];

function getMcpActionInfo(toolName: string): ActionInfo {
    const info = mcpInfoFromString(toolName);
    if (!info?.toolName) return { actionKey: 'StepProgress.Invoked', type: 'mcp' };

    const tool = info.toolName.toLowerCase();
    for (const [keywords, actionKey] of MCP_KEYWORD_MAP) {
        if (keywords.some(kw => tool.includes(kw))) {
            return { actionKey, type: 'mcp' };
        }
    }
    return { actionKey: 'StepProgress.Invoked', type: 'mcp' };
}

/**
 * Get action info for a tool name
 */
export function getActionInfo(toolName: string): ActionInfo {
    if (isMcpToolName(toolName)) {
        return getMcpActionInfo(toolName);
    }
    return ACTION_MAP[toolName] ?? { actionKey: 'StepProgress.Invoked', type: 'other' };
}

// --- Shared property resolution helpers ---

const FILE_PATH_TOOLS = new Set([
    'read_file', 'view_file', 'view_file_outline', FILE_READ_TOOL_NAME, 'list_dir', 'view_code_item',
    'write_to_file', 'replace_file_content', 'multi_replace_file_content', ...FILE_MUTATION_TOOL_NAMES,
]);

const COMMAND_TOOLS = new Set(['run_command', BASH_TOOL_NAME, POWERSHELL_TOOL_NAME]);

const SEARCH_TARGET_TOOL_NAMES = READ_SEARCH_TOOL_NAMES.filter(
    toolName => toolName !== FILE_READ_TOOL_NAME,
);

const SEARCH_TOOLS = new Set([...SEARCH_TARGET_TOOL_NAMES, 'grep_search', 'find_by_name', 'codebase_search']);

function firstString(...values: unknown[]): string | undefined {
    for (const v of values) {
        if (typeof v === 'string') return v;
    }
    return undefined;
}

function resolveFilePath(obj: Record<string, unknown>): string | undefined {
    return firstString(
        obj.TargetFile, obj.targetFile, obj.target_file,
        obj.AbsolutePath, obj.absolutePath, obj.absolute_path,
        obj.path, obj.Path,
        obj.filePath, obj.file_path, obj.FilePath,
        obj.File, obj.file, obj.uri,
    );
}

function resolveLineRange(obj: Record<string, unknown>): [number, number] | undefined {
    const startLine = Number(obj.StartLine ?? obj.startLine ?? obj.start_line);
    const endLine = Number(obj.EndLine ?? obj.endLine ?? obj.end_line);
    if (Number.isFinite(startLine) && Number.isFinite(endLine) && startLine > 0 && endLine > 0) {
        return [startLine, endLine];
    }
    return undefined;
}

function resolveTaskId(obj: Record<string, unknown>): string | number | undefined {
    return (obj.task_id ?? obj.taskId ?? obj.id ?? obj.task) as string | number | undefined;
}

function resolveTaskTitle(obj: Record<string, unknown>): string | undefined {
    return firstString(obj.title, obj.name, obj.description);
}

/**
 * Extract target info from tool call input
 */
export function extractTargetInfo(toolCall: ToolCall): TargetInfo {
    const input = toolCall.input;
    const name = toolCall.name;

    // Some backends send primitive inputs (e.g. a file path or command string).
    if (typeof input === 'string') {
        const raw = input.trim();
        if (!raw) return { name };
        if (FILE_PATH_TOOLS.has(name)) return { name: extractFileName(raw), fullPath: raw };
        if (COMMAND_TOOLS.has(name)) return { name: truncateCommand(raw), fullPath: raw };
        if (SEARCH_TOOLS.has(name)) return { name: truncateText(raw, 40), fullPath: raw };
        return { name: raw };
    }

    if (!input || typeof input !== 'object') {
        return { name };
    }

    const obj = input as Record<string, unknown>;

    // File operations (Read, Write, Edit, list_dir, etc.) - unified path + line range extraction
    if (FILE_PATH_TOOLS.has(name)) {
        const path = resolveFilePath(obj);
        if (path) {
            const pagesRaw = obj.pages ?? obj.Pages;
            const pages = typeof pagesRaw === 'string' || typeof pagesRaw === 'number' ? String(pagesRaw) : undefined;
            const displayName = pages ? `${extractFileName(path)} [pages ${pages}]` : extractFileName(path);
            return {
                name: displayName,
                fullPath: path,
                lineRange: resolveLineRange(obj),
            };
        }
    }

    // NotebookEdit - extract path and cell index
    if (name === NOTEBOOK_EDIT_TOOL_NAME) {
        const path = firstString(obj.path, obj.Path);
        const cellIndex = obj.cellIndex as number | undefined;
        if (path) {
            return {
                name: extractFileName(path) + (cellIndex !== undefined ? ` [cell ${cellIndex}]` : ''),
                fullPath: path,
            };
        }
    }

    // Glob - extract pattern
    if (name === GLOB_TOOL_NAME) {
        const pattern = firstString(obj.pattern, obj.Pattern, obj.glob);
        const path = firstString(obj.path, obj.Path) ?? '.';
        if (pattern) {
            return { name: truncateText(pattern, 40), fullPath: `${pattern} in ${path}` };
        }
    }

    // Grep - extract pattern and path
    if (name === GREP_TOOL_NAME) {
        const pattern = firstString(obj.pattern, obj.Pattern, obj.regex);
        const path = firstString(obj.path, obj.Path) ?? '.';
        if (pattern) {
            return {
                name: `"${truncateText(pattern, 30)}" in ${extractFileName(path)}`,
                fullPath: `${pattern} in ${path}`,
            };
        }
    }

    // Command operations (Bash)
    if (COMMAND_TOOLS.has(name)) {
        const command = firstString(obj.CommandLine, obj.command, obj.Command);
        if (command) {
            return { name: truncateCommand(command), fullPath: command };
        }
    }

    // BashOutput - extract pid or command id
    if (name === BASH_OUTPUT_DISPLAY_TOOL_NAME) {
        const pid = (obj.pid ?? obj.commandId ?? obj.id) as string | number | undefined;
        return { name: pid ? `PID: ${pid}` : 'Background output' };
    }

    // KillShell - extract pid
    if (name === LEGACY_KILL_SHELL_TOOL_NAME) {
        const pid = (obj.pid ?? obj.processId) as string | number | undefined;
        return { name: pid ? `Kill PID: ${pid}` : 'Kill shell' };
    }

    // Search operations (grep_search, find_by_name, codebase_search)
    if (name === 'grep_search' || name === 'find_by_name' || name === 'codebase_search') {
        const query = firstString(obj.Query, obj.Pattern, obj.query, obj.pattern);
        if (query) {
            return { name: truncateText(query, 40), fullPath: query };
        }
    }

    // WebSearch / MCPSearch / ToolSearch
    if (name === WEB_SEARCH_TOOL_NAME || name === 'MCPSearch' || name === TOOL_SEARCH_TOOL_NAME) {
        const query = firstString(
            obj.query, obj.Query, obj.search, obj.pattern,
            obj.tool, obj.tool_name, obj.toolName, obj.text, obj.prompt,
        );
        if (query) {
            return { name: truncateText(query, 40), fullPath: query };
        }
    }

    // Browser operations
    if (name === 'read_url_content' || name === 'read_browser_page' || name === WEB_FETCH_TOOL_NAME) {
        const url = firstString(obj.Url, obj.url, obj.URL);
        if (url) {
            return { name: extractDomain(url), fullPath: url };
        }
    }

    // Task - extract description or agent type
    if (name === AGENT_TOOL_NAME || name === LEGACY_AGENT_TOOL_NAME) {
        const desc = firstString(
            obj.TaskName, obj.task_name, obj.taskName,
            obj.description, obj.Description, obj.title, obj.Title,
        );
        const prompt = firstString(obj.prompt, obj.Prompt);
        const subagentType = firstString(
            obj.subagent_type, obj.subagentType, obj.SubagentType,
            obj.subagent_name, obj.subagentName,
            obj.agent_type, obj.agentType, obj.agent_name, obj.agentName,
        );
        return {
            name: desc ? truncateText(desc, 50) : (subagentType ?? name),
            fullPath: desc ?? prompt,
            subagentType,
        };
    }

    if (name === TASK_CREATE_TOOL_NAME) {
        const title = resolveTaskTitle(obj);
        const taskId = resolveTaskId(obj);
        return {
            name: title ? truncateText(title, 50) : (taskId ? `Task ${taskId}` : 'Task create'),
            fullPath: title ?? (taskId ? String(taskId) : undefined),
        };
    }

    if (name === TASK_GET_TOOL_NAME) {
        const taskId = resolveTaskId(obj);
        return { name: taskId ? `Task ${taskId}` : 'Task details', fullPath: taskId ? String(taskId) : undefined };
    }

    if (name === TASK_LIST_TOOL_NAME) {
        return { name: 'Task list' };
    }

    if (name === TASK_UPDATE_TOOL_NAME) {
        const taskId = resolveTaskId(obj);
        const title = resolveTaskTitle(obj);
        const status = firstString(obj.status, obj.state);
        const label = title
            ? truncateText(title, 50)
            : taskId
              ? `Task ${taskId}${status ? ` (${status})` : ''}`
              : status
                ? `Task (${status})`
                : 'Task update';
        return { name: label, fullPath: title ?? (taskId ? String(taskId) : status) };
    }

    if (name === TASK_OUTPUT_TOOL_NAME) {
        const taskId = (obj.task_id ?? obj.taskId ?? obj.id ?? obj.task ?? obj.commandId ?? obj.pid) as string | number | undefined;
        return { name: taskId ? `Task ${taskId}` : 'Task output', fullPath: taskId ? String(taskId) : undefined };
    }

    if (name === TASK_STOP_TOOL_NAME) {
        const taskId = resolveTaskId(obj);
        const description = firstString(obj.description, obj.title, obj.name);
        const command = firstString(obj.command, obj.cmd);
        const label = description
            ? truncateText(description, 50)
            : command
              ? truncateCommand(command)
              : taskId
                ? `Task ${taskId}`
                : 'Task stop';
        return { name: label, fullPath: description ?? command ?? (taskId ? String(taskId) : undefined) };
    }

    if (name === ASK_USER_QUESTION_TOOL_NAME) {
        const question = firstString(obj.question, obj.prompt, obj.text);
        return { name: question ? truncateText(question, 50) : 'Question', fullPath: question };
    }

    if (name === LSP_TOOL_NAME) {
        const method = firstString(obj.method, obj.action, obj.operation);
        const symbol = firstString(obj.symbol, obj.query, obj.name, obj.identifier);
        const filePath = firstString(obj.filePath, obj.file_path, obj.path, obj.uri);
        const line = (obj.line ?? obj.Line ?? obj.startLine) as number | undefined;
        const target = filePath ? `${extractFileName(filePath)}${typeof line === 'number' ? `:${line}` : ''}` : undefined;
        const label = symbol
            ? `${method ? `${method}: ` : ''}${truncateText(symbol, 40)}`
            : method ?? target ?? LSP_TOOL_NAME;
        return { name: label, fullPath: filePath ?? symbol ?? method };
    }

    if (name === 'task_boundary') {
        const taskName = obj.TaskName as string | undefined;
        const taskStatus = obj.TaskStatus as string | undefined;
        return { name: taskName ?? taskStatus ?? 'Task' };
    }

    if (name === TODO_WRITE_TOOL_NAME) {
        const tasks = (obj.tasks ?? obj.todos ?? obj.items) as unknown[];
        const count = Array.isArray(tasks) ? tasks.length : 0;
        return { name: count > 0 ? `${count} task${count !== 1 ? 's' : ''}` : 'Tasks' };
    }

    if (name === EXIT_PLAN_MODE_TOOL_NAME || name === ENTER_PLAN_MODE_TOOL_NAME) {
        const plan = obj.plan as string | undefined;
        const label = name === ENTER_PLAN_MODE_TOOL_NAME ? 'Enter plan mode' : 'Exit plan mode';
        return { name: plan ? truncateText(plan, 50) : label, fullPath: plan };
    }

    if (name === SKILL_TOOL_NAME) {
        const skillName = firstString(obj.skill, obj.name, obj.skillName);
        return { name: skillName ?? 'Skill' };
    }

    if (name === 'SlashCommand') {
        const command = firstString(obj.command, obj.cmd);
        return { name: command ? `/${command}` : 'Command' };
    }

    // MCP tools - extract server and tool name
    if (isMcpToolName(name)) {
        const info = mcpInfoFromString(name);
        const server = info?.serverName || 'unknown';
        const tool = info?.toolName || name;

        const url = firstString(obj.url, obj.Url, obj.URL);
        const path = firstString(obj.path, obj.Path);
        const query = firstString(obj.query, obj.Query);

        let target = `${server}:${tool}`;
        if (url) target = extractDomain(url);
        else if (path) target = extractFileName(path);
        else if (query) target = truncateText(query, 30);

        return { name: target, fullPath: url ?? path ?? query };
    }

    // Fallback
    return { name: toolCall.name };
}

function extractFileName(path: string): string {
    const parts = path.split(/[/\\]/);
    return parts[parts.length - 1] || path;
}

function truncateText(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen) + '...';
}

function truncateCommand(command: string): string {
    const singleLine = command.replace(/\n/g, ' ').trim();
    // Short commands: show in full
    if (singleLine.length <= 40) return singleLine;
    // Long commands: show only the binary name to avoid cluttered paths/flags
    const firstToken = singleLine.split(/\s+/)[0];
    return firstToken.split(/[/\\]/).pop() || firstToken;
}

function extractDomain(url: string): string {
    try {
        const parsed = new URL(url);
        return parsed.hostname;
    } catch {
        /* expected: URL may be malformed; fallback to truncated string */
        return url.slice(0, 30) + (url.length > 30 ? '...' : '');
    }
}

export function isTaskBoundary(toolName: string): boolean {
    return toolName === 'task_boundary';
}
