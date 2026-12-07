/**
 * DesktopChatStage —— 桌面端专属中央工作区舞台（组件级复用 @vcoder/ui，告别插件端单栏整页照搬）。
 *
 * 与 VSCode 插件端 ChatView 的核心区别：
 * 1. 顶部以会话标题与真实工作区上下文为主，集中提供命令和面板入口。
 * 2. 按需组合 @vcoder/ui 的核心领域组件（MessageStream / Composer / PermissionCard / TodoWidget 等），
 *    剔除插件端冗余的侧滑历史 Drawer 与全屏遮罩 FileViewerPanel。
 * 3. 当右侧 Changes 审查抽屉已展开时，自动隐藏输入框上方重复的 PendingChangesBar。
 */
import { useState } from 'react';
import { Lock, ShieldAlert, X } from 'lucide-react';
import {
  EmptyState,
  DesktopGettingStarted,
  MessageStream,
  PermissionCard,
  approvalIdentityKey,
  Composer,
  PendingChangesBar,
  CompactSuggestion,
  ErrorLine,
  ErrorToasts,
  MgmtPanel,
  SubagentSubView,
  TeamsPanel,
  UsagePanel,
  useChatStageController,
} from '@vcoder/ui/index';
import { cn } from '@vcoder/ui/lib/utils';
import type { BotSummary } from '../botClient.ts';
import type { InspectorTab } from './DesktopInspector';
import { DesktopStageHeader } from './DesktopStageHeader';

const HIGH_ENTROPY_SECRET_RE =
  /\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})\b/;

export interface DesktopChatStageProps {
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  activeInspectorTab: InspectorTab | null;
  terminalOpen?: boolean;
  onToggleInspectorTab: (tab: InspectorTab) => void;
  onOpenCommandPalette: () => void;
  activeBot?: BotSummary | null;
  bots?: BotSummary[];
  botDetailOpen?: boolean;
  onToggleBotDetail?: () => void;
  onOpenVaultIntegrations?: () => void;
  onOpenTakeover?: () => void;
  onHandoffToBot?: (toBotId: string) => void;
  pendingCount?: number;
  onOpenPendingInbox?: () => void;
  desktopMode?: boolean;
  onOpenPlatformSettings?: () => void;
}

export function DesktopChatStage({
  sidebarCollapsed,
  onExpandSidebar,
  activeInspectorTab,
  terminalOpen,
  onToggleInspectorTab,
  onOpenCommandPalette,
  activeBot,
  bots,
  botDetailOpen,
  onToggleBotDetail,
  onOpenVaultIntegrations,
  onOpenTakeover,
  onHandoffToBot,
  pendingCount,
  onOpenPendingInbox,
  desktopMode = false,
  onOpenPlatformSettings,
}: DesktopChatStageProps) {
  const [secretPasteWarn, setSecretPasteWarn] = useState(false);
  const {
    messages,
    subagentRuns,
    error,
    mgmtOpen,
    teamsOpen,
    usageOpen,
    mgmtTab,
    setMgmtOpen,
    setTeamsOpen,
    setUsageOpen,
    childToolCalls,
    visibleApproval,
    subagentViewOpen,
    selectedSubagentId,
    setSelectedSubagentId,
    closeSubagentView,
  } = useChatStageController({ ignoreViewerOnEscape: true });

  return (
    <div
      id="panel"
      data-slot="desktop-stage"
      className="@container/desktop-stage flex h-full w-full min-h-0 min-w-0 flex-col bg-background text-foreground"
    >
      <DesktopStageHeader
        sidebarCollapsed={sidebarCollapsed}
        onExpandSidebar={onExpandSidebar}
        activeInspectorTab={activeInspectorTab}
        terminalOpen={terminalOpen}
        onToggleInspectorTab={onToggleInspectorTab}
        onOpenCommandPalette={onOpenCommandPalette}
        activeBot={activeBot}
        bots={bots}
        botDetailOpen={botDetailOpen}
        onToggleBotDetail={onToggleBotDetail}
        onOpenTakeover={onOpenTakeover}
        onHandoffToBot={onHandoffToBot}
        pendingCount={pendingCount}
        onOpenPendingInbox={onOpenPendingInbox}
        desktopMode={desktopMode}
        onOpenPlatformSettings={onOpenPlatformSettings}
      />

      {subagentViewOpen && (
        <SubagentSubView
          selectedRunId={selectedSubagentId}
          onSelectRun={setSelectedSubagentId}
          onBack={closeSubagentView}
          childToolCalls={childToolCalls}
        />
      )}

      <div
        data-slot="desktop-stage-body"
        className={cn(
          'relative flex min-h-0 flex-1 flex-col overflow-hidden [&_[data-slot=message-scroller-content]]:mx-auto [&_[data-slot=message-scroller-content]]:w-full [&_[data-slot=message-scroller-content]]:max-w-[940px] [&_[data-slot=message-scroller-viewport]]:px-[clamp(18px,5cqw,48px)] [&_[data-slot=message-scroller-viewport]]:pt-4.5 [&_[data-slot=message-scroller-viewport]]:pb-3',
          subagentViewOpen && 'hidden',
        )}
      >
        {messages.length === 0 ? (
          <EmptyState onboardingSlot={<DesktopGettingStarted />} />
        ) : (
          <MessageStream
            messages={messages}
            subagentRuns={subagentRuns}
            childToolCalls={childToolCalls}
          />
        )}

        <ErrorToasts />

        <div
          data-slot="desktop-stage-dock"
          onPasteCapture={(e) => {
            const pasted = e.clipboardData?.getData('text') ?? '';
            if (HIGH_ENTROPY_SECRET_RE.test(pasted)) {
              e.preventDefault();
              setSecretPasteWarn(true);
            }
          }}
          className="mx-auto flex w-full max-w-[964px] shrink-0 flex-col px-[clamp(6px,calc(5cqw-12px),36px)] [&_#composer]:rounded-[18px] [&_#composer]:shadow-none [&_#composer:focus-within]:shadow-[0_0_0_1px_var(--vc-border)]"
        >
          {secretPasteWarn && (
            <div className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-700 dark:text-amber-300">
              <div className="flex items-center gap-2">
                <ShieldAlert className="size-4 shrink-0" />
                <span>
                  检测到高熵密钥（Token / API Key / JWT）粘贴操作！为防止明文进入聊天记录与模型上下文，已自动拦截，请存入控制面加密凭据库。
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenVaultIntegrations && (
                  <button
                    type="button"
                    onClick={() => {
                      setSecretPasteWarn(false);
                      onOpenVaultIntegrations();
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2.5 py-1 text-2xs font-medium hover:bg-amber-500/30"
                  >
                    <Lock className="size-3" /> 打开连接授权加密保管
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSecretPasteWarn(false)}
                  className="rounded p-0.5 hover:bg-amber-500/20"
                  aria-label="关闭提示"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
          )}

          {error && !error.recoverable && <ErrorLine error={error} />}

          {visibleApproval ? (
            <PermissionCard
              key={approvalIdentityKey(visibleApproval)}
              approval={visibleApproval}
            />
          ) : null}

          {/* 当右侧 Changes 抽屉未打开时才展示底部待审折叠条，避免双处重复 */}
          {activeInspectorTab !== 'changes' && <PendingChangesBar />}
          <CompactSuggestion />
          <Composer />
        </div>
      </div>

      {/* Shared Modals (Settings/Ecosystem, Agent Teams, Token Usage) */}
      <MgmtPanel visible={mgmtOpen} activeTab={mgmtTab} onClose={() => setMgmtOpen(false)} />
      <TeamsPanel visible={teamsOpen} onClose={() => setTeamsOpen(false)} />
      <UsagePanel visible={usageOpen} onClose={() => setUsageOpen(false)} />
    </div>
  );
}
