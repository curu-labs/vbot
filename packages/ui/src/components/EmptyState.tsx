/** 空状态（#empty-state）：问候 + 工作区路径 + 拖放提示 + 可插拔宿主引导区（onboardingSlot） */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { shallow } from '../store/createStore';
import { useStore } from '../store/useStore';
import { useUIHost, type DesktopQuickAction } from '../context/UIHostContext';
import { HISTORY_PAGE_SIZE } from '../utils/groupSessionHistory';
import { AsciiOcean } from './AsciiOcean';
import { FileIcon, FolderOpen, GitBranch, Terminal } from 'lucide-react';
import { BrandIcon } from './icons';

const abbrevHome = (p: string, homeDir: string): string => {
  return homeDir && p.startsWith(homeDir) ? `~${p.slice(homeDir.length)}` : p;
};

function greetingKey(h: number): string {
  if (h < 5) return 'V2.Empty.GreetingNight';
  if (h < 11) return 'V2.Empty.GreetingMorning';
  if (h < 14) return 'V2.Empty.GreetingNoon';
  if (h < 18) return 'V2.Empty.GreetingAfternoon';
  return 'V2.Empty.GreetingEvening';
}

export interface DesktopGettingStartedProps {
  onQuickAction?: (action: DesktopQuickAction) => void;
}

/**
 * DesktopGettingStarted —— 桌面端专属快捷引导卡与 Provider 就绪横幅。
 * 既可由 DesktopChatStage 作为 `onboardingSlot` 显式传入，也在 desktop 宿主下作为默认插槽兜底。
 */
export function DesktopGettingStarted({ onQuickAction }: DesktopGettingStartedProps = {}) {
  const { t } = useI18n();
  const host = useUIHost();
  const providerCatalog = useStore((s) => s.providerCatalog);
  const setMgmtTab = useStore((s) => s.setMgmtTab);
  const setMgmtOpen = useStore((s) => s.setMgmtOpen);

  const fireAction = onQuickAction ?? host.onQuickAction;
  const catalogProviders = Array.isArray(providerCatalog)
    ? providerCatalog
    : providerCatalog?.providers ?? [];
  const needsProviderSetup =
    catalogProviders.length > 0 &&
    !catalogProviders.some(
      (p: { credentialSource?: unknown; configured?: boolean }) =>
        Boolean(p.credentialSource) || Boolean(p.configured),
    );

  return (
    <div
      data-slot="empty-getting-started"
      data-testid="desktop-getting-started"
      className="mt-[18px] flex w-full max-w-[520px] flex-col gap-3"
    >
      {needsProviderSetup && (
        <div
          data-slot="empty-provider-banner"
          className="flex items-center justify-between gap-3 rounded-md border border-warning/45 bg-warning-subtle px-3.5 py-2.5 text-left text-xs text-foreground"
          role="status"
        >
          <span data-slot="empty-provider-banner-text" className="flex-1 leading-[1.4]">
            {t('V2.Empty.ProviderReadyBanner')}
          </span>
          <button
            type="button"
            data-slot="empty-provider-banner-btn"
            className="shrink-0 cursor-pointer rounded-sm border border-border bg-primary px-2.5 py-1 font-sans text-2xs font-medium text-primary-foreground hover:opacity-92"
            onClick={() => {
              setMgmtTab('providers');
              setMgmtOpen(true);
            }}
          >
            {t('V2.Empty.ConfigureProviders')}
          </button>
        </div>
      )}
      <div data-slot="empty-quick-grid" className="grid grid-cols-2 gap-2">
        <button
          type="button"
          data-slot="empty-quick-card"
          className="flex cursor-pointer flex-col gap-1 rounded-md border border-border bg-card/85 px-3 py-2.5 text-left font-sans text-foreground transition-[border-color,background-color] duration-140 hover:bg-muted"
          onClick={() => fireAction('openProject')}
        >
          <span data-slot="empty-quick-card-head" className="flex w-full items-center gap-1.5">
            <span data-slot="empty-quick-card-icon" className="inline-flex text-muted-foreground [&_svg]:size-[13px]">
              <FolderOpen size={13} />
            </span>
            <span data-slot="empty-quick-card-title" className="min-w-0 flex-1 truncate text-xs font-medium">
              {t('V2.Empty.QuickProjectTitle')}
            </span>
            <kbd
              data-slot="empty-quick-card-kbd"
              className="shrink-0 rounded-sm border border-border bg-background px-[5px] py-px font-mono text-2xs text-muted-foreground"
            >
              ⌘O
            </kbd>
          </span>
          <span data-slot="empty-quick-card-desc" className="pl-5 text-2xs leading-[1.35] text-muted-foreground">
            {t('V2.Empty.QuickProjectDesc')}
          </span>
        </button>
        <button
          type="button"
          data-slot="empty-quick-card"
          className="flex cursor-pointer flex-col gap-1 rounded-md border border-border bg-card/85 px-3 py-2.5 text-left font-sans text-foreground transition-[border-color,background-color] duration-140 hover:bg-muted"
          onClick={() => fireAction('newWorktree')}
        >
          <span data-slot="empty-quick-card-head" className="flex w-full items-center gap-1.5">
            <span data-slot="empty-quick-card-icon" className="inline-flex text-muted-foreground [&_svg]:size-[13px]">
              <GitBranch size={13}/>
            </span>
            <span data-slot="empty-quick-card-title" className="min-w-0 flex-1 truncate text-xs font-medium">
              {t('V2.Empty.QuickWorktreeTitle')}
            </span>
            <kbd
              data-slot="empty-quick-card-kbd"
              className="shrink-0 rounded-sm border border-border bg-background px-[5px] py-px font-mono text-2xs text-muted-foreground"
            >
              ⌥⇧W
            </kbd>
          </span>
          <span data-slot="empty-quick-card-desc" className="pl-5 text-2xs leading-[1.35] text-muted-foreground">
            {t('V2.Empty.QuickWorktreeDesc')}
          </span>
        </button>
        <button
          type="button"
          data-slot="empty-quick-card"
          className="flex cursor-pointer flex-col gap-1 rounded-md border border-border bg-card/85 px-3 py-2.5 text-left font-sans text-foreground transition-[border-color,background-color] duration-140 hover:bg-muted"
          onClick={() => fireAction('openChanges')}
        >
          <span data-slot="empty-quick-card-head" className="flex w-full items-center gap-1.5">
            <span data-slot="empty-quick-card-icon" className="inline-flex text-muted-foreground [&_svg]:size-[13px]">
              <FileIcon size={13} />
            </span>
            <span data-slot="empty-quick-card-title" className="min-w-0 flex-1 truncate text-xs font-medium">
              {t('V2.Empty.QuickReviewTitle')}
            </span>
            <kbd
              data-slot="empty-quick-card-kbd"
              className="shrink-0 rounded-sm border border-border bg-background px-[5px] py-px font-mono text-2xs text-muted-foreground"
            >
              ⌥⇧D
            </kbd>
          </span>
          <span data-slot="empty-quick-card-desc" className="pl-5 text-2xs leading-[1.35] text-muted-foreground">
            {t('V2.Empty.QuickReviewDesc')}
          </span>
        </button>
        <button
          type="button"
          data-slot="empty-quick-card"
          className="flex cursor-pointer flex-col gap-1 rounded-md border border-border bg-card/85 px-3 py-2.5 text-left font-sans text-foreground transition-[border-color,background-color] duration-140 hover:bg-muted"
          onClick={() => fireAction('openTerminal')}
        >
          <span data-slot="empty-quick-card-head" className="flex w-full items-center gap-1.5">
            <span data-slot="empty-quick-card-icon" className="inline-flex text-muted-foreground [&_svg]:size-[13px]">
              <Terminal size={13} />
            </span>
            <span data-slot="empty-quick-card-title" className="min-w-0 flex-1 truncate text-xs font-medium">
              {t('V2.Empty.QuickTerminalTitle')}
            </span>
            <kbd
              data-slot="empty-quick-card-kbd"
              className="shrink-0 rounded-sm border border-border bg-background px-[5px] py-px font-mono text-2xs text-muted-foreground"
            >
              ⌃`
            </kbd>
          </span>
          <span data-slot="empty-quick-card-desc" className="pl-5 text-2xs leading-[1.35] text-muted-foreground">
            {t('V2.Empty.QuickTerminalDesc')}
          </span>
        </button>
      </div>
    </div>
  );
}

export interface EmptyStateProps {
  /** 宿主自定义的底部引导插槽（例如桌面端 Getting Started 快捷卡） */
  onboardingSlot?: ReactNode;
}

function relativeTimeShort(iso: string, t: (key: string, ...args: unknown[]) => string): string {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return t('V2.SessionHistory.MinutesAgo', Math.max(mins, 1));
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('V2.SessionHistory.HoursAgo', hours);
  return t('V2.SessionHistory.DaysAgo', Math.floor(hours / 24));
}

/**
 * VS Code 空态直出最近 3 条对话：无框轻量列表，免去跑顶栏开抽屉的鼠标折返。
 */
function VsCodeRecentSessions() {
  const { t } = useI18n();
  const { workspaceRoot } = useUIHost();
  const requestedRef = useRef(false);
  const {
    historySessions,
    historyRequestId,
    pinnedSessionIds,
    beginHistoryRefresh,
    setSessionHistoryOpen,
  } = useStore(
    (s) => ({
      historySessions: s.historySessions,
      historyRequestId: s.historyRequestId,
      pinnedSessionIds: s.pinnedSessionIds,
      beginHistoryRefresh: s.beginHistoryRefresh,
      setSessionHistoryOpen: s.setSessionHistoryOpen,
    }),
    shallow,
  );

  useEffect(() => {
    if (requestedRef.current || !workspaceRoot || historySessions.length > 0 || historyRequestId) {
      return;
    }
    requestedRef.current = true;
    const requestId = beginHistoryRefresh();
    postMessage({ type: 'listHistory', offset: 0, limit: HISTORY_PAGE_SIZE, requestId });
  }, [workspaceRoot, historySessions.length, historyRequestId, beginHistoryRefresh]);

  const pinnedSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds]);
  const recents = useMemo(() => {
    if (historySessions.length === 0) return [];
    const pinned = historySessions.filter((s) => pinnedSet.has(s.id));
    const rest = historySessions.filter((s) => !pinnedSet.has(s.id));
    return [...pinned, ...rest].slice(0, 3);
  }, [historySessions, pinnedSet]);

  if (recents.length === 0) return null;

  const openAllHistory = () => {
    const requestId = beginHistoryRefresh();
    setSessionHistoryOpen(true);
    postMessage({ type: 'listHistory', offset: 0, limit: HISTORY_PAGE_SIZE, requestId });
  };

  return (
    <div
      data-slot="empty-recents"
      className="mt-6 flex w-full max-w-[340px] flex-col gap-0.5 text-left animate-rise-in"
    >
      <div className="mb-1 flex items-center justify-between px-2 text-xs font-semibold text-muted-foreground">
        <span>{t('V2.SessionHistory.RecentHeading')}</span>
        <button
          type="button"
          data-slot="empty-view-all-history"
          className="cursor-pointer rounded-md border-0 bg-transparent px-1 py-0.5 font-sans text-xs font-medium text-primary transition-colors duration-120 hover:bg-primary/10"
          onClick={openAllHistory}
        >
          {t('V2.SessionHistory.ViewAllCount', { count: historySessions.length })}
        </button>
      </div>
      {recents.map((session) => {
        const isPinned = pinnedSet.has(session.id);
        return (
          <button
            key={session.id}
            type="button"
            data-slot="empty-recent-item"
            className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left font-sans transition-colors duration-100 hover:bg-muted/70"
            onClick={() => postMessage({ type: 'loadHistory', sessionId: session.id })}
          >
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">
              {isPinned ? '📌 ' : ''}
              {session.title || session.id}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {relativeTimeShort(session.updatedAt, t)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({ onboardingSlot }: EmptyStateProps = {}) {
  const { t } = useI18n();
  const host = useUIHost();
  const desktopWorkspaceState = useStore((s) => s.desktopWorkspaceState);
  const userName = host.userName;
  const root = desktopWorkspaceState?.workspaceRoot || host.workspaceRoot;
  const rootLabel = root ? abbrevHome(root, host.homeDir) : '';
  const resolvedOnboardingSlot =
    onboardingSlot !== undefined
      ? onboardingSlot
      : host.hostType === 'desktop'
        ? <DesktopGettingStarted />
        : <VsCodeRecentSessions />;

  return (
    <div
      id="empty-state"
      data-slot="empty-state"
      className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-8"
    >
      <AsciiOcean />
      <div data-slot="empty-content" className="relative z-[1] flex w-full flex-col items-center">
        <div
          data-slot="empty-logo"
          className="mb-3 flex size-[72px] items-center justify-center text-foreground animate-rise-in [&_svg]:block [&_svg]:size-full"
        >
          <BrandIcon size={72} />
        </div>
        <div
          id="empty-hi"
          data-slot="empty-greeting"
          className="mb-[3px] text-[16px] font-semibold animate-rise-in [animation-delay:70ms]"
        >
          {t(greetingKey(new Date().getHours()))}{userName ? `，${userName}` : ''}
        </div>
        <div
          data-slot="empty-subtitle"
          className="mb-[22px] text-sm text-muted-foreground animate-rise-in [animation-delay:140ms]"
        >
          {t('V2.Empty.AskAnything')}{rootLabel ? ` · ${rootLabel}` : ''}
        </div>
        <div
          data-slot="empty-drop-hint"
          className="mt-3.5 text-center text-xs text-muted-foreground animate-rise-in [animation-delay:550ms] [&_kbd]:rounded-[3px] [&_kbd]:border [&_kbd]:border-border [&_kbd]:px-1 [&_kbd]:font-mono [&_kbd]:text-xs"
        >
          {t('V2.Empty.DropHintBefore')}<kbd>Shift</kbd>{t('V2.Empty.DropHintAfter')}
        </div>

        {resolvedOnboardingSlot}
      </div>
    </div>
  );
}
