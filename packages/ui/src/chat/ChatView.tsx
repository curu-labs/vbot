/**
 * ChatView —— 聊天主区（插件端和桌面端共享）。
 */
import { useMemo } from 'react';
import { postMessage } from '../bridge';
import { EmptyState } from '../components/EmptyState';
import { MessageStream } from '../chat/message-stream';
import { PermissionCard, approvalIdentityKey } from '../components/PermissionCard';
import { Composer } from '../components/Composer';
import { PendingChangesBar } from '../components/PendingChangesBar';
import { CompactSuggestion } from '../components/CompactSuggestion';
import { ErrorLine } from '../components/ResultLine';
import { ErrorToasts } from '../components/ErrorToasts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/dropdown-menu';
import { MgmtPanel } from '../components/MgmtPanel';
import { SubagentSubView } from '../components/SubagentSubView';
import { SessionHistory } from '../components/SessionHistory';
import { TeamsPanel } from '../components/TeamsPanel';
import { UsagePanel } from '../components/UsagePanel';
import { useChatStageController } from '../hooks/useChatStageController';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import { HISTORY_PAGE_SIZE } from '../utils/groupSessionHistory';
import { Check, ChevronDown, Clock, GitBranch, Undo2 } from 'lucide-react';

export function ChatView() {
  const { t } = useI18n();
  const {
    viewMode,
    currentSessionId,
    historySessions,
    sessions,
    pinnedSessionIds,
    pendingApprovals,
    beginHistoryRefresh,
    returnFromHistoryPreview,
  } = useStore(
    (s) => ({
      viewMode: s.viewMode,
      currentSessionId: s.currentSessionId,
      historySessions: s.historySessions,
      sessions: s.sessions,
      pinnedSessionIds: s.pinnedSessionIds,
      pendingApprovals: s.pendingApprovals,
      beginHistoryRefresh: s.beginHistoryRefresh,
      returnFromHistoryPreview: s.returnFromHistoryPreview,
    }),
    shallow,
  );

  const {
    messages,
    subagentRuns,
    error,
    mgmtOpen,
    sessionHistoryOpen,
    teamsOpen,
    usageOpen,
    mgmtTab,
    setMgmtOpen,
    setSessionHistoryOpen,
    setTeamsOpen,
    setUsageOpen,
    currentWorktree,
    childToolCalls,
    visibleApproval,
    subagentViewOpen,
    selectedSubagentId,
    setSelectedSubagentId,
    closeSubagentView,
  } = useChatStageController({ ignoreViewerOnEscape: true });

  const isPlaceholderTitle = (title?: string): boolean => {
    const trimmed = title?.trim();
    return !trimmed || trimmed === 'Resumed' || trimmed === 'New Session' || trimmed === '(session)';
  };

  const currentTitle = useMemo(() => {
    if (!currentSessionId) return t('Common.UntitledSession');
    const liveTitle = sessions.find((s) => s.id === currentSessionId)?.title;
    const histTitle = historySessions.find((s) => s.id === currentSessionId)?.title;
    if (!isPlaceholderTitle(histTitle) && isPlaceholderTitle(liveTitle)) return histTitle!;
    if (!isPlaceholderTitle(liveTitle)) return liveTitle!;
    if (!isPlaceholderTitle(histTitle)) return histTitle!;
    const firstUserMsg = messages.find((m) => m.role === 'user')?.content?.split('\n')[0]?.trim();
    if (firstUserMsg) return firstUserMsg.length > 60 ? `${firstUserMsg.slice(0, 60)}…` : firstUserMsg;
    return liveTitle || histTitle || currentSessionId;
  }, [currentSessionId, sessions, historySessions, messages, t]);

  const quickSwitchSessions = useMemo(() => {
    const histTitleMap = new Map(historySessions.map((h) => [h.id, h.title]));
    const map = new Map<string, { id: string; title: string; isLive: boolean }>();
    for (const s of sessions) {
      const hTitle = histTitleMap.get(s.id);
      const bestTitle = isPlaceholderTitle(s.title) && !isPlaceholderTitle(hTitle)
        ? hTitle!
        : (s.title || hTitle || s.id);
      map.set(s.id, { id: s.id, title: bestTitle, isLive: true });
    }
    for (const h of historySessions) {
      if (!map.has(h.id)) {
        map.set(h.id, { id: h.id, title: h.title || h.id, isLive: false });
      }
    }
    const pinnedSet = new Set(pinnedSessionIds);
    const all = Array.from(map.values());
    return [
      ...all.filter((x) => pinnedSet.has(x.id)),
      ...all.filter((x) => !pinnedSet.has(x.id)),
    ].slice(0, 4);
  }, [sessions, historySessions, pinnedSessionIds]);

  const bgApprovals = useMemo(
    () => pendingApprovals.filter((a) => a.sessionId && a.sessionId !== currentSessionId),
    [pendingApprovals, currentSessionId],
  );

  const showCrumbBar = messages.length > 0 || viewMode === 'history';

  const openAllHistory = () => {
    const requestId = beginHistoryRefresh();
    setSessionHistoryOpen(true);
    postMessage({ type: 'listHistory', offset: 0, limit: HISTORY_PAGE_SIZE, requestId });
  };

  return (
    <div
      data-slot="chat-view"
      className="relative flex h-full w-full flex-col overflow-hidden bg-background @container/panel transition-[width] duration-250 ease-out-vc"
    >
      {subagentViewOpen && (
        <SubagentSubView
          selectedRunId={selectedSubagentId}
          onSelectRun={setSelectedSubagentId}
          onBack={closeSubagentView}
          childToolCalls={childToolCalls}
        />
      )}

      {/* 主对话区保持挂载，切入子代理/历史/设置全幅页面时保留滚动位置与草稿 */}
      <div
        data-slot="chat-main-pane"
        className={cn(
          'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
          subagentViewOpen && 'hidden',
        )}
      >
        {showCrumbBar && (
          <div
            data-slot="chat-crumb-bar"
            className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2.5"
          >
            <DropdownMenu>
              <DropdownMenuTrigger
                data-slot="chat-session-crumb"
                className="inline-flex min-w-0 max-w-[230px] shrink cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 py-1 font-sans text-xs font-medium text-secondary-foreground transition-colors duration-100 hover:bg-muted/70 hover:text-foreground outline-none"
              >
                {viewMode === 'history' && (
                  <Clock className='shrink-0 text-warning size-3' />
                )}
                <span data-slot="history-preview-title" className="truncate">
                  {viewMode === 'history'
                    ? t('V2.SessionHistory.PreviewBanner', { title: currentTitle })
                    : currentTitle}
                </span>
                <ChevronDown className='shrink-0 opacity-60 size-3' aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" sideOffset={4} className="w-[248px] rounded-xl p-1">
                {quickSwitchSessions.map((item) => {
                  const active = item.id === currentSessionId;
                  return (
                    <DropdownMenuItem
                      key={item.id}
                      data-slot="crumb-session-item"
                      className="gap-2 rounded-lg px-2 py-1.5 text-xs"
                      onClick={() => {
                        if (active) return;
                        if (item.isLive) {
                          useStore.getState().setCurrentSession(item.id);
                          postMessage({ type: 'switchSession', sessionId: item.id });
                        } else {
                          postMessage({ type: 'loadHistory', sessionId: item.id });
                        }
                      }}
                    >
                      <span className="w-3.5 shrink-0 text-center font-bold">
                        {active && <Check className='size-3.5 text-primary' />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    </DropdownMenuItem>
                  );
                })}
                {quickSwitchSessions.length > 0 && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  data-slot="crumb-open-all-history"
                  className="rounded-lg px-2 py-1.5 text-xs font-medium text-primary"
                  onClick={openAllHistory}
                >
                  {t('V2.SessionHistory.ViewAllShort')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {viewMode === 'history' ? (
              <button
                type="button"
                data-slot="history-return-btn"
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-primary transition-colors duration-100 hover:bg-primary/10"
                onClick={returnFromHistoryPreview}
                title={t('V2.SessionHistory.ReturnToLive')}
                aria-label={t('V2.SessionHistory.ReturnToLive')}
              >
                <Undo2 className="size-3.5" aria-hidden="true" />
              </button>
            ) : bgApprovals.length > 0 ? (
              <button
                type="button"
                data-slot="chat-bg-approval-chip"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-warning-subtle px-2 py-0.5 font-sans text-2xs font-semibold text-warning transition-opacity duration-120 hover:opacity-90"
                onClick={() => {
                  const targetId = bgApprovals[0]?.sessionId;
                  if (targetId) {
                    useStore.getState().setCurrentSession(targetId);
                    postMessage({ type: 'switchSession', sessionId: targetId });
                  }
                }}
              >
                <span className="size-1.5 rounded-full bg-warning" />
                <span>{t('V2.SessionHistory.BackgroundPendingChip', { count: bgApprovals.length })}</span>
              </button>
            ) : null}
          </div>
        )}

        {currentWorktree && (
          <div
            id="worktree-banner"
            data-slot="worktree-banner"
            className="mx-3 mt-2 mb-1 flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs text-secondary-foreground"
          >
            <GitBranch className='text-primary' size={12} />
            <span>
              Worktree ·{' '}
              <span data-slot="worktree-banner-branch" className="font-mono text-foreground">
                {currentWorktree.branch}
              </span>
            </span>
          </div>
        )}

        {messages.length === 0
          ? <EmptyState />
          : <MessageStream messages={messages} subagentRuns={subagentRuns} childToolCalls={childToolCalls} />}

        {error && !error.recoverable && <ErrorLine error={error} />}
        <ErrorToasts />

        {visibleApproval
          ? <PermissionCard key={approvalIdentityKey(visibleApproval)} approval={visibleApproval} />
          : null}

        <PendingChangesBar />
        <CompactSuggestion />
        <Composer />
      </div>

      <MgmtPanel visible={mgmtOpen} activeTab={mgmtTab} onClose={() => setMgmtOpen(false)} />
      <SessionHistory visible={sessionHistoryOpen} onClose={() => setSessionHistoryOpen(false)} />
      <TeamsPanel visible={teamsOpen} onClose={() => setTeamsOpen(false)} />
      <UsagePanel visible={usageOpen} onClose={() => setUsageOpen(false)} />
    </div>
  );
}
