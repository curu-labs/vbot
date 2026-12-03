/**
 * Builtin slash command metadata — the single source every surface reads:
 * the v2 slash menu (packages/ui SlashMenu) renders from this list, and
 * hosts (VSCode extension webviewMessageRouter, desktop-shell) intercept
 * the same names. Adding a builtin command = add a row here + a handler in
 * the host(s) + i18n strings for `descriptionKey`.
 *
 * `hosts: 'all'` commands must be handled by every host (they only need
 * host-agnostic capabilities); `hosts: 'vscode'` commands may use VSCode
 * APIs and are filtered out of the menu on other hosts.
 */

export type SlashCommandHost = 'vscode' | 'desktop';

export interface BuiltinSlashCommand {
    name: string;
    /** i18n key (V2Slash.*) for the menu detail line. */
    descriptionKey: string;
    hosts: 'all' | 'vscode';
}

export const BUILTIN_SLASH_COMMANDS: readonly BuiltinSlashCommand[] = [
    { name: 'clear', descriptionKey: 'V2Slash.BuiltinClear', hosts: 'all' },
    { name: 'compact', descriptionKey: 'V2Slash.BuiltinCompact', hosts: 'all' },
    { name: 'init', descriptionKey: 'V2Slash.BuiltinInit', hosts: 'all' },
    { name: 'commit', descriptionKey: 'V2Slash.BuiltinCommit', hosts: 'all' },
    { name: 'review', descriptionKey: 'V2Slash.BuiltinReview', hosts: 'all' },
    { name: 'memory', descriptionKey: 'V2Slash.BuiltinMemory', hosts: 'vscode' },
    { name: 'export', descriptionKey: 'V2Slash.BuiltinExport', hosts: 'vscode' },
    { name: 'cost', descriptionKey: 'V2Slash.BuiltinCost', hosts: 'vscode' },
    { name: 'usage', descriptionKey: 'V2Slash.BuiltinUsage', hosts: 'vscode' },
    { name: 'status', descriptionKey: 'V2Slash.BuiltinStatus', hosts: 'vscode' },
    { name: 'doctor', descriptionKey: 'V2Slash.BuiltinDoctor', hosts: 'vscode' },
    { name: 'context', descriptionKey: 'V2Slash.BuiltinContext', hosts: 'vscode' },
    { name: 'agents', descriptionKey: 'V2Slash.BuiltinAgents', hosts: 'vscode' },
    { name: 'model', descriptionKey: 'V2Slash.BuiltinModel', hosts: 'vscode' },
    { name: 'resume', descriptionKey: 'V2Slash.BuiltinResume', hosts: 'vscode' },
    { name: 'branch', descriptionKey: 'V2Slash.BuiltinBranch', hosts: 'vscode' },
    { name: 'rename', descriptionKey: 'V2Slash.BuiltinRename', hosts: 'vscode' },
];

/** Commands a given host must intercept; the menu filters by the same rule. */
export function builtinSlashCommandsForHost(host: SlashCommandHost): readonly BuiltinSlashCommand[] {
    return host === 'vscode'
        ? BUILTIN_SLASH_COMMANDS
        : BUILTIN_SLASH_COMMANDS.filter((command) => command.hosts === 'all');
}

/** The host the webview is running inside, injected by each shell
 * (`__vcoderHost`). Unknown → show everything (back-compat). */
export function detectSlashCommandHost(globalScope: unknown): SlashCommandHost | 'all' {
    const value = (globalScope as { __vcoderHost?: unknown } | null | undefined)?.__vcoderHost;
    return value === 'vscode' || value === 'desktop' ? value : 'all';
}
