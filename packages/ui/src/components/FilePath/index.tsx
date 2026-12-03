/**
 * FilePath Component
 * Shared component for displaying clickable file/directory paths
 * Used across: MarkdownContent, ToolResultDisplay, SmartToolInput
 */

import { useCallback, type KeyboardEvent } from 'react';

/** 可点击的 span 也要能用键盘激活：Enter / Space 等同点击。 */
function linkKeyProps(canClick: boolean, label: string, activate: () => void) {
    if (!canClick) return {};
    return {
        role: 'link' as const,
        tabIndex: 0,
        'aria-label': label,
        onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                activate();
            }
        },
    };
}
import { postMessage } from '../../bridge';
import { cn } from '../../lib/utils';
import { FileIcon, FolderOpenIcon } from 'lucide-react';

export interface FilePathProps {
    /** File or directory path */
    path: string;
    /** Optional line range to jump to [startLine, endLine] */
    lineRange?: [number, number];
    /** Display variant */
    variant?: 'inline' | 'block' | 'compact';
    /** Show file/folder icon */
    showIcon?: boolean;
    /** Custom class name */
    className?: string;
    /** Click handler override (if not provided, uses default openFile behavior) */
    onClick?: (path: string) => void;
}

// Common file extensions for heuristic path detection
const COMMON_EXTENSIONS = new Set([
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'md', 'mdx',
    'py', 'pyw', 'pyi', 'go', 'rs', 'java', 'kt', 'kts', 'scala',
    'c', 'cpp', 'cc', 'cxx', 'h', 'hpp', 'hxx', 'cs', 'fs',
    'rb', 'php', 'swift', 'm', 'mm', 'pl', 'pm', 'lua',
    'html', 'htm', 'css', 'scss', 'sass', 'less', 'styl',
    'vue', 'svelte', 'astro', 'jsx', 'tsx',
    'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf',
    'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
    'txt', 'log', 'env', 'gitignore', 'dockerignore',
    'sql', 'graphql', 'gql', 'proto', 'thrift',
    'lock', 'sum', 'mod', 'gradle', 'cmake',
    'png', 'jpg', 'jpeg', 'gif', 'svg', 'ico', 'webp',
    'woff', 'woff2', 'ttf', 'eot', 'otf',
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
]);

/**
 * Check if text looks like a file path (not directory)
 * Uses heuristic rules to detect file paths in various formats:
 * - Absolute Unix paths: /Users/xxx/file.ts
 * - Absolute Windows paths: C:\Users\xxx\file.ts
 * - Relative paths: ./src/App.tsx, ../package.json
 * - Project paths with extensions: src/components/Button.tsx
 * - Paths with line numbers: file.py:14, file.py:14-20
 * 
 * NOTE: Only matches files (must have extension), not directories
 */
export function isFilePath(text: string): boolean {
    const trimmed = text.trim();
    
    // Basic exclusion checks
    if (trimmed.includes('\n')) return false;
    if (trimmed.length > 300 || trimmed.length < 2) return false;
    if (!trimmed.includes('/') && !trimmed.includes('\\')) return false;
    
    // Exclude URLs
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return false;
    
    // Remove optional line number suffix for validation
    const pathWithoutLine = trimmed.replace(/:\d+(-\d+)?$/, '');
    
    // Exclude directories (paths ending with / or \)
    if (pathWithoutLine.endsWith('/') || pathWithoutLine.endsWith('\\')) return false;
    
    // Must have a file extension
    const extMatch = pathWithoutLine.match(/\.([a-zA-Z0-9]+)$/);
    if (!extMatch) return false;
    
    const hasKnownExtension = COMMON_EXTENSIONS.has(extMatch[1].toLowerCase());
    
    // 1. Absolute Unix path (starts with /)
    if (pathWithoutLine.startsWith('/')) {
        if (pathWithoutLine === '/') return false;
        // Valid Unix path: no spaces, no invalid chars, must have extension
        return /^\/[^\s<>"|?*\0]+\.[a-zA-Z0-9]+$/.test(pathWithoutLine);
    }
    
    // 2. Absolute Windows path (C:\ or C:/)
    if (/^[A-Za-z]:[\\/]/.test(pathWithoutLine)) {
        return /^[A-Za-z]:[\\/][^\s<>"|?*\0]*\.[a-zA-Z0-9]+$/.test(pathWithoutLine);
    }
    
    // 3. Relative path starting with ./ or ../
    if (/^\.\.?[\\/]/.test(pathWithoutLine)) {
        return /^\.\.?[\\/][^\s<>"|?*\0]+\.[a-zA-Z0-9]+$/.test(pathWithoutLine);
    }
    
    // 4. Other cases: require known file extension
    if (!hasKnownExtension) return false;
    
    // No spaces allowed in implicit paths
    if (pathWithoutLine.includes(' ')) return false;
    
    // Validate characters: allow word chars, dots, dashes, underscores, @, path separators
    // Also allow some unicode for international filenames
    if (!/^[\w\u4e00-\u9fff\u00C0-\u024F\-_.@/\\]+$/.test(pathWithoutLine)) return false;
    
    return true;
}

/**
 * Parse file path with optional line number
 * Input: "file.py:14" or "file.py:14-20" or "file.py"
 * Output: { path: "file.py", lineRange?: [14, 14] or [14, 20] }
 */
export function parseFilePathWithLine(text: string): { 
    path: string; 
    lineRange?: [number, number];
} {
    const trimmed = text.trim();
    
    // Match path:line or path:start-end or path:line:col
    const match = trimmed.match(/^(.+?):(\d+)(?:-(\d+)|:(\d+))?$/);
    
    if (match) {
        const path = match[1];
        const startLine = parseInt(match[2], 10);
        const endLine = match[3] ? parseInt(match[3], 10) : startLine;
        // Ignore column number (match[4]) for now
        
        return {
            path,
            lineRange: [startLine, endLine],
        };
    }
    
    return { path: trimmed };
}

/**
 * Check if path is a directory (ends with /)
 */
export function isDirectory(path: string): boolean {
    return path.trim().endsWith('/') || path.trim().endsWith('\\');
}

/**
 * Extract file name from path
 */
export function getFileName(path: string): string {
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
    return parts[parts.length - 1] || path;
}

/**
 * Extract directory path from file path
 */
export function getDirPath(path: string): string {
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
    parts.pop();
    return parts.join('/');
}

/**
 * Shared FilePath component for displaying clickable file paths
 */
export function FilePath({
    path,
    lineRange: externalLineRange,
    variant = 'inline',
    showIcon = true,
    className = '',
    onClick,
}: FilePathProps) {
    // Parse path with optional embedded line number (e.g., "file.py:14")
    const parsed = parseFilePathWithLine(path.trim());
    const actualPath = parsed.path;
    // External lineRange takes precedence over parsed lineRange
    const lineRange = externalLineRange || parsed.lineRange;
    
    const isDir = isDirectory(actualPath);
    const canClick = !isDir; // Directories can't be "opened"
    
    const handleClick = useCallback(() => {
        if (!canClick) return;
        
        if (onClick) {
            onClick(actualPath);
        } else {
            postMessage({
                type: 'openFile',
                path: actualPath,
                lineRange,
            });
        }
    }, [actualPath, lineRange, onClick, canClick]);
    
    // Display the original path (including line number if present)
    const displayPath = path.trim();
    
    return (
        <span 
            data-slot="file-path"
            data-variant={variant}
            data-kind={isDir ? 'directory' : 'file'}
            data-clickable={canClick ? 'true' : undefined}
            className={cn(
                'inline-flex items-center gap-1 rounded-sm font-mono text-sm transition-colors duration-75',
                isDir ? 'cursor-default text-warning' : 'text-link hover:text-link-hover',
                canClick && 'group/filepath cursor-pointer focus-visible:rounded-xs focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-primary',
                variant === 'inline' && [
                    'shrink-0 border border-border bg-muted px-[5px] py-px align-baseline text-[0.9em] leading-[1.4]',
                    canClick && 'hover:border-link hover:bg-accent',
                ],
                variant === 'block' && [
                    'my-1.5 flex rounded-md border border-border bg-secondary px-2.5 py-1.5',
                    canClick && 'hover:border-link/50 hover:bg-accent',
                ],
                variant === 'compact' && [
                    'px-1 py-0.5',
                    canClick && 'hover:bg-accent',
                ],
                className,
            )}
            onClick={canClick ? handleClick : undefined}
            title={canClick ? `Open ${actualPath}${lineRange ? `:${lineRange[0]}` : ''}` : displayPath}
            {...linkKeyProps(canClick, `Open ${actualPath}${lineRange ? `:${lineRange[0]}` : ''}`, handleClick)}
        >
            {showIcon && (
                <span
                    data-slot="file-path-icon"
                    className={cn(
                        'flex shrink-0 items-center opacity-70',
                        variant === 'inline' ? '[&_svg]:size-[11px]' : variant === 'block' ? '[&_svg]:size-3.5' : '[&_svg]:size-3',
                        isDir && 'text-warning',
                        canClick && 'group-hover/filepath:opacity-100',
                    )}
                >
                    {isDir ? <FolderOpenIcon /> : <FileIcon />}
                </span>
            )}
            <span
                data-slot="file-path-text"
                className={cn('truncate', canClick && 'group-hover/filepath:underline')}
            >
                {displayPath}
            </span>
        </span>
    );
}

/**
 * File path for use in file lists (with file name highlighted)
 */
export function FilePathWithDetails({
    path,
    lineRange: externalLineRange,
    showIcon = true,
    className = '',
}: Omit<FilePathProps, 'variant'>) {
    // Parse path with optional embedded line number
    const parsed = parseFilePathWithLine(path.trim());
    const actualPath = parsed.path;
    const lineRange = externalLineRange || parsed.lineRange;
    
    const isDir = isDirectory(actualPath);
    const fileName = getFileName(actualPath);
    const dirPath = getDirPath(actualPath);
    const canClick = !isDir;
    
    const handleClick = useCallback(() => {
        if (!canClick) return;
        postMessage({
            type: 'openFile',
            path: actualPath,
            lineRange,
        });
    }, [actualPath, lineRange, canClick]);
    
    return (
        <span 
            data-slot="file-path-details"
            data-kind={isDir ? 'directory' : 'file'}
            data-clickable={canClick ? 'true' : undefined}
            className={cn(
                'flex items-center gap-2 rounded-sm bg-secondary px-2 py-1.5 transition-colors duration-75',
                canClick && 'group/fpdetails cursor-pointer hover:bg-accent focus-visible:rounded-xs focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-primary',
                className,
            )}
            onClick={canClick ? handleClick : undefined}
            title={canClick ? `Open ${actualPath}${lineRange ? `:${lineRange[0]}` : ''}` : actualPath}
            {...linkKeyProps(canClick, `Open ${actualPath}${lineRange ? `:${lineRange[0]}` : ''}`, handleClick)}
        >
            {showIcon && (
                <span
                    data-slot="file-path-details-icon"
                    className="flex shrink-0 items-center text-muted-foreground [&_svg]:size-3.5"
                >
                    {isDir ? <FolderOpenIcon /> : <FileIcon />}
                </span>
            )}
            <span data-slot="file-path-details-info" className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span
                    data-slot="file-path-details-name"
                    className="truncate text-sm font-medium text-foreground transition-colors duration-75 group-hover/fpdetails:text-link-hover"
                >
                    {fileName}
                </span>
                {dirPath && (
                    <span
                        data-slot="file-path-details-dir"
                        className="truncate font-mono text-xs text-muted-foreground"
                    >
                        {dirPath}
                    </span>
                )}
            </span>
            {lineRange && (
                <span
                    data-slot="file-path-details-range"
                    className="shrink-0 rounded-[3px] bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
                >
                    L{lineRange[0]}{lineRange[1] !== lineRange[0] ? `-${lineRange[1]}` : ''}
                </span>
            )}
        </span>
    );
}

export default FilePath;
