/**
 * 会话标题与工作区上下文；文件、变更、终端统一从这里打开。
 * 面板承载位置由 Desktop Shell 决定，标题栏不持有会话或终端状态。
 */
import { ArrowRightLeft, ArrowUp, ChevronRight, Crown, Diff, Folder, GitBranch, GitFork, Inbox, Monitor, Search, Settings, SlidersHorizontal, Terminal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useStore } from '@vcoder/ui/store/useStore';
import { shallow } from '@vcoder/ui/store/createStore';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { postMessage } from '@vcoder/ui/bridge';
import { selectCurrentReviewDraftComments } from '@vcoder/ui/utils/reviewDraftScope';
import { sanitizeSessionTitle } from '@vcoder/ui/utils/sanitizeTitle';
import { cn } from '@vcoder/ui/lib/utils';
import type { BotSummary } from '../botClient.ts';
import type { InspectorTab } from './DesktopInspector';
import { DesktopBotStatusPill } from './DesktopBotStatusPill';

export interface DesktopStageHeaderProps {
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  activeInspectorTab: InspectorTab | null;
  /** 独立底部终端的展开状态；未传时兼容原 Inspector 终端。 */
  terminalOpen?: boolean;
  onToggleInspectorTab: (tab: InspectorTab) => void;
  onOpenCommandPalette: () => void;
  activeBot?: BotSummary | null;
  bots?: BotSummary[];
  botDetailOpen?: boolean;
  onToggleBotDetail?: () => void;
  onOpenTakeover?: () => void;
  onHandoffToBot?: (toBotId: string) => void;
  pendingCount?: number;
  onOpenPendingInbox?: () => void;
  desktopMode?: boolean;
  onOpenPlatformSettings?: () => void;
}

export function DesktopStageHeader({
  sidebarCollapsed,
  onExpandSidebar,
  activeInspectorTab,
  terminalOpen,
  onToggleInspectorTab,
  onOpenCommandPalette,
  activeBot,
  bots = [],
  botDetailOpen = false,
  onToggleBotDetail,
  onOpenTakeover,
  onHandoffToBot,
  pendingCount = 0,
  onOpenPendingInbox,
  desktopMode = false,
  onOpenPlatformSettings,
}: DesktopStageHeaderProps) {
  const [handoffMenuOpen, setHandoffMenuOpen] = useState(false);
  const { t, language } = useI18n();
  const zh = language.startsWith('zh');
  const {
    pendingFileChanges,
    setMgmtOpen,
    setMgmtTab,
    currentWorktree,
    currentSessionId,
    historySessions,
    desktopWorkspaceState,
    changeLedgerBySession,
    reviewDraftComments,
    submitReviewDraftComments,
  } = useStore(
    (s) => ({
      pendingFileChanges: s.pendingFileChanges,
      setMgmtOpen: s.setMgmtOpen,
      setMgmtTab: s.setMgmtTab,
      currentWorktree: s.currentWorktree,
      currentSessionId: s.currentSessionId,
      historySessions: s.historySessions,
      desktopWorkspaceState: s.desktopWorkspaceState,
      changeLedgerBySession: s.changeLedgerBySession,
      reviewDraftComments: selectCurrentReviewDraftComments(s),
      submitReviewDraftComments: s.submitReviewDraftComments,
    }),
    shallow,
  );

  const workspaceName = desktopWorkspaceState?.workspaceName || 'VBot';
  const activeBranch = currentWorktree?.branch || desktopWorkspaceState?.gitBranch || null;
  const activeSessionTitle = useMemo(() => {
    if (!currentSessionId) return t('Common.NewChat');
    const found = historySessions.find((s) => s.id === currentSessionId);
    return found ? sanitizeSessionTitle(found.title, found.id) : t('Common.NewChat');
  }, [currentSessionId, historySessions, t]);

  const sessionLedgerCount = currentSessionId
    ? (changeLedgerBySession[currentSessionId]?.length ?? 0)
    : 0;
  const gitChangesCount = desktopWorkspaceState?.gitChanges?.length ?? 0;
  const changesBadgeCount = pendingFileChanges.length || sessionLedgerCount || gitChangesCount;
  const terminalVisible = terminalOpen ?? (activeInspectorTab === 'terminal');
  const labels = {
    commands: zh ? '搜索会话、文件与命令' : 'Search conversations, files and commands',
    panels: zh ? '会话工作区面板' : 'Conversation workspace panels',
    changes: zh ? '变更' : 'Changes',
    files: zh ? '文件' : 'Files',
    terminal: zh ? '终端' : 'Terminal',
    review: zh ? '发送审查意见' : 'Submit Review',
  };
  const reviewLabel = `${labels.review} (${reviewDraftComments.length})`;

  const iconBtnCls =
    'inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-transparent bg-transparent p-0 font-sans text-sm text-secondary-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [--ico-sz:14px] [&_svg]:size-3.5 [&_svg]:shrink-0';
  const paneBtnCls = (active: boolean) =>
    cn(
      'inline-flex h-8 min-w-8 items-center justify-center gap-[5px] rounded-md border border-transparent bg-transparent px-2 font-sans text-sm whitespace-nowrap text-secondary-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [--ico-sz:14px] [&_svg]:size-3.5 [&_svg]:shrink-0',
      active && 'bg-accent text-foreground hover:bg-accent',
    );

  return (
    <header
      data-slot="desktop-stage-header"
      data-testid="desktop-stage-header"
      className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-3.5 py-2 @max-[720px]/desktop-stage:gap-2 @max-[720px]/desktop-stage:px-2.5 @max-[420px]/desktop-stage:flex-wrap"
    >
      <div
        data-slot="desktop-stage-heading"
        className="flex min-w-0 flex-1 items-center gap-2 @max-[420px]/desktop-stage:basis-full"
      >
        {sidebarCollapsed && (
          <button
            type="button"
            data-slot="desktop-stage-expand-sidebar"
            className={iconBtnCls}
            onClick={onExpandSidebar}
            title={t('Common.ExpandSidebar')}
            aria-label={t('Common.ExpandSidebar')}
          >
            <ChevronRight />
          </button>
        )}
        {activeBot && (
          <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-base">
            {activeBot.avatar || '🤖'}
            {activeBot.is_primary && (
              <Crown className="absolute -top-1 -right-1 size-3 text-amber-500" />
            )}
          </span>
        )}
        <div data-slot="desktop-stage-title-block" className="min-w-0 flex-1">
          <h1
            data-slot="desktop-stage-title"
            className="m-0 truncate font-sans text-base leading-5 font-semibold text-foreground"
            title={activeBot ? `${activeBot.name} · ${activeSessionTitle}` : activeSessionTitle}
          >
            {activeBot ? activeBot.name : activeSessionTitle}
          </h1>
          <div
            data-slot="desktop-stage-context"
            className="flex min-w-0 items-center gap-2.5 overflow-hidden text-xs leading-4 text-muted-foreground"
          >
            {activeBot?.role && (
              <span className="truncate font-medium text-secondary-foreground">
                {activeBot.role}
              </span>
            )}
            <span
              data-slot="desktop-stage-workspace"
              className="inline-flex max-w-[45%] min-w-0 items-center gap-1 [--ico-sz:11px] [&_svg]:size-[11px] [&_svg]:shrink-0"
              title={desktopWorkspaceState?.workspaceRoot || workspaceName}
            >
              <Folder />
              <span className="truncate">{workspaceName}</span>
            </span>
            {activeBranch && (
              <span
                data-slot="desktop-stage-branch"
                data-worktree={currentWorktree ? 'true' : undefined}
                className={cn(
                  'inline-flex min-w-0 items-center gap-1 font-mono [--ico-sz:11px] [&_svg]:size-[11px] [&_svg]:shrink-0',
                  currentWorktree && 'text-secondary-foreground',
                )}
                title={
                  currentWorktree
                    ? `${zh ? '独立 Worktree' : 'Isolated Worktree'}: ${currentWorktree.path}`
                    : `${zh ? '分支' : 'Branch'}: ${activeBranch}`
                }
              >
                <GitBranch />
                <span className="truncate">{activeBranch}</span>
                {currentWorktree && (
                  <span data-slot="desktop-stage-isolation" className="shrink-0 text-2xs text-primary">
                    worktree
                  </span>
                )}
              </span>
            )}
          </div>
        </div>
      </div>

      <div
        data-slot="desktop-stage-actions"
        className="flex shrink-0 items-center gap-[3px] @max-[420px]/desktop-stage:w-full @max-[420px]/desktop-stage:justify-end"
      >
        <DesktopBotStatusPill />
        {onOpenPendingInbox && pendingCount > 0 && (
          <button
            type="button"
            onClick={onOpenPendingInbox}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-warning/40 bg-warning-subtle px-2.5 text-xs font-medium text-warning-subtle-foreground hover:brightness-98"
            title="打开待我处理收件箱 (⌥⇧I)"
          >
            <Inbox className="size-3.5 text-warning" />
            <span className="@max-[720px]/desktop-stage:hidden">待办</span>
            <span className="rounded-full bg-warning px-1.5 py-0.2 text-2xs font-bold text-white">
              {pendingCount}
            </span>
          </button>
        )}
        {activeBot && onOpenTakeover && (
          <button
            type="button"
            onClick={onOpenTakeover}
            className={paneBtnCls(false)}
            title="打开持久云电脑远程桌面（登录 / 验证码人工接管）"
          >
            <Monitor />
            <span className="@max-[720px]/desktop-stage:hidden">云桌面</span>
          </button>
        )}
        {activeBot && onHandoffToBot && bots.length > 1 && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setHandoffMenuOpen((v) => !v)}
              className={paneBtnCls(handoffMenuOpen)}
              title="将当前对话上下文一键转交给专职同事继续推进（Handoff Fork）"
            >
              <ArrowRightLeft />
              <span className="@max-[720px]/desktop-stage:hidden">移交同事</span>
            </button>
            {handoffMenuOpen && (
              <div className="absolute right-0 z-40 mt-1.5 w-52 rounded-xl border border-border bg-popover p-1.5 text-xs text-popover-foreground shadow-pop">
                <div className="px-2 py-1 text-2xs font-medium text-muted-foreground">
                  携带最近上下文移交给：
                </div>
                {bots
                  .filter((b) => b.bot_id !== activeBot.bot_id)
                  .map((b) => (
                    <button
                      key={b.bot_id}
                      type="button"
                      onClick={() => {
                        setHandoffMenuOpen(false);
                        onHandoffToBot(b.bot_id);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-muted"
                    >
                      <span>{b.avatar || '🤖'}</span>
                      <span className="truncate font-medium">{b.name}</span>
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
        {activeBot && onToggleBotDetail && (
          <button
            type="button"
            onClick={onToggleBotDetail}
            className={paneBtnCls(botDetailOpen)}
            title="岗位设定、双层记忆与定时巡检"
            aria-pressed={botDetailOpen}
          >
            <SlidersHorizontal />
            <span className="@max-[720px]/desktop-stage:hidden">岗位档案</span>
          </button>
        )}
        {reviewDraftComments.length > 0 && (
          <button
            type="button"
            data-slot="desktop-stage-review-submit"
            data-testid="stage-submit-review-btn"
            className="inline-flex h-8 min-w-8 items-center justify-center gap-[5px] rounded-md border border-transparent bg-primary px-2 font-sans text-sm whitespace-nowrap text-primary-foreground hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [--ico-sz:14px] [&_svg]:size-3.5 [&_svg]:shrink-0"
            onClick={() => submitReviewDraftComments(true)}
            title={reviewLabel}
            aria-label={reviewLabel}
          >
            <ArrowUp />
            <span data-slot="desktop-stage-action-label" className="@max-[720px]/desktop-stage:hidden">
              {labels.review}{' '}
            </span>
            <span>({reviewDraftComments.length})</span>
          </button>
        )}
        {currentSessionId && (
          <button
            type="button"
            data-slot="desktop-stage-icon-btn"
            data-testid="stage-fork-thread-btn"
            className={iconBtnCls}
            onClick={(e) => {
              postMessage({
                type: 'forkThread',
                sourceSessionId: currentSessionId,
                createWorktree: Boolean(currentWorktree) || e.shiftKey,
              });
            }}
            title={
              currentWorktree
                ? zh
                  ? '分叉线程并克隆独立 Worktree'
                  : 'Fork thread into a new isolated worktree'
                : zh
                  ? '分叉线程（按住 Shift 同时创建独立 Worktree）'
                  : 'Fork thread (Shift+Click to fork into an isolated worktree)'
            }
            aria-label={zh ? '分叉当前线程' : 'Fork current thread'}
          >
            <GitFork />
          </button>
        )}
        <button
          type="button"
          data-slot="desktop-stage-icon-btn"
          data-testid="stage-command-palette-trigger"
          className={iconBtnCls}
          onClick={onOpenCommandPalette}
          title={labels.commands}
          aria-label={labels.commands}
        >
          <Search />
        </button>
        <div
          data-slot="desktop-stage-inspector-group"
          className="flex shrink-0 items-center gap-[3px] border-l border-border pl-[5px]"
          role="group"
          aria-label={labels.panels}
        >
          <button
            type="button"
            data-slot="desktop-stage-pane-btn"
            data-pane="files"
            data-active={activeInspectorTab === 'files' ? 'true' : 'false'}
            data-testid="stage-toggle-files"
            className={paneBtnCls(activeInspectorTab === 'files')}
            onClick={() => onToggleInspectorTab('files')}
            title={labels.files}
            aria-label={labels.files}
            aria-pressed={activeInspectorTab === 'files'}
          >
            <Folder />
            <span data-slot="desktop-stage-action-label" className="@max-[720px]/desktop-stage:hidden">
              {labels.files}
            </span>
          </button>
          <button
            type="button"
            data-slot="desktop-stage-pane-btn"
            data-pane="changes"
            data-active={activeInspectorTab === 'changes' ? 'true' : 'false'}
            data-testid="stage-toggle-changes"
            className={paneBtnCls(activeInspectorTab === 'changes')}
            onClick={() => onToggleInspectorTab('changes')}
            title={labels.changes}
            aria-label={changesBadgeCount > 0 ? `${labels.changes} (${changesBadgeCount})` : labels.changes}
            aria-pressed={activeInspectorTab === 'changes'}
          >
            <Diff />
            <span data-slot="desktop-stage-action-label" className="@max-[720px]/desktop-stage:hidden">
              {labels.changes}
            </span>
            {changesBadgeCount > 0 && (
              <strong
                data-slot="desktop-stage-pane-badge"
                className="min-w-4 rounded-sm bg-accent px-1 text-center text-2xs leading-4 text-foreground"
              >
                {changesBadgeCount}
              </strong>
            )}
          </button>
          {desktopMode && (
            <button
              type="button"
              data-slot="desktop-stage-pane-btn"
              data-pane="terminal"
              data-active={terminalVisible ? 'true' : 'false'}
              data-testid="stage-toggle-terminal"
              className={paneBtnCls(terminalVisible)}
              onClick={() => onToggleInspectorTab('terminal')}
              title={labels.terminal}
              aria-label={labels.terminal}
              aria-pressed={terminalVisible}
            >
              <Terminal />
              <span data-slot="desktop-stage-action-label" className="@max-[720px]/desktop-stage:hidden">
                {labels.terminal}
              </span>
            </button>
          )}
        </div>
        <button
          type="button"
          data-slot="desktop-stage-icon-btn"
          className={iconBtnCls}
          onClick={() => {
            if (onOpenPlatformSettings) {
              onOpenPlatformSettings();
            } else {
              setMgmtTab('providers');
              setMgmtOpen(true);
            }
          }}
          title={zh ? '模型 (BYOK) 与平台管理' : t('Common.Settings')}
          aria-label={zh ? '模型 (BYOK) 与平台管理' : t('Common.Settings')}
        >
          <Settings />
        </button>
      </div>
    </header>
  );
}
