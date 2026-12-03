import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import type { AppStore } from '../store/slices';
import { postMessage } from '../bridge';
import { useUIHost } from '../context/UIHostContext';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import {
  groupSessionHistory,
  HISTORY_PAGE_SIZE,
  type SessionActivity,
  type SessionHistoryGroup,
  type SessionHistoryGroupKey,
  type SessionHistoryItem,
} from '../utils/groupSessionHistory';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './alert-dialog';
import { ChevronLeft, Ellipsis, GitBranch, Search, X } from 'lucide-react';

interface SessionHistoryProps {
  visible: boolean;
  onClose: () => void;
}

type HistorySubView =
  | null
  | { kind: 'worktree' }
  | { kind: 'rename'; sessionId: string; title: string };

const GROUP_LABEL_KEYS: Record<SessionHistoryGroupKey, string> = {
  RUNNING: 'V2.SessionHistory.GroupRunning',
  TODAY: 'V2.SessionHistory.GroupToday',
  YESTERDAY: 'V2.SessionHistory.GroupYesterday',
  OLDER: 'V2.SessionHistory.GroupOlder',
};

function relativeTime(iso: string, t: (key: string, ...args: unknown[]) => string): string {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return t('V2.SessionHistory.MinutesAgo', Math.max(mins, 1));
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('V2.SessionHistory.HoursAgo', hours);
  return t('V2.SessionHistory.DaysAgo', Math.floor(hours / 24));
}

const EMPTY_ACTIVITY = new Map<string, SessionActivity>();

function selectSessionActivity(s: AppStore): Map<string, SessionActivity> {
  const map = new Map<string, SessionActivity>();
  for (const [id, state] of s.sessionStates) {
    const active = state.sessionStatus === 'active';
    map.set(id, {
      sessionStatus: state.sessionStatus,
      lastActivityTime: active ? state.lastActivityTime : 0,
      pendingFileChanges: state.pendingFileChanges,
    });
  }
  return map;
}

function activityEqual(a: Map<string, SessionActivity>, b: Map<string, SessionActivity>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, prev] of a) {
    const next = b.get(id);
    if (!next || !shallow(prev, next)) return false;
  }
  return true;
}

function toProjectKey(fsPath: string): string {
  return fsPath.replace(/[/\\]+$/, '').replace(/[/\\]/g, '-');
}

function pathBasename(fsPath: string): string {
  const trimmed = fsPath.replace(/[/\\]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function pathDirname(fsPath: string): string {
  const trimmed = fsPath.replace(/[/\\]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx > 0 ? trimmed.slice(0, idx) : '';
}

const COMMON_DEV_PARENTS = ['workspace-', 'workspaces-', 'projects-', 'repos-', 'code-', 'dev-', 'src-', 'github-'];

export function projectDisplayName(
  projectKey: string | undefined,
  workspaceRoot = '',
  homeDir = '',
): string {
  if (!projectKey) return '';
  const normalizedKey = projectKey.replace(/^-+/, '');

  if (workspaceRoot) {
    const wsKey = toProjectKey(workspaceRoot).replace(/^-+/, '');
    if (normalizedKey === wsKey) {
      return pathBasename(workspaceRoot);
    }
    const parentDir = pathDirname(workspaceRoot);
    if (parentDir) {
      const parentPrefix = `${toProjectKey(parentDir).replace(/^-+/, '')}-`;
      if (normalizedKey.startsWith(parentPrefix) && normalizedKey.length > parentPrefix.length) {
        return normalizedKey.slice(parentPrefix.length);
      }
    }
  }

  if (homeDir) {
    const homePrefix = `${toProjectKey(homeDir).replace(/^-+/, '')}-`;
    if (normalizedKey.startsWith(homePrefix) && normalizedKey.length > homePrefix.length) {
      let rest = normalizedKey.slice(homePrefix.length);
      for (const devPrefix of COMMON_DEV_PARENTS) {
        if (rest.toLowerCase().startsWith(devPrefix) && rest.length > devPrefix.length) {
          rest = rest.slice(devPrefix.length);
          break;
        }
      }
      return rest;
    }
  }

  const segments = projectKey.split('-').filter(Boolean);
  return segments[segments.length - 1] ?? projectKey;
}

export function SessionHistory({ visible, onClose }: SessionHistoryProps) {
  const {
    historySessions,
    historyRequestId,
    beginHistoryRefresh,
    historyHasMore,
    historyNextOffset,
    historyLoadingMore,
    setHistoryLoadingMore,
    pinnedSessionIds,
    sessions,
    pendingApprovals,
    currentSessionId,
    viewMode,
    exitHistoryMode,
    removeSessionState,
    renameHistorySession,
    togglePinSession,
  } = useStore((s) => ({
    historySessions: s.historySessions,
    historyRequestId: s.historyRequestId,
    beginHistoryRefresh: s.beginHistoryRefresh,
    historyHasMore: s.historyHasMore,
    historyNextOffset: s.historyNextOffset,
    historyLoadingMore: s.historyLoadingMore,
    setHistoryLoadingMore: s.setHistoryLoadingMore,
    pinnedSessionIds: s.pinnedSessionIds,
    sessions: s.sessions,
    pendingApprovals: s.pendingApprovals,
    currentSessionId: s.currentSessionId,
    viewMode: s.viewMode,
    exitHistoryMode: s.exitHistoryMode,
    removeSessionState: s.removeSessionState,
    renameHistorySession: s.renameHistorySession,
    togglePinSession: s.togglePinSession,
  }), shallow);

  const sessionActivity = useStore(
    (s) => (visible ? selectSessionActivity(s) : EMPTY_ACTIVITY),
    activityEqual,
  );
  const { workspaceRoot, homeDir } = useUIHost();
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const [subView, setSubView] = useState<HistorySubView>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [wtName, setWtName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);

  const hasWorkspace = Boolean(workspaceRoot);
  const workspaceLabel = hasWorkspace ? pathBasename(workspaceRoot) : '';
  const pinnedSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds]);

  const lastGroupsRef = useRef<SessionHistoryGroup[]>([]);
  const allGroups = useMemo(() => {
    if (!visible) return lastGroupsRef.current;
    return groupSessionHistory({
      historySessions,
      sessions,
      sessionStates: sessionActivity,
      pendingApprovals,
      currentSessionId,
    });
  }, [historySessions, sessions, sessionActivity, pendingApprovals, currentSessionId, visible]);
  lastGroupsRef.current = allGroups;

  const { pinnedItems, groups } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (session: SessionHistoryItem) => {
      if (!q) return true;
      return (
        session.title.toLowerCase().includes(q) ||
        projectDisplayName(session.projectKey, workspaceRoot, homeDir).toLowerCase().includes(q)
      );
    };

    const pinned: SessionHistoryItem[] = [];
    const regularGroups = allGroups
      .map((group) => {
        const groupSessions: SessionHistoryItem[] = [];
        for (const session of group.sessions) {
          if (!matches(session)) continue;
          if (pinnedSet.size > 0 && pinnedSet.has(session.id)) {
            pinned.push(session);
          } else {
            groupSessions.push(session);
          }
        }
        return { ...group, sessions: groupSessions };
      })
      .filter((group) => group.sessions.length > 0);

    return { pinnedItems: pinned, groups: regularGroups };
  }, [allGroups, query, workspaceRoot, homeDir, pinnedSet]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const setListNode = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    setListEl(node);
  }, []);

  const loadMore = useCallback(() => {
    if (!historyHasMore || historyLoadingMore) return;
    setHistoryLoadingMore(true);
    postMessage({
      type: 'listHistory',
      offset: historyNextOffset,
      limit: HISTORY_PAGE_SIZE,
      requestId: historyRequestId ?? undefined,
      ...(scope === 'all' && hasWorkspace ? { allProjects: true } : {}),
    });
  }, [historyHasMore, historyLoadingMore, historyNextOffset, historyRequestId, scope, hasWorkspace, setHistoryLoadingMore]);

  const maybeLoadMore = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) loadMore();
  }, [loadMore]);

  useEffect(() => {
    if (!visible || !historyHasMore || historyLoadingMore) return;
    if (query.trim()) {
      loadMore();
      return;
    }
    maybeLoadMore();
  }, [visible, listEl, historyHasMore, historyLoadingMore, historyNextOffset, query, loadMore, maybeLoadMore]);

  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!visible) {
      setSubView(null);
      setDeleteTarget(null);
      if (scope !== 'current') setScope('current');
      return;
    }
    if (!subView) {
      const id = setTimeout(() => searchRef.current?.focus(), 0);
      return () => clearTimeout(id);
    }
  }, [visible, subView, scope]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || deleteTarget) return;
      // 若 DropdownMenu 正在打开，交由菜单自身处理 Escape
      if (document.querySelector('[data-slot="dropdown-menu-content"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (subView) {
        setSubView(null);
        return;
      }
      if (query) {
        setQuery('');
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [visible, subView, query, deleteTarget, onClose]);

  if (!visible) return null;

  const handleScopeChange = (nextScope: 'current' | 'all') => {
    if (nextScope === scope) return;
    setScope(nextScope);
    const requestId = beginHistoryRefresh(nextScope);
    postMessage({
      type: 'listHistory',
      offset: 0,
      limit: HISTORY_PAGE_SIZE,
      requestId,
      ...(nextScope === 'all' ? { allProjects: true } : {}),
    });
  };

  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-slot="session-item"]') ?? []);
  const moveFocus = (from: HTMLElement | null, delta: 1 | -1) => {
    const items = rows();
    if (items.length === 0) return;
    const index = from ? items.indexOf(from) : -1;
    const next = index + delta;
    if (next < 0) searchRef.current?.focus();
    else items[Math.min(next, items.length - 1)].focus();
  };

  const handleCreateWorktree = () => {
    postMessage({ type: 'createWorktreeSession', name: wtName.trim() || 'vcoder-worktree' });
    setWtName('');
    setSubView(null);
    onClose();
  };

  const handleLoad = (sessionId: string) => {
    postMessage({ type: 'loadHistory', sessionId });
    setQuery('');
    onClose();
  };

  const saveRename = () => {
    if (subView?.kind !== 'rename') return;
    const trimmed = renameDraft.trim();
    if (trimmed) {
      renameHistorySession(subView.sessionId, trimmed);
    }
    setSubView(null);
    setRenameDraft('');
  };

  const renderSessionRow = (session: SessionHistoryItem, isPinned: boolean) => {
    const isRunning = session.group === 'RUNNING';
    const isCurrent = session.id === currentSessionId;
    const hasApproval = session.approvalCount > 0;
    const repoLabel = projectDisplayName(session.projectKey, workspaceRoot, homeDir);
    const showRepo = (!hasWorkspace || scope === 'all') && Boolean(repoLabel);
    const metaParts: string[] = [];
    if (showRepo) metaParts.push(repoLabel);
    if (isCurrent) metaParts.push(t('V2.SessionHistory.CurrentBadge'));
    metaParts.push(relativeTime(session.updatedAt, t));
    if (session.pendingChangeCount > 0) {
      metaParts.push(`${session.pendingChangeCount} ${t('V2.SessionHistory.PendingChanges')}`);
    }
    if (session.approvalCount > 0) {
      metaParts.push(`${session.approvalCount} ${t('V2.SessionHistory.PendingApprovals')}`);
    }

    return (
      <div
        key={session.id}
        data-slot="session-item"
        data-status={isRunning ? 'running' : 'done'}
        data-current={isCurrent ? 'true' : undefined}
        aria-current={isCurrent ? 'true' : undefined}
        className={cn(
          'group/session relative flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors duration-100 focus-visible:bg-muted focus-visible:outline-none',
          isCurrent ? 'bg-primary/11' : 'hover:bg-muted/65',
        )}
        onClick={() => handleLoad(session.id)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            moveFocus(event.currentTarget, event.key === 'ArrowDown' ? 1 : -1);
          } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleLoad(session.id);
          }
        }}
        role="button"
        tabIndex={0}
      >
        {(isRunning || hasApproval) && (
          <span
            data-slot="session-dot"
            data-status={isRunning ? 'running' : 'approval'}
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              isRunning ? 'animate-pulse bg-primary' : 'bg-warning',
            )}
          />
        )}
        <div data-slot="session-body" className="min-w-0 flex-1">
          <div data-slot="session-name" className="truncate text-sm font-medium leading-[18px] text-foreground">
            {isPinned ? '📌 ' : ''}
            {session.title}
          </div>
          <div data-slot="session-meta" className="mt-0.5 truncate font-sans text-xs text-muted-foreground">
            {metaParts.join(' · ')}
          </div>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger
            data-slot="session-more-btn"
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground opacity-0 transition-opacity duration-100 outline-none group-hover/session:opacity-100 group-focus-within/session:opacity-100 data-[popup-open]:bg-muted data-[popup-open]:text-foreground data-[popup-open]:opacity-100 hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
            aria-label={t('V2.SessionHistory.MoreActions')}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Ellipsis size={14} />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={4}
            className="w-40 rounded-xl p-1"
            onClick={(event) => event.stopPropagation()}
          >
            <DropdownMenuItem
              data-slot="session-pin-btn"
              className="rounded-lg px-2.5 py-1.5 text-xs"
              onClick={() => togglePinSession(session.id)}
            >
              <span>{t(isPinned ? 'V2.SessionHistory.UnpinSession' : 'V2.SessionHistory.PinSession')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              data-slot="session-rename-btn"
              className="rounded-lg px-2.5 py-1.5 text-xs"
              onClick={() => {
                setRenameDraft(session.title);
                setSubView({ kind: 'rename', sessionId: session.id, title: session.title });
              }}
            >
              <span>{t('V2.SessionHistory.RenameAction')}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-slot="session-delete-btn"
              variant="destructive"
              className="rounded-lg px-2.5 py-1.5 text-xs"
              onClick={() => setDeleteTarget({ id: session.id, title: session.title })}
            >
              <span>{t('V2.SessionHistory.DeleteAction')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };

  const isEmpty = pinnedItems.length === 0 && groups.length === 0;

  return (
    <>
      <div
        data-panel="session-history"
        role="region"
        aria-label={t('V2.SessionHistory.Title')}
        className="absolute inset-0 z-35 flex flex-col overflow-hidden bg-background text-foreground animate-slide-in-right"
      >
        {!subView ? (
          <>
            {/* 单层 40px 极简顶栏：返回 + 无框搜索条 + Worktree 推入入口 */}
            <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/70 px-2.5">
              <button
                type="button"
                data-slot="session-back-btn"
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-0.5 rounded-md border-0 bg-transparent px-1.5 font-sans text-xs font-medium text-secondary-foreground transition-colors duration-100 hover:bg-muted/70 hover:text-foreground"
                onClick={onClose}
              >
                <ChevronLeft size={12} />
                <span>{t('V2.SessionHistory.BackToChat')}</span>
              </button>
              <div
                data-slot="session-search"
                className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/65 px-2 text-muted-foreground focus-within:text-foreground [&_svg]:size-3"
              >
                <Search size={12} />
                <input
                  ref={searchRef}
                  data-slot="session-search-input"
                  type="search"
                  className="min-w-0 flex-1 border-0 bg-transparent py-0.5 font-sans text-xs text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
                  placeholder={t('V2.SessionHistory.SearchPlaceholder')}
                  aria-label={t('V2.SessionHistory.SearchPlaceholder')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      moveFocus(null, 1);
                    } else if (event.key === 'Enter') {
                      const first = rows()[0];
                      if (first) {
                        event.preventDefault();
                        first.click();
                      }
                    } else if (event.key === 'Escape' && query) {
                      event.stopPropagation();
                      setQuery('');
                    }
                  }}
                />
                {query && (
                  <button
                    type="button"
                    data-slot="session-search-clear"
                    className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-xs text-muted-foreground hover:text-foreground"
                    aria-label={t('V2.SessionHistory.ClearSearch')}
                    onClick={() => {
                      setQuery('');
                      searchRef.current?.focus();
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              <button
                type="button"
                data-slot="session-worktree-btn"
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-secondary-foreground transition-colors duration-100 hover:bg-muted/70 hover:text-foreground [&_svg]:size-3.5"
                onClick={() => setSubView({ kind: 'worktree' })}
                title={t('V2.SessionHistory.CreateWorktree')}
                aria-label={t('V2.SessionHistory.CreateWorktree')}
              >
                <GitBranch size={14} />
              </button>
            </div>

            {/* 轻量下划线工作区筛选（无灰槽套框） */}
            {hasWorkspace && (
              <div
                data-slot="session-scope-tabs"
                className="flex shrink-0 gap-4 border-b border-border/70 px-4"
                role="tablist"
              >
                <button
                  type="button"
                  role="tab"
                  data-slot="session-scope-current"
                  aria-selected={scope === 'current'}
                  className={cn(
                    'relative cursor-pointer border-0 bg-transparent py-2 font-sans text-xs transition-colors duration-100',
                    scope === 'current'
                      ? 'font-semibold text-foreground after:absolute after:right-0 after:bottom-[-1px] after:left-0 after:h-0.5 after:rounded-full after:bg-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                  onClick={() => handleScopeChange('current')}
                >
                  {t('V2.SessionHistory.ScopeCurrent')}
                  {workspaceLabel ? ` (${workspaceLabel})` : ''}
                </button>
                <button
                  type="button"
                  role="tab"
                  data-slot="session-scope-all"
                  aria-selected={scope === 'all'}
                  className={cn(
                    'relative cursor-pointer border-0 bg-transparent py-2 font-sans text-xs transition-colors duration-100',
                    scope === 'all'
                      ? 'font-semibold text-foreground after:absolute after:right-0 after:bottom-[-1px] after:left-0 after:h-0.5 after:rounded-full after:bg-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                  onClick={() => handleScopeChange('all')}
                >
                  {t('V2.SessionHistory.ScopeAll')}
                </button>
              </div>
            )}

            {/* 无框纯净列表 */}
            <div data-slot="session-list" className="flex-1 overflow-y-auto px-1.5 py-2" ref={setListNode} onScroll={maybeLoadMore}>
              {isEmpty && (!historyLoadingMore || Boolean(query.trim())) && (
                <div data-slot="session-empty" className="py-10 text-center text-xs text-muted-foreground">
                  {t(query.trim() ? 'V2.SessionHistory.NoMatches' : 'V2.SessionHistory.NoSessions')}
                </div>
              )}

              {pinnedItems.length > 0 && (
                <section aria-label={t('V2.SessionHistory.GroupPinned')} className="mb-1">
                  <h3
                    data-slot="session-pinned-heading"
                    className="px-2.5 pt-1 pb-1 text-2xs font-semibold text-muted-foreground"
                  >
                    {t('V2.SessionHistory.GroupPinned')}
                  </h3>
                  {pinnedItems.map((session) => renderSessionRow(session, true))}
                </section>
              )}

              {groups.map((group) => (
                <section key={group.key} aria-labelledby={`session-history-group-${group.key}`} className="mb-1">
                  <h3
                    id={`session-history-group-${group.key}`}
                    data-slot="session-group-heading"
                    className="px-2.5 pt-2 pb-1 text-2xs font-semibold text-muted-foreground"
                  >
                    {t(GROUP_LABEL_KEYS[group.key])}
                  </h3>
                  {group.sessions.map((session) => renderSessionRow(session, false))}
                </section>
              ))}

              {historyLoadingMore && (
                <div data-slot="session-loading" className="p-3 text-center text-xs text-muted-foreground" aria-live="polite">
                  {t('V2.SessionHistory.LoadingMore')}
                </div>
              )}
            </div>
          </>
        ) : subView.kind === 'worktree' ? (
          /* 二级推入页：新建 Worktree 会话（零手风琴乱跳） */
          <div data-slot="session-worktree-form" className="flex flex-1 flex-col animate-slide-in-right">
            <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/70 px-2.5">
              <button
                type="button"
                className="inline-flex h-7 cursor-pointer items-center gap-0.5 rounded-md border-0 bg-transparent px-1.5 font-sans text-xs font-medium text-secondary-foreground hover:bg-muted/70 hover:text-foreground"
                onClick={() => setSubView(null)}
              >
                <ChevronLeft size={12} />
                <span>{t('V2.SessionHistory.BackToHistory')}</span>
              </button>
              <span className="truncate text-sm font-semibold text-foreground">
                {t('V2.SessionHistory.CreateWorktree')}
              </span>
            </div>
            <div className="flex flex-col gap-2.5 p-4">
              <label className="text-xs text-secondary-foreground">
                {t('V2.SessionHistory.WorktreeHint')}
              </label>
              <input
                data-slot="session-worktree-input"
                className="h-8 w-full rounded-lg border border-border bg-muted/50 px-2.5 font-mono text-xs text-foreground outline-none focus:border-primary"
                placeholder={t('V2.SessionHistory.WorktreeNamePlaceholder')}
                value={wtName}
                autoFocus
                onChange={(event) => setWtName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleCreateWorktree();
                }}
              />
              <button
                type="button"
                data-slot="session-worktree-submit"
                className="mt-1 h-8 w-full cursor-pointer rounded-lg border-0 bg-primary font-sans text-xs font-semibold text-primary-foreground transition-all duration-120 hover:brightness-108"
                onClick={handleCreateWorktree}
              >
                {t('V2.SessionHistory.Create')}
              </button>
            </div>
          </div>
        ) : (
          /* 二级推入页：重命名对话（告别失焦误退与列表高度抖动） */
          <div data-slot="session-rename-view" className="flex flex-1 flex-col animate-slide-in-right">
            <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/70 px-2.5">
              <button
                type="button"
                className="inline-flex h-7 cursor-pointer items-center gap-0.5 rounded-md border-0 bg-transparent px-1.5 font-sans text-xs font-medium text-secondary-foreground hover:bg-muted/70 hover:text-foreground"
                onClick={() => setSubView(null)}
              >
                <ChevronLeft size={12} />
                <span>{t('V2.SessionHistory.BackToHistory')}</span>
              </button>
              <span className="truncate text-sm font-semibold text-foreground">
                {t('V2.SessionHistory.RenameTitle')}
              </span>
            </div>
            <div className="flex flex-col gap-2.5 p-4">
              <input
                data-slot="session-rename-input"
                className="h-8 w-full rounded-lg border border-border bg-muted/50 px-2.5 font-sans text-xs text-foreground outline-none focus:border-primary"
                value={renameDraft}
                autoFocus
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    saveRename();
                  }
                }}
              />
              <button
                type="button"
                data-slot="session-rename-save"
                className="mt-1 h-8 w-full cursor-pointer rounded-lg border-0 bg-primary font-sans text-xs font-semibold text-primary-foreground transition-all duration-120 hover:brightness-108"
                onClick={saveRename}
              >
                {t('V2.SessionHistory.RenameSave')}
              </button>
            </div>
          </div>
        )}
      </div>

      {deleteTarget && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('V2.Confirm.DeleteSessionTitle')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{(
                <div className="flex flex-col gap-2">
                  <span>{t('V2.Confirm.DeleteSessionBody')}</span>
                  <span
                    data-slot="confirm-session-title"
                    className="truncate rounded-lg bg-muted px-2.5 py-1.5 font-medium text-foreground"
                  >
                    {deleteTarget.title}
                  </span>
                </div>
              )}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant="destructive"
                onClick={() => {
                  const sessionId = deleteTarget.id;
                  if (viewMode === 'history' && currentSessionId === sessionId) {
                    exitHistoryMode();
                  }
                  removeSessionState(sessionId);
                  postMessage({
                    type: 'deleteHistory',
                    sessionId,
                    requestId: beginHistoryRefresh(),
                  });
                  setDeleteTarget(null);
                }}
              >
                {t('V2.Confirm.Delete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
