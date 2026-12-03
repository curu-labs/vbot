/**
 * Desktop Sidebar - Persistent session list for Electron desktop app
 */

import { Archive, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Diff, Folder, GitBranch, GitFork, MessageSquare, Plus, Search, Settings, Trash2, TriangleAlert } from 'lucide-react';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { HistorySession } from '@vcoder/shared';
import { useStore } from '@vcoder/ui/store/useStore';
import { shallow } from '@vcoder/ui/store/createStore';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { postMessage } from '@vcoder/ui/bridge';
import { sanitizeSessionTitle } from '@vcoder/ui/utils/sanitizeTitle';
import { groupByDate } from '@vcoder/ui/utils/timeFormat';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@vcoder/ui/components/alert-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@vcoder/ui/components/popover';
import { Collapsible, CollapsibleContent } from '@vcoder/ui/components/collapsible';
import { Button } from '@vcoder/ui/components/button';
import { cn } from '@vcoder/ui/lib/utils';
import type { InspectorTab } from './DesktopInspector';
import { selectDesktopTasks, desktopTasksEqual, type DesktopTaskStatus } from './desktopTaskNavigation';

const PROJECT_THREAD_PAGE_SIZE = 15;

interface DesktopSidebarProps {
    collapsed: boolean;
    onToggleCollapse: () => void;
    onShowEcosystem?: () => void;
    /** 当前右侧 Inspector 打开的页签（null 表示已收起） */
    activeInspectorTab?: InspectorTab | null;
    /** 打开或切换右侧 Inspector 页签 */
    onOpenInspectorTab?: (tab: InspectorTab) => void;
    /** 打开全局命令面板 (⌘K) */
    onOpenCommandPalette?: () => void;
}

export function DesktopSidebar({
    collapsed,
    onToggleCollapse,
    onShowEcosystem,
    activeInspectorTab = null,
    onOpenInspectorTab,
    onOpenCommandPalette,
}: DesktopSidebarProps) {
    const { t, language } = useI18n();
    const zh = language.startsWith('zh');
    const label = (cn: string, en: string) => zh ? cn : en;
    const [searchQuery, setSearchQuery] = useState('');
    const [taskFilter, setTaskFilter] = useState<DesktopTaskStatus | 'all'>('all');
    const taskRows = useStore(selectDesktopTasks, desktopTasksEqual);
    const historyHasMore = useStore(s => s.historyHasMore);
    const taskLabels: Record<DesktopTaskStatus, string> = { running: label('运行中', 'Running'), attention: label('待处理', 'Needs attention'), failed: label('失败', 'Failed'), completed: label('已完成', 'Completed'), stopped: label('已停止', 'Stopped') };
    const visibleTasks = taskRows.filter(row => (taskFilter === 'all' || row.status === taskFilter) && row.title.toLowerCase().includes(searchQuery.trim().toLowerCase()));
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
    const [projectMenuOpen, setProjectMenuOpen] = useState(false);
    const [showWorktreeInput, setShowWorktreeInput] = useState(false);
    const [worktreeTargetProject, setWorktreeTargetProject] = useState<string | null>(null);
    const [worktreeName, setWorktreeName] = useState('');
    const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set());
    const [showArchived, setShowArchived] = useState(false);
    const [visibleThreadCounts, setVisibleThreadCounts] = useState<Record<string, number>>({});
    const worktreeInputRef = useRef<HTMLInputElement>(null);
    const sessionsRef = useRef<HTMLDivElement>(null);

    const {
        historySessions,
        currentSessionId,
        viewMode,
        exitHistoryMode,
        removeSessionState,
        pendingApprovalsCount,
        pendingFileChangesCount,
        queuedMessagesCount,
        isLoading,
        isStopping,
        desktopWorkspaceState,
        currentWorktree,
        sessionLedgerCount,
    } = useStore(
        (s) => ({
            historySessions: s.historySessions,
            currentSessionId: s.currentSessionId,
            viewMode: s.viewMode,
            exitHistoryMode: s.exitHistoryMode,
            removeSessionState: s.removeSessionState,
            pendingApprovalsCount: s.pendingApprovals.length,
            pendingFileChangesCount: s.pendingFileChanges.length,
            queuedMessagesCount: s.queuedMessages.length,
            isLoading: s.isLoading,
            isStopping: s.isStopping,
            desktopWorkspaceState: s.desktopWorkspaceState,
            currentWorktree: s.currentWorktree,
            sessionLedgerCount: s.currentSessionId
                ? (s.changeLedgerBySession[s.currentSessionId]?.length ?? 0)
                : 0,
        }),
        shallow,
    );

    // Fetch history on mount
    useEffect(() => {
        postMessage({ type: 'listHistory' });
    }, [desktopWorkspaceState?.workspaceRoot]);

    // Listen for worktree creator trigger (⌥⇧W / EmptyState quick card)
    useEffect(() => {
        const onOpenWt = () => {
            setShowWorktreeInput(true);
            setTimeout(() => worktreeInputRef.current?.focus(), 20);
        };
        window.addEventListener('vcoder:openWorktreeCreator', onOpenWt);
        return () => window.removeEventListener('vcoder:openWorktreeCreator', onOpenWt);
    }, []);

    const archivedSet = useMemo(
        () => new Set(desktopWorkspaceState?.archivedThreadIds ?? []),
        [desktopWorkspaceState?.archivedThreadIds],
    );
    const sessionWorktreesMap = desktopWorkspaceState?.sessionWorktrees ?? {};
    const workspaceRoot = desktopWorkspaceState?.workspaceRoot ?? '';

    const activeProjectRawSessions = useMemo(() => {
        const merged = new Map<string, HistorySession>();
        for (const item of historySessions) {
            merged.set(item.id, item);
        }
        const fromTree = workspaceRoot ? desktopWorkspaceState?.projectThreads?.[workspaceRoot] : undefined;
        if (Array.isArray(fromTree)) {
            for (const item of fromTree) {
                if (!merged.has(item.id)) merged.set(item.id, item);
            }
        }
        return Array.from(merged.values());
    }, [historySessions, desktopWorkspaceState?.projectThreads, workspaceRoot]);

    const archivedCount = useMemo(() => {
        let count = 0;
        const counted = new Set<string>();
        for (const s of activeProjectRawSessions) {
            if (archivedSet.has(s.id) && !counted.has(s.id)) {
                counted.add(s.id);
                count++;
            }
        }
        for (const list of Object.values(desktopWorkspaceState?.projectThreads ?? {})) {
            for (const s of list) {
                if (archivedSet.has(s.id) && !counted.has(s.id)) {
                    counted.add(s.id);
                    count++;
                }
            }
        }
        return count;
    }, [activeProjectRawSessions, desktopWorkspaceState?.projectThreads, archivedSet]);

    // Local search + archive filter for active project
    const filteredSessions = useMemo(() => {
        const query = searchQuery.trim().toLowerCase();
        return activeProjectRawSessions.filter((s) => {
            const isArchived = archivedSet.has(s.id);
            if (showArchived ? !isArchived : isArchived) return false;
            if (!query) return true;
            const title = sanitizeSessionTitle(s.title, s.id).toLowerCase();
            return title.includes(query);
        });
    }, [activeProjectRawSessions, searchQuery, archivedSet, showArchived]);

    // Group sessions by date
    const groupedSessions = useMemo(
        () => groupByDate<HistorySession>(
            filteredSessions,
            (s) => s.updatedAt,
            language,
        ),
        [filteredSessions, language],
    );

    const projectTreeNodes = useMemo(() => {
        const out: Array<{
            path: string;
            name: string;
            gitBranch?: string | null;
            isCurrent: boolean;
            threads: HistorySession[];
        }> = [];
        const seen = new Set<string>();
        const query = searchQuery.trim().toLowerCase();
        const filterThreads = (raw: HistorySession[]) =>
            raw.filter((s) => {
                const isArchived = archivedSet.has(s.id);
                if (showArchived ? !isArchived : isArchived) return false;
                if (!query) return true;
                return sanitizeSessionTitle(s.title, s.id).toLowerCase().includes(query);
            });

        const activeKey = workspaceRoot || '__current_workspace__';
        seen.add(activeKey);
        out.push({
            path: activeKey,
            name:
                desktopWorkspaceState?.workspaceName ||
                (workspaceRoot ? workspaceRoot.split(/[\\/]/).pop() : '') ||
                'VCoder',
            gitBranch: currentWorktree?.branch || desktopWorkspaceState?.gitBranch || null,
            isCurrent: true,
            threads: filteredSessions,
        });
        for (const proj of desktopWorkspaceState?.recentProjects ?? []) {
            if (!proj.path || seen.has(proj.path)) continue;
            seen.add(proj.path);
            out.push({
                path: proj.path,
                name: proj.name || proj.path.split(/[\\/]/).pop() || proj.path,
                gitBranch: proj.gitBranch ?? null,
                isCurrent: false,
                threads: filterThreads(desktopWorkspaceState?.projectThreads?.[proj.path] ?? []),
            });
        }
        return out;
    }, [
        workspaceRoot,
        desktopWorkspaceState?.workspaceName,
        desktopWorkspaceState?.gitBranch,
        desktopWorkspaceState?.recentProjects,
        desktopWorkspaceState?.projectThreads,
        currentWorktree?.branch,
        filteredSessions,
        archivedSet,
        showArchived,
        searchQuery,
    ]);

    const toggleProjectCollapsed = useCallback((projectPath: string) => {
        setCollapsedProjects((prev) => {
            const next = new Set(prev);
            if (next.has(projectPath)) next.delete(projectPath);
            else next.add(projectPath);
            return next;
        });
    }, []);

    const handleNewChat = useCallback(() => {
        postMessage({ type: 'newSession' });
    }, []);

    const handleCreateWorktree = useCallback(() => {
        const trimmed = worktreeName.trim();
        const generatedName = trimmed || `wt-${Date.now().toString(36)}`;
        if (worktreeTargetProject && worktreeTargetProject !== workspaceRoot) {
            postMessage({
                type: 'openProjectThread',
                projectPath: worktreeTargetProject,
                worktreeName: generatedName,
            });
        } else {
            postMessage({
                type: 'createWorktreeSession',
                name: generatedName,
            });
        }
        setWorktreeName('');
        setWorktreeTargetProject(null);
        setShowWorktreeInput(false);
    }, [worktreeName, worktreeTargetProject, workspaceRoot]);

    const workspaceName = desktopWorkspaceState?.workspaceName || 'VCoder';
    const activeBranch = currentWorktree?.branch || desktopWorkspaceState?.gitBranch || null;
    // This summary belongs to the selected session, never the whole workspace.
    const reviewBadgeCount = pendingFileChangesCount || sessionLedgerCount;

    const handleLoadSession = useCallback((sessionId: string) => {
        // If viewing a history session and clicking it again, exit history mode
        if (viewMode === 'history' && currentSessionId === sessionId) {
            exitHistoryMode();
            return;
        }
        postMessage({ type: 'loadHistory', sessionId });
    }, [viewMode, currentSessionId, exitHistoryMode]);

    const handleDeleteSession = useCallback((e: React.MouseEvent, sessionId: string) => {
        e.stopPropagation();
        setPendingDeleteId(sessionId);
    }, []);

    const confirmDeleteSession = useCallback(() => {
        if (!pendingDeleteId) return;
        const sessionId = pendingDeleteId;
        setPendingDeleteId(null);
        setDeletingId(sessionId);
        if (viewMode === 'history' && currentSessionId === sessionId) {
            exitHistoryMode();
        }
        removeSessionState(sessionId);
        postMessage({ type: 'deleteHistory', sessionId });
        setTimeout(() => setDeletingId(null), 300);
    }, [pendingDeleteId, viewMode, currentSessionId, exitHistoryMode, removeSessionState]);

    const isActive = useCallback((sessionId: string) => {
        return currentSessionId === sessionId;
    }, [currentSessionId]);
    const statusKey = isStopping
        ? 'Workbench.StatusStopping'
        : pendingApprovalsCount > 0
            ? 'Workbench.StatusApproval'
            : isLoading
                ? 'Workbench.StatusRunning'
                : queuedMessagesCount > 0
                    ? 'Workbench.StatusQueued'
                    : 'Workbench.Review';
    const statusTone = isStopping
        ? 'stopping'
        : pendingApprovalsCount > 0
            ? 'approval'
            : isLoading
                ? 'running'
                : queuedMessagesCount > 0
                    ? 'queued'
                    : 'review';
    const hasWorkbenchActivity = isLoading || isStopping || reviewBadgeCount > 0 || queuedMessagesCount > 0 || pendingApprovalsCount > 0;

    const handleOpenReview = useCallback(() => {
        if (onOpenInspectorTab) {
            onOpenInspectorTab('changes');
        }
        window.dispatchEvent(new CustomEvent('vcoder:focusPendingChanges'));
    }, [onOpenInspectorTab]);

    const handleOpenQueue = useCallback(() => {
        window.dispatchEvent(new CustomEvent('vcoder:focusQueue'));
    }, []);

    const handleFocusApproval = useCallback(() => {
        window.dispatchEvent(new CustomEvent('vcoder:focusFloatingApproval'));
    }, []);

    const projectItemCls = (isCurrent?: boolean) =>
        cn(
            'flex min-h-[30px] min-w-0 flex-1 items-center gap-1.5 rounded-sm border-none bg-transparent px-1.5 text-left font-sans text-[11.5px] text-secondary-foreground hover:bg-muted hover:text-foreground [--ico-sz:12px] [&_svg]:size-3 [&_svg]:shrink-0',
            isCurrent && 'font-semibold text-foreground',
        );

    const workbenchChipCls = (active = false, approval = false) =>
        cn(
            'grid min-h-[30px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 rounded-md border border-transparent bg-transparent px-1.5 text-left font-sans text-[11.5px] text-secondary-foreground transition-colors duration-100 hover:border-primary/35 hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-45 [--ico-sz:13px] [&_svg]:size-[13px] [&_svg]:opacity-70 hover:[&_svg]:opacity-100',
            active && 'border-primary/35 bg-muted text-foreground',
            approval && 'text-warning',
        );

    const workbenchChipBadgeCls = (approval = false) =>
        cn(
            'min-w-[18px] rounded-full bg-accent px-[5px] text-center text-2xs leading-4 font-bold text-foreground',
            approval && 'bg-warning-subtle text-warning',
        );

    return (
        <aside
            data-slot="desktop-sidebar"
            data-collapsed={collapsed ? 'true' : 'false'}
            className={cn(
                'flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-secondary transition-[width,min-width] duration-150 ease-out-vc motion-reduce:transition-none [@media(max-height:600px)]:overflow-y-auto [&_button:focus-visible]:outline-2 [&_button:focus-visible]:-outline-offset-2 [&_button:focus-visible]:outline-foreground [&_input:focus-visible]:outline-2 [&_input:focus-visible]:-outline-offset-2 [&_input:focus-visible]:outline-foreground [&_[role=button]:focus-visible]:outline-2 [&_[role=button]:focus-visible]:-outline-offset-2 [&_[role=button]:focus-visible]:outline-foreground',
                collapsed ? 'w-14 min-w-14' : 'w-56 min-w-56',
            )}
            aria-label={label('项目与会话', 'Projects and conversations')}
        >
            {/* Header: Brand / Project Switcher + Collapse */}
            <Popover open={!collapsed && projectMenuOpen} onOpenChange={setProjectMenuOpen}>
                <div
                    data-slot="sidebar-header"
                    className="flex min-h-10 shrink-0 items-center justify-between px-2 pt-2 pb-1"
                >
                    {!collapsed && (
                        <div data-slot="sidebar-brand" className="flex min-w-0 flex-1 items-center gap-2">
                            <PopoverTrigger
                                data-slot="sidebar-project-trigger"
                                className="flex max-w-full min-w-0 items-center gap-[5px] rounded-md border border-transparent bg-transparent px-1.5 py-[3px] font-sans text-foreground hover:border-border hover:bg-muted [--ico-sz:13px] [&_svg]:size-[13px] [&_svg]:shrink-0"
                                title={desktopWorkspaceState?.workspaceRoot || label('切换项目或 worktree', 'Switch project or worktree')}
                                aria-label={label('切换项目或 worktree', 'Switch project or worktree')}
                            >
                                <Folder />
                                <span
                                    data-slot="sidebar-brand-name"
                                    className="truncate text-[13.5px] font-semibold text-foreground"
                                >
                                    {workspaceName}
                                </span>
                                {activeBranch && (
                                    <span
                                        data-slot="sidebar-branch-pill"
                                        className="inline-flex max-w-16 items-center gap-[3px] rounded-full bg-muted px-[5px] py-px font-mono text-2xs text-muted-foreground [--ico-sz:10px] [&_svg]:size-2.5 [&_svg]:shrink-0"
                                    >
                                        <GitBranch />
                                        <span className="truncate">{activeBranch}</span>
                                    </span>
                                )}
                                {projectMenuOpen ? <ChevronUp /> : <ChevronDown />}
                            </PopoverTrigger>
                        </div>
                    )}
                    <button
                        type="button"
                        data-slot="sidebar-toggle"
                        className="flex size-8 shrink-0 items-center justify-center rounded-md border-none bg-transparent text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground [--ico-sz:14px] [&_svg]:size-3.5"
                        onClick={onToggleCollapse}
                        title={collapsed ? t('Common.ExpandSidebar') : t('Common.CollapseSidebar')}
                        aria-label={collapsed ? t('Common.ExpandSidebar') : t('Common.CollapseSidebar')}
                    >
                        {collapsed ? <ChevronRight /> : <ChevronLeft />}
                    </button>
                </div>

                {/* Project & Worktree Switcher Popover */}
                <PopoverContent
                    portal={false}
                    data-sidebar-slot="project-menu"
                    className="mx-2.5 mb-2 flex max-h-[min(460px,65vh)] w-[204px] flex-col gap-1.5 overflow-y-auto rounded-md border border-border bg-card p-1.5 shadow-pop"
                    role="region"
                    aria-label={label('项目与 worktree', 'Projects and worktrees')}
                >
                    {desktopWorkspaceState?.worktrees && desktopWorkspaceState.worktrees.length > 0 && (
                        <div data-slot="sidebar-project-section" className="flex flex-col gap-0.5">
                            <div
                                data-slot="sidebar-project-section-title"
                                className="px-1.5 py-0.5 text-2xs font-semibold tracking-wider text-muted-foreground uppercase"
                            >
                                Worktrees
                            </div>
                            {desktopWorkspaceState.worktrees.map((wt) => (
                                <button
                                    key={wt.path}
                                    type="button"
                                    data-slot="sidebar-project-item"
                                    data-current={wt.isCurrent ? 'true' : undefined}
                                    className={projectItemCls(wt.isCurrent)}
                                    onClick={() => {
                                        setProjectMenuOpen(false);
                                        if (!wt.isCurrent) {
                                            postMessage({ type: 'switchWorkspace', path: wt.path });
                                        }
                                    }}
                                    title={wt.path}
                                >
                                    <GitBranch />
                                    <span data-slot="sidebar-project-item-name" className="min-w-0 flex-1 truncate">
                                        {wt.branch}
                                    </span>
                                    {wt.isMain && (
                                        <span
                                            data-slot="sidebar-project-tag"
                                            className="rounded-[3px] bg-muted px-1 font-mono text-2xs text-muted-foreground"
                                        >
                                            main
                                        </span>
                                    )}
                                    {wt.isCurrent && <Check />}
                                </button>
                            ))}
                        </div>
                    )}
                    {desktopWorkspaceState?.recentProjects && desktopWorkspaceState.recentProjects.length > 0 && (
                        <div data-slot="sidebar-project-section" className="flex flex-col gap-0.5">
                            <div
                                data-slot="sidebar-project-section-title"
                                className="px-1.5 py-0.5 text-2xs font-semibold tracking-wider text-muted-foreground uppercase"
                            >
                                {label('最近项目', 'Recent projects')}
                            </div>
                            {desktopWorkspaceState.recentProjects.map((proj) => {
                                const isCurrent = proj.path === desktopWorkspaceState.workspaceRoot;
                                return (
                                    <div
                                        key={proj.path}
                                        data-slot="sidebar-project-row"
                                        data-current={isCurrent ? 'true' : undefined}
                                        className="flex items-center gap-0.5"
                                    >
                                        <button
                                            type="button"
                                            data-slot="sidebar-project-item"
                                            data-current={isCurrent ? 'true' : undefined}
                                            className={projectItemCls(isCurrent)}
                                            onClick={() => {
                                                setProjectMenuOpen(false);
                                                if (!isCurrent) {
                                                    postMessage({ type: 'switchWorkspace', path: proj.path });
                                                }
                                            }}
                                            title={proj.path}
                                        >
                                            <Folder />
                                            <span data-slot="sidebar-project-item-name" className="min-w-0 flex-1 truncate">
                                                {proj.name}
                                            </span>
                                            {proj.gitBranch && (
                                                <span
                                                    data-slot="sidebar-project-tag"
                                                    className="rounded-[3px] bg-muted px-1 font-mono text-2xs text-muted-foreground"
                                                >
                                                    {proj.gitBranch}
                                                </span>
                                            )}
                                        </button>
                                        {!isCurrent && (
                                            <button
                                                type="button"
                                                data-slot="sidebar-project-remove"
                                                className="min-h-7 min-w-7 border-none bg-transparent px-1 text-base text-muted-foreground hover:text-destructive"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    postMessage({ type: 'removeRecentProject', path: proj.path });
                                                }}
                                                title={label('从最近项目中移除', 'Remove from recent projects')}
                                                aria-label={label('从最近项目中移除', 'Remove from recent projects')}
                                            >
                                                ×
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                    <button
                        type="button"
                        data-slot="sidebar-project-open-btn"
                        className="flex min-h-[30px] w-full items-center gap-1.5 rounded-sm border border-border bg-muted px-1.5 font-sans text-[11.5px] text-foreground hover:bg-accent [--ico-sz:12px] [&_svg]:size-3 [&_svg]:shrink-0"
                        onClick={() => {
                            setProjectMenuOpen(false);
                            postMessage({ type: 'executeCommand', command: 'desktop.selectWorkspace' });
                        }}
                    >
                        <Folder />
                        <span className="flex-1 text-left">{label('打开文件夹…', 'Open folder…')}</span>
                        <kbd className="font-mono text-2xs text-muted-foreground">⌘O</kbd>
                    </button>
                </PopoverContent>
            </Popover>

            {/* New Chat + Worktree Thread buttons */}
            {!collapsed && (
                <Collapsible
                    open={showWorktreeInput}
                    onOpenChange={setShowWorktreeInput}
                    data-slot="sidebar-new-chat-row"
                    className="flex shrink-0 flex-col gap-1.5 px-2.5 pt-1 pb-2"
                >
                    <div data-slot="sidebar-new-chat-split" className="flex items-center gap-1">
                        <button
                            type="button"
                            data-slot="sidebar-new-chat"
                            className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-muted px-3 font-sans text-[12.5px] font-medium text-secondary-foreground transition-colors duration-100 hover:border-primary hover:bg-accent hover:text-foreground active:opacity-80 [--ico-sz:14px] [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:opacity-70 hover:[&_svg]:opacity-100"
                            onClick={handleNewChat}
                            title={`${t('Common.NewChat')} (⌘N)`}
                        >
                            <Plus />
                            <span>{t('Common.NewChat')}</span>
                        </button>
                        <button
                            type="button"
                            data-slot="sidebar-worktree-btn"
                            data-active={showWorktreeInput ? 'true' : 'false'}
                            className={cn(
                                'flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-secondary-foreground hover:border-primary hover:bg-accent hover:text-foreground [--ico-sz:14px] [&_svg]:size-3.5',
                                showWorktreeInput && 'border-primary bg-accent text-foreground',
                            )}
                            onClick={() => {
                                setShowWorktreeInput((v) => {
                                    const next = !v;
                                    if (next) setTimeout(() => worktreeInputRef.current?.focus(), 20);
                                    return next;
                                });
                            }}
                            title={`${label('新建 worktree 对话', 'New worktree conversation')} (⌥⇧W)`}
                            aria-label={label('新建 worktree 对话', 'New worktree conversation')}
                        >
                            <GitBranch />
                        </button>
                    </div>
                    <CollapsibleContent>
                        <div data-slot="sidebar-worktree-creator" className="flex items-center gap-1">
                            <input
                                ref={worktreeInputRef}
                                type="text"
                                data-slot="sidebar-worktree-input"
                                className="min-h-[30px] min-w-0 flex-1 rounded-sm border border-border bg-background px-2 font-mono text-[11.5px] text-foreground outline-none focus:border-primary"
                                placeholder={label('Worktree 名称', 'Worktree name')}
                                value={worktreeName}
                                onChange={(e) => setWorktreeName(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        handleCreateWorktree();
                                    } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        setShowWorktreeInput(false);
                                    }
                                }}
                            />
                            <button
                                type="button"
                                data-slot="sidebar-worktree-submit"
                                className="min-h-[30px] rounded-sm border border-border bg-primary px-2 font-sans text-xs font-medium text-primary-foreground"
                                onClick={handleCreateWorktree}
                            >
                                {label('创建', 'Create')}
                            </button>
                        </div>
                    </CollapsibleContent>
                </Collapsible>
            )}

            {!collapsed && hasWorkbenchActivity && (
                <section
                    data-slot="sidebar-workbench"
                    className="mx-2.5 mb-2 flex shrink-0 flex-col gap-1.5 border-b border-border bg-transparent px-1 py-1.5"
                    aria-label={label('当前会话状态', 'Current conversation status')}
                >
                    <div
                        data-slot="sidebar-status"
                        data-tone={statusTone}
                        className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-semibold text-secondary-foreground"
                    >
                        <span
                            data-slot="sidebar-status-dot"
                            className={cn(
                                'size-[7px] shrink-0 rounded-full',
                                statusTone === 'running' || statusTone === 'queued'
                                    ? 'animate-pulse bg-primary shadow-[0_0_0_2px_var(--vc-primary)] motion-reduce:animate-none'
                                    : statusTone === 'stopping' || statusTone === 'review' || statusTone === 'approval'
                                        ? 'bg-warning shadow-[0_0_0_2px_var(--vc-warning-subtle)]'
                                        : 'bg-success shadow-[0_0_0_2px_var(--vc-success-subtle)]',
                            )}
                            aria-hidden="true"
                        />
                        <span data-slot="sidebar-status-label" className="truncate">
                            {label('当前会话', 'Current conversation')} · {t(statusKey)}
                        </span>
                    </div>
                    <div
                        data-slot="sidebar-workbench-actions"
                        className="grid grid-cols-[repeat(auto-fit,minmax(90px,1fr))] gap-[3px]"
                    >
                        {reviewBadgeCount > 0 && (
                            <button
                                type="button"
                                data-slot="sidebar-workbench-chip"
                                data-chip="review"
                                data-active={activeInspectorTab === 'changes' ? 'true' : 'false'}
                                className={workbenchChipCls(activeInspectorTab === 'changes', false)}
                                onClick={handleOpenReview}
                                title={t('Workbench.OpenReview')}
                            >
                                <Diff />
                                <span className="truncate">{t('Workbench.Review')}</span>
                                <strong className={workbenchChipBadgeCls(false)}>{reviewBadgeCount}</strong>
                            </button>
                        )}
                        {queuedMessagesCount > 0 && (
                            <button
                                type="button"
                                data-slot="sidebar-workbench-chip"
                                data-chip="queue"
                                className={workbenchChipCls(false, false)}
                                onClick={handleOpenQueue}
                                title={t('Workbench.OpenQueue')}
                            >
                                <ArrowUp />
                                <span className="truncate">{t('Workbench.Queue')}</span>
                                <strong className={workbenchChipBadgeCls(false)}>{queuedMessagesCount}</strong>
                            </button>
                        )}
                        {pendingApprovalsCount > 0 && (
                            <button
                                type="button"
                                data-slot="sidebar-workbench-chip"
                                data-chip="approval"
                                className={workbenchChipCls(false, true)}
                                onClick={handleFocusApproval}
                                title={t('Workbench.OpenApprovals')}
                            >
                                <TriangleAlert />
                                <span className="truncate">{t('Workbench.Approvals')}</span>
                                <strong className={workbenchChipBadgeCls(true)}>{pendingApprovalsCount}</strong>
                            </button>
                        )}
                    </div>
                </section>
            )}

            {/* Collapsed: show only icon buttons */}
            {collapsed && (
                <div
                    data-slot="sidebar-collapsed-actions"
                    className="flex flex-col items-center gap-0.5 py-1"
                >
                    <button
                        type="button"
                        data-slot="sidebar-icon-btn"
                        data-action="new-chat"
                        className="flex size-[34px] items-center justify-center rounded-md border-none bg-transparent text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground [--ico-sz:15px] [&_svg]:size-[15px]"
                        onClick={handleNewChat}
                        title={t('Common.NewChat')}
                        aria-label={t('Common.NewChat')}
                    >
                        <Plus />
                    </button>
                    {onShowEcosystem && (
                        <button
                            type="button"
                            data-slot="sidebar-icon-btn"
                            data-action="settings"
                            className="flex size-[34px] items-center justify-center rounded-md border-none bg-transparent text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground [--ico-sz:15px] [&_svg]:size-[15px]"
                            onClick={onShowEcosystem}
                            title={label('能力与设置', 'Capabilities & settings')}
                            aria-label={label('能力与设置', 'Capabilities & settings')}
                        >
                            <Settings />
                        </button>
                    )}
                </div>
            )}

            {/* Search */}
            {!collapsed && (
                <div
                    data-slot="sidebar-search"
                    className="mx-2.5 mb-2 flex h-[30px] shrink-0 items-center gap-1.5 rounded-md border border-border bg-muted px-2.5 transition-colors duration-100 focus-within:border-primary focus-within:bg-accent [--ico-sz:13px] [&>svg]:size-[13px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground [&>svg]:opacity-50"
                >
                    <Search />
                    <input
                        type="text"
                        data-slot="sidebar-search-input"
                        className="h-full min-w-0 flex-1 border-none bg-transparent font-sans text-sm text-foreground outline-none placeholder:text-muted-foreground/60"
                        placeholder={t('Common.SearchHistoryPlaceholder')}
                        aria-label={t('Common.SearchHistoryPlaceholder')}
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                    {onOpenCommandPalette && (
                        <button
                            type="button"
                            data-slot="sidebar-search-command"
                            data-testid="sidebar-command-palette-btn"
                            className="min-h-7 shrink-0 border-none bg-transparent py-[3px] pr-0 pl-1 text-muted-foreground [&_kbd]:font-mono [&_kbd]:text-2xs"
                            onClick={onOpenCommandPalette}
                            title={label('命令面板', 'Command palette')}
                            aria-label={label('命令面板', 'Command palette')}
                        >
                            <kbd>⌘K</kbd>
                        </button>
                    )}
                </div>
            )}

            {/* Sessions list */}
            {!collapsed && (
                <nav
                    ref={sessionsRef}
                    data-slot="sidebar-sessions"
                    className="min-h-20 flex-1 overflow-y-auto px-1.5 pb-3 [@media(max-height:600px)]:shrink-0"
                    aria-label={label('当前项目会话', 'Conversations in this project')}
                >
                    {taskRows.length > 0 && (
                        <section
                            data-slot="sidebar-task-section"
                            className="mb-2 border-b border-border px-1 pt-1 pb-2.5"
                            aria-label={label('当前项目任务', 'Current project tasks')}
                        >
                            <div
                                data-slot="sidebar-task-heading"
                                className="flex items-center gap-1.5 p-1 text-xs text-muted-foreground"
                            >
                                <span>{label('当前项目任务', 'Current project tasks')}</span>
                                <select
                                    data-slot="sidebar-task-filter"
                                    className="max-w-28 min-w-0 flex-1 rounded-sm border border-border bg-background p-1 text-xs text-foreground"
                                    aria-label={label('筛选任务状态', 'Filter task status')}
                                    value={taskFilter}
                                    onChange={e => setTaskFilter(e.target.value as DesktopTaskStatus | 'all')}
                                >
                                    <option value="all">{label('全部状态', 'All states')}</option>
                                    {Object.entries(taskLabels).map(([value, text]) => (
                                        <option key={value} value={value}>{text}</option>
                                    ))}
                                </select>
                            </div>
                            {visibleTasks.map(row => (
                                <button
                                    type="button"
                                    key={row.id}
                                    data-slot="sidebar-task-row"
                                    data-task-id={row.id}
                                    data-status={row.status}
                                    data-current={currentSessionId === row.id ? 'true' : undefined}
                                    className={cn(
                                        'flex min-h-[34px] w-full items-center gap-1.5 rounded-md border-none bg-transparent p-1.5 text-left hover:bg-muted',
                                        currentSessionId === row.id && 'bg-muted shadow-[inset_2px_0_var(--vc-primary)]',
                                    )}
                                    aria-current={currentSessionId === row.id ? 'page' : undefined}
                                    title={row.title}
                                    onClick={() => postMessage(row.live ? { type: 'switchSession', sessionId: row.id } : { type: 'loadHistory', sessionId: row.id })}
                                >
                                    <span data-slot="sidebar-task-title" className="min-w-0 flex-1 truncate text-sm">
                                        {row.title}
                                    </span>
                                    <span
                                        data-slot="sidebar-task-status"
                                        data-status={row.status}
                                        className={cn(
                                            'shrink-0 text-2xs text-secondary-foreground',
                                            (row.status === 'attention' || row.status === 'failed') &&
                                                'font-semibold text-foreground underline underline-offset-[3px]',
                                        )}
                                    >
                                        {taskLabels[row.status]}
                                    </span>
                                </button>
                            ))}
                            {!visibleTasks.length && (
                                <div data-slot="sidebar-task-empty" className="flex flex-col items-start gap-1 p-1.5">
                                    <p className="m-0 text-xs text-muted-foreground">
                                        {label('没有匹配的任务', 'No matching tasks')}
                                    </p>
                                    <Button
                                        variant="ghost"
                                        size="xs"
                                        data-testid="sidebar-reset-task-filters"
                                        onClick={() => {
                                            setTaskFilter('all');
                                            setSearchQuery('');
                                        }}
                                    >
                                        {label('清除筛选', 'Clear filters')}
                                    </Button>
                                </div>
                            )}
                        </section>
                    )}
                    <div data-slot="sidebar-history-scope" className="m-0 flex flex-wrap items-center justify-between gap-1.5 p-1.5 text-xs text-muted-foreground">
                        <span>{showArchived ? label('已归档', 'Archived') : label('项目', 'Projects')}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                            {(archivedCount > 0 || showArchived) && (
                                <button
                                    type="button"
                                    data-testid="sidebar-toggle-archived"
                                    aria-pressed={showArchived}
                                    className={cn(
                                        'cursor-pointer rounded-sm border border-border bg-transparent px-1.5 py-0.5 text-2xs text-secondary-foreground hover:bg-muted hover:text-foreground',
                                        showArchived && 'border-primary bg-accent text-foreground',
                                    )}
                                    onClick={() => setShowArchived((v) => !v)}
                                >
                                    {showArchived
                                        ? label('返回活跃', 'Back to active')
                                        : label(`归档 (${archivedCount})`, `Archived (${archivedCount})`)}
                                </button>
                            )}
                            <button
                                type="button"
                                data-testid="sidebar-add-project-btn"
                                className="cursor-pointer rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-2xs text-muted-foreground hover:bg-muted hover:text-foreground"
                                onClick={() => postMessage({ type: 'executeCommand', command: 'desktop.selectWorkspace' })}
                                title={label('添加项目文件夹 (⌘O)', 'Add project folder (⌘O)')}
                            >
                                + {label('项目', 'Project')}
                            </button>
                        </div>
                        {historyHasMore && (
                            <button
                                type="button"
                                data-slot="sidebar-history-load-all"
                                className="block min-h-7 basis-full border-none bg-transparent p-0 text-left text-foreground underline"
                                title={label(`已加载 ${historySessions.length} 条标题`, `${historySessions.length} titles loaded`)}
                                onClick={() => postMessage({ type: 'listHistory' })}
                            >
                                {label('加载全部标题', 'Load all titles')}
                            </button>
                        )}
                    </div>

                    {/* Delta-style Multi-Project Embedded Threads Tree */}
                    <div data-slot="sidebar-project-tree" className="flex flex-col gap-2">
                        {projectTreeNodes.map((projNode) => {
                            const isProjCollapsed = collapsedProjects.has(projNode.path) && !searchQuery.trim();
                            const paginationKey = JSON.stringify([projNode.path, searchQuery.trim().toLowerCase(), showArchived]);
                            const visibleThreadCount = visibleThreadCounts[paginationKey] ?? PROJECT_THREAD_PAGE_SIZE;
                            const remainingThreadCount = Math.max(0, projNode.threads.length - visibleThreadCount);
                            return (
                                <div
                                    key={projNode.path}
                                    data-slot="sidebar-project-tree-node"
                                    data-testid="sidebar-project-tree-node"
                                    data-project-path={projNode.path}
                                    data-current={projNode.isCurrent ? 'true' : undefined}
                                    className="flex flex-col"
                                >
                                    <div className="group/proj rounded-md px-1.5 py-1 hover:bg-muted/70">
                                        <div className="flex min-h-6 items-center gap-1">
                                            <button
                                                type="button"
                                                data-testid="project-tree-toggle"
                                                aria-expanded={!isProjCollapsed}
                                                className="flex min-w-0 flex-1 items-center gap-1.5 border-none bg-transparent p-0 text-left font-sans text-xs font-semibold text-foreground [--ico-sz:11px] [&_svg]:size-[11px] [&_svg]:shrink-0"
                                                onClick={() => toggleProjectCollapsed(projNode.path)}
                                                title={projNode.path}
                                            >
                                                {isProjCollapsed ? <ChevronRight /> : <ChevronDown />}
                                                <Folder className={projNode.isCurrent ? 'text-primary' : 'text-muted-foreground'} />
                                                <span className="min-w-0 flex-1 truncate">{projNode.name}</span>
                                            </button>
                                            <button
                                                type="button"
                                                data-testid="project-new-thread-btn"
                                                className="flex size-6 shrink-0 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground [--ico-sz:12px] [&_svg]:size-3"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    if (projNode.isCurrent) {
                                                        handleNewChat();
                                                    } else {
                                                        postMessage({
                                                            type: 'openProjectThread',
                                                            projectPath: projNode.path,
                                                            createNew: true,
                                                        });
                                                    }
                                                }}
                                                title={label(`在 ${projNode.name} 新建线程`, `New thread in ${projNode.name}`)}
                                                aria-label={label(`在 ${projNode.name} 新建线程`, `New thread in ${projNode.name}`)}
                                            >
                                                <Plus />
                                            </button>
                                        </div>
                                        <div data-slot="sidebar-project-context" className="flex min-h-6 items-center gap-1 pl-8">
                                            <span
                                                className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground"
                                                title={projNode.gitBranch || projNode.path}
                                            >
                                                {projNode.gitBranch || projNode.path}
                                            </span>
                                            <button
                                                type="button"
                                                data-testid="project-worktree-btn"
                                                className="flex size-6 shrink-0 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground opacity-0 transition-opacity group-focus-within/proj:opacity-100 group-hover/proj:opacity-100 hover:bg-muted hover:text-foreground [--ico-sz:11px] [&_svg]:size-[11px]"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setWorktreeTargetProject(projNode.path);
                                                    setShowWorktreeInput(true);
                                                    setTimeout(() => worktreeInputRef.current?.focus(), 20);
                                                }}
                                                title={label(`在 ${projNode.name} 新建 Worktree 线程`, `New worktree thread in ${projNode.name}`)}
                                                aria-label={label(`在 ${projNode.name} 新建 Worktree 线程`, `New worktree thread in ${projNode.name}`)}
                                            >
                                                <GitBranch />
                                            </button>
                                        </div>
                                    </div>

                                    {!isProjCollapsed && (
                                        projNode.isCurrent ? (
                                            filteredSessions.length === 0 ? (
                                                <div
                                                    data-slot="sidebar-empty"
                                                    className="px-2.5 py-2.5 text-center text-xs leading-normal text-muted-foreground"
                                                >
                                                    {searchQuery.trim() ? t('Common.NoSearchResults') : showArchived ? label('暂无归档会话', 'No archived conversations') : t('Common.NoHistory')}
                                                </div>
                                            ) : (
                                                groupedSessions.map((group) => (
                                                    <div key={group.label} data-slot="sidebar-group" className="not-first:mt-1.5">
                                                        <div
                                                            data-slot="sidebar-group-label"
                                                            className="px-3 pt-1.5 pb-0.5 text-2xs font-bold tracking-[0.07em] text-muted-foreground uppercase select-none"
                                                        >
                                                            {group.label}
                                                        </div>
                                                        {group.items.map((session) => {
                                                            const active = isActive(session.id);
                                                            const deleting = deletingId === session.id;
                                                            const boundWt = sessionWorktreesMap[session.id];
                                                            const isArchived = archivedSet.has(session.id);
                                                            return (
                                                                <div
                                                                    key={session.id}
                                                                    data-slot="sidebar-session-item"
                                                                    data-session-id={session.id}
                                                                    data-active={active ? 'true' : 'false'}
                                                                    data-deleting={deleting ? 'true' : undefined}
                                                                    className={cn(
                                                                        'group/session relative my-px flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-md py-[3px] pr-1 pl-3.5 transition-[background,opacity,color] duration-100 hover:bg-muted motion-reduce:transition-none [--ico-sz:13px] [&>svg:first-child]:size-[13px] [&>svg:first-child]:shrink-0 [&>svg:first-child]:text-muted-foreground [&>svg:first-child]:opacity-45 hover:[&>svg:first-child]:opacity-75',
                                                                        active &&
                                                                            'bg-muted shadow-[inset_2px_0_var(--vc-primary)] [&>svg:first-child]:text-primary [&>svg:first-child]:opacity-100 hover:[&>svg:first-child]:opacity-100',
                                                                        deleting && 'pointer-events-none opacity-0 motion-reduce:hidden',
                                                                    )}
                                                                    role="button"
                                                                    tabIndex={0}
                                                                    aria-current={active ? 'page' : undefined}
                                                                    title={sanitizeSessionTitle(session.title, session.id)}
                                                                    onClick={() => handleLoadSession(session.id)}
                                                                    onKeyDown={(event) => {
                                                                        if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                                                                        if (event.key === 'Enter' || event.key === ' ') {
                                                                            event.preventDefault();
                                                                            handleLoadSession(session.id);
                                                                        }
                                                                    }}
                                                                >
                                                                    {boundWt ? <GitBranch /> : <MessageSquare />}
                                                                    <span
                                                                        data-slot="sidebar-session-title"
                                                                        className={cn(
                                                                            'min-w-0 flex-1 truncate text-[12.5px] leading-[1.3] text-secondary-foreground',
                                                                            active && 'font-medium text-foreground',
                                                                        )}
                                                                    >
                                                                        {sanitizeSessionTitle(session.title, session.id)}
                                                                    </span>
                                                                    {boundWt && (
                                                                        <span
                                                                            data-slot="sidebar-session-worktree"
                                                                            data-testid="sidebar-session-worktree"
                                                                            className="max-w-14 shrink-0 truncate rounded-sm bg-accent px-1 font-mono text-2xs text-secondary-foreground"
                                                                            title={boundWt.path}
                                                                        >
                                                                            {boundWt.branch}
                                                                        </span>
                                                                    )}
                                                                    <div className="pointer-events-none flex shrink-0 items-center opacity-0 transition-opacity duration-100 group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 group-hover/session:pointer-events-auto group-hover/session:opacity-100">
                                                                        <button
                                                                            type="button"
                                                                            data-testid="sidebar-session-fork"
                                                                            className="flex size-6 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground [--ico-sz:11px] [&_svg]:size-[11px]"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                postMessage({
                                                                                    type: 'forkThread',
                                                                                    sourceSessionId: session.id,
                                                                                    createWorktree: Boolean(boundWt) || e.shiftKey,
                                                                                });
                                                                            }}
                                                                            title={label('分叉线程（Shift 新建 Worktree）', 'Fork thread (Shift+Click for worktree)')}
                                                                            aria-label={label('分叉线程', 'Fork thread')}
                                                                        >
                                                                            <GitFork />
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            data-testid="sidebar-session-archive"
                                                                            className="flex size-6 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground [--ico-sz:11px] [&_svg]:size-[11px]"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                postMessage({
                                                                                    type: 'setThreadArchived',
                                                                                    sessionId: session.id,
                                                                                    archived: !isArchived,
                                                                                });
                                                                            }}
                                                                            title={isArchived ? label('取消归档', 'Unarchive') : label('归档线程', 'Archive thread')}
                                                                            aria-label={isArchived ? label('取消归档', 'Unarchive') : label('归档线程', 'Archive thread')}
                                                                        >
                                                                            <Archive />
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            data-slot="sidebar-session-delete"
                                                                            className="flex size-6 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-destructive-subtle hover:text-destructive [--ico-sz:11px] [&_svg]:size-[11px]"
                                                                            onClick={(e) => handleDeleteSession(e, session.id)}
                                                                            title={t('Common.DeleteHistory')}
                                                                            aria-label={`${t('Common.DeleteHistory')}: ${sanitizeSessionTitle(session.title, session.id)}`}
                                                                        >
                                                                            <Trash2 />
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                ))
                                            )
                                        ) : projNode.threads.length === 0 ? (
                                            <div data-slot="sidebar-project-empty" className="px-4 py-1 text-2xs text-muted-foreground">
                                                {searchQuery.trim()
                                                    ? t('Common.NoSearchResults')
                                                    : showArchived
                                                        ? label('暂无归档会话', 'No archived conversations')
                                                        : label('暂无会话 · 点击 + 新建', 'No conversations · click + to start')}
                                            </div>
                                        ) : (
                                            <div className="flex flex-col">
                                                {projNode.threads.slice(0, visibleThreadCount).map((session) => {
                                                    const boundWt = sessionWorktreesMap[session.id];
                                                    const isArchived = archivedSet.has(session.id);
                                                    return (
                                                        <div
                                                            key={session.id}
                                                            data-testid="project-embedded-thread"
                                                            data-session-id={session.id}
                                                            role="button"
                                                            tabIndex={0}
                                                            className="group/session my-px flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-md py-0.5 pr-1 pl-5 text-secondary-foreground hover:bg-muted hover:text-foreground [--ico-sz:12px] [&>svg:first-child]:size-3 [&>svg:first-child]:shrink-0 [&>svg:first-child]:opacity-50"
                                                            title={sanitizeSessionTitle(session.title, session.id)}
                                                            onClick={() =>
                                                                postMessage({
                                                                    type: 'openProjectThread',
                                                                    projectPath: projNode.path,
                                                                    sessionId: session.id,
                                                                })
                                                            }
                                                            onKeyDown={(event) => {
                                                                if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                                                                if (event.key === 'Enter' || event.key === ' ') {
                                                                    event.preventDefault();
                                                                    postMessage({
                                                                        type: 'openProjectThread',
                                                                        projectPath: projNode.path,
                                                                        sessionId: session.id,
                                                                    });
                                                                }
                                                            }}
                                                        >
                                                            {boundWt ? <GitBranch /> : <MessageSquare />}
                                                            <span className="min-w-0 flex-1 truncate text-xs">
                                                                {sanitizeSessionTitle(session.title, session.id)}
                                                            </span>
                                                            <div className="pointer-events-none flex shrink-0 items-center opacity-0 transition-opacity group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 group-hover/session:pointer-events-auto group-hover/session:opacity-100">
                                                                <button
                                                                    type="button"
                                                                    data-testid="sidebar-session-archive"
                                                                    className="flex size-5 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground [--ico-sz:11px] [&_svg]:size-[11px]"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        postMessage({
                                                                            type: 'setThreadArchived',
                                                                            sessionId: session.id,
                                                                            archived: !isArchived,
                                                                        });
                                                                    }}
                                                                    title={isArchived ? label('取消归档', 'Unarchive') : label('归档线程', 'Archive thread')}
                                                                    aria-label={isArchived ? label('取消归档', 'Unarchive') : label('归档线程', 'Archive thread')}
                                                                >
                                                                    <Archive />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                                {remainingThreadCount > 0 && (
                                                    <Button
                                                        variant="ghost"
                                                        size="xs"
                                                        className="ml-5 self-start"
                                                        data-testid="project-show-more-threads"
                                                        aria-label={label(`显示 ${projNode.name} 的更多会话`, `Show more conversations in ${projNode.name}`)}
                                                        onClick={() => setVisibleThreadCounts((counts) => ({
                                                            ...counts,
                                                            [paginationKey]: visibleThreadCount + PROJECT_THREAD_PAGE_SIZE,
                                                        }))}
                                                    >
                                                        {label(`显示更多（${remainingThreadCount}）`, `Show more (${remainingThreadCount})`)}
                                                    </Button>
                                                )}
                                            </div>
                                        )
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </nav>
            )}

            {/* Footer: Ecosystem / Settings button (user menu area, like Claude.ai) */}
            {!collapsed && onShowEcosystem && (
                <div
                    data-slot="sidebar-footer"
                    className="shrink-0 border-t border-border px-2.5 pt-2 pb-3 [@media(max-height:600px)]:py-1"
                >
                    <button
                        type="button"
                        data-slot="sidebar-footer-btn"
                        className="flex h-8 w-full items-center gap-2 rounded-md border-none bg-transparent px-2.5 font-sans text-[12.5px] font-medium text-secondary-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground [--ico-sz:14px] [&_svg]:size-3.5 [&_svg]:opacity-70 hover:[&_svg]:opacity-100"
                        onClick={onShowEcosystem}
                        title={label('能力与设置', 'Capabilities & settings')}
                    >
                        <Settings />
                        <span>{label('能力与设置', 'Capabilities & settings')}</span>
                    </button>
                </div>
            )}
            {pendingDeleteId && (
                <AlertDialog open onOpenChange={(open) => { if (!open) setPendingDeleteId(null); }}>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('V2.Confirm.DeleteSessionTitle')}</AlertDialogTitle>
                      <AlertDialogDescription render={<div />}>{t('V2.Confirm.DeleteSessionBody')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
                      <AlertDialogAction
                        data-slot="confirm-primary"
                        variant="destructive"
                        onClick={confirmDeleteSession}
                      >
                        {t('V2.Confirm.Delete')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
            )}
        </aside>
    );
}
