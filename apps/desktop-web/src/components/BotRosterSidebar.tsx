import { useMemo, useState } from 'react';
import {
  Bell,
  Blocks,
  Check,
  Cloud,
  Copy,
  Crown,
  FolderOpen,
  Inbox,
  LogIn,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PlugZap,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { Button } from '@vcoder/ui/components/button';
import { cn } from '@vcoder/ui/lib/utils';
import type { CloudBotSnapshot, ConnectionStatus } from '../cloudBotBridge.ts';
import type { BotSummary, MachineStatusInfo } from '../botClient.ts';

export interface BotRosterSidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  bots: BotSummary[];
  activeBot: BotSummary | null;
  pendingCount: number;
  machineInfo: MachineStatusInfo | null;
  connectionStatus: ConnectionStatus;
  serverUrl: string;
  authToken: string;
  authState?: CloudBotSnapshot['auth'];
  desktopMode?: boolean;
  lastError: string | null;
  isBotUnread: (bot: BotSummary) => boolean;
  onSelectBot: (botId: string) => void;
  onOpenBotDetail: (botId: string) => void;
  onOpenNewBot: () => void;
  onOpenPendingInbox: () => void;
  onWakeMachine: () => Promise<void>;
  onSaveConnection: (serverUrl: string, authToken: string) => Promise<void>;
  onLoginWithSso?: (serverUrl?: string) => Promise<void>;
  onOpenCommandPalette: () => void;
  onOpenLocalFolder: () => void;
  onShowEcosystem: () => void;
  onOpenPlatformSettings?: () => void;
}

function getBotStatusBadge(bot: BotSummary, unread: boolean): {
  label: string;
  tone: 'warning' | 'running' | 'unread' | 'idle';
} {
  if (bot.has_pending || bot.turn_status === 'awaiting_approval' || bot.turn_status === 'awaiting_question') {
    return { label: '待审批', tone: 'warning' };
  }
  if (bot.turn_status === 'running') {
    return { label: '工作中', tone: 'running' };
  }
  if (unread) {
    return { label: '有进展', tone: 'unread' };
  }
  return { label: '待命', tone: 'idle' };
}

export function BotRosterSidebar({
  collapsed,
  onToggleCollapse,
  bots,
  activeBot,
  pendingCount,
  machineInfo,
  connectionStatus,
  serverUrl,
  authToken,
  authState,
  desktopMode = false,
  lastError,
  isBotUnread,
  onSelectBot,
  onOpenBotDetail,
  onOpenNewBot,
  onOpenPendingInbox,
  onWakeMachine,
  onSaveConnection,
  onLoginWithSso,
  onOpenCommandPalette,
  onOpenLocalFolder,
  onShowEcosystem,
  onOpenPlatformSettings,
}: BotRosterSidebarProps) {
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [connOpen, setConnOpen] = useState(false);
  const defaultDraftToken = authToken || (authState?.authRequired === false ? 'local:local-user' : '');
  const [draftUrl, setDraftUrl] = useState(serverUrl || 'http://127.0.0.1:8787');
  const [draftToken, setDraftToken] = useState(defaultDraftToken);
  const [connBusy, setConnBusy] = useState(false);
  const [ssoBusy, setSsoBusy] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [wakeBusy, setWakeBusy] = useState(false);
  const [connErr, setConnErr] = useState<string | null>(null);
  const canLoginWithSso = Boolean(
    onLoginWithSso && (authState?.ssoEnabled || authState?.devLoginEnabled),
  );
  const ssoButtonLabel = authState?.devLoginEnabled
    ? '一键开发登录'
    : `${authState?.providerName || 'SSO'} 登录`;

  const filteredBots = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        b.role.toLowerCase().includes(q) ||
        (b.preview ?? '').toLowerCase().includes(q),
    );
  }, [bots, query]);

  const primaryBot = useMemo(
    () => filteredBots.find((b) => b.is_primary) ?? null,
    [filteredBots],
  );
  const specialistBots = useMemo(
    () => filteredBots.filter((b) => !b.is_primary),
    [filteredBots],
  );

  const connected = connectionStatus === 'connected';
  const machineStatus = machineInfo?.machine?.status;
  const machineSleeping = connected && machineStatus === 'stopped';
  const machineReady = connected && machineStatus === 'ready';

  const openConnPanel = () => {
    setDraftUrl(serverUrl || 'http://127.0.0.1:8787');
    setDraftToken(authToken || (authState?.authRequired === false ? 'local:local-user' : ''));
    setConnErr(null);
    setConnOpen((prev) => !prev);
  };

  const handleSsoLogin = async () => {
    if (!onLoginWithSso) return;
    setSsoBusy(true);
    setConnErr(null);
    try {
      await onLoginWithSso(draftUrl.trim() || serverUrl);
    } catch (err) {
      setConnErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSsoBusy(false);
    }
  };

  const handleCopyToken = async () => {
    if (!authToken || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(authToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleSaveConn = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = draftUrl.trim();
    if (!trimmedUrl) {
      setConnErr('请填写云端 bot-controld 地址');
      return;
    }
    setConnBusy(true);
    setConnErr(null);
    try {
      await onSaveConnection(trimmedUrl, draftToken.trim());
      setConnOpen(false);
    } catch (err) {
      setConnErr(err instanceof Error ? err.message : String(err));
    } finally {
      setConnBusy(false);
    }
  };

  const handleWake = async () => {
    setWakeBusy(true);
    try {
      await onWakeMachine();
    } finally {
      setWakeBusy(false);
    }
  };

  if (collapsed) {
    return (
      <aside
        data-slot="bot-roster-rail"
        className="flex h-full w-13 shrink-0 flex-col items-center justify-between border-r border-border bg-sidebar py-2.5 text-sidebar-foreground select-none"
      >
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
            title="展开同事花名册 (⌘B)"
            aria-label="展开同事花名册"
          >
            <PanelLeftOpen className="size-4" />
          </button>

          <button
            type="button"
            onClick={onOpenPendingInbox}
            className={cn(
              'relative inline-flex size-9 items-center justify-center rounded-xl border transition-colors',
              pendingCount > 0
                ? 'border-warning/40 bg-warning-subtle text-warning-subtle-foreground'
                : 'border-transparent text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground',
            )}
            title={`待我处理收件箱 (${pendingCount})`}
            aria-label="打开待我处理收件箱"
          >
            <Inbox className="size-4" />
            {pendingCount > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-2xs font-bold text-white">
                {pendingCount}
              </span>
            )}
          </button>

          <div className="my-0.5 h-px w-6 bg-sidebar-border" />

          <div className="flex max-h-[58vh] flex-col items-center gap-1.5 overflow-y-auto">
            {bots.map((bot) => {
              const selected = activeBot?.bot_id === bot.bot_id;
              const unread = isBotUnread(bot);
              const badge = getBotStatusBadge(bot, unread);
              return (
                <button
                  key={bot.bot_id}
                  type="button"
                  onClick={() => onSelectBot(bot.bot_id)}
                  className={cn(
                    'relative inline-flex size-9 items-center justify-center rounded-xl text-base transition-colors',
                    selected
                      ? 'bg-sidebar-accent ring-1 ring-primary/40'
                      : 'hover:bg-sidebar-accent/70',
                  )}
                  title={`${bot.name} · ${badge.label}`}
                >
                  <span>{bot.avatar || '🤖'}</span>
                  {badge.tone !== 'idle' && (
                    <span
                      className={cn(
                        'absolute right-0.5 bottom-0.5 size-2 rounded-full ring-2 ring-sidebar',
                        badge.tone === 'warning' && 'bg-warning',
                        badge.tone === 'running' && 'bg-emerald-500 animate-pulse',
                        badge.tone === 'unread' && 'bg-primary',
                      )}
                    />
                  )}
                </button>
              );
            })}
          </div>

          {connected && (
            <button
              type="button"
              onClick={onOpenNewBot}
              className="inline-flex size-8 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground hover:border-primary/50 hover:text-foreground"
              title="添加 AI 同事"
              aria-label="添加 AI 同事"
            >
              <Plus className="size-4" />
            </button>
          )}
        </div>

        <div className="flex flex-col items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              onToggleCollapse();
              setConnOpen(true);
            }}
            className={cn(
              'inline-flex size-8 items-center justify-center rounded-lg',
              !connected
                ? 'text-warning hover:bg-sidebar-accent'
                : machineSleeping
                  ? 'text-indigo-400 hover:bg-sidebar-accent'
                  : 'text-emerald-500 hover:bg-sidebar-accent',
            )}
            title={
              !connected
                ? '云端未连接'
                : machineSleeping
                  ? '持久云电脑休眠中'
                  : '持久云电脑就绪'
            }
          >
            {machineSleeping ? <Moon className="size-4" /> : <Cloud className="size-4" />}
          </button>
        </div>
      </aside>
    );
  }

  const renderBotCard = (bot: BotSummary, featured = false) => {
    const selected = activeBot?.bot_id === bot.bot_id;
    const unread = isBotUnread(bot);
    const badge = getBotStatusBadge(bot, unread);
    const subtitle = bot.preview?.trim() || bot.role || 'AI 同事';

    return (
      <div
        key={bot.bot_id}
        className={cn(
          'group relative flex items-center gap-2.5 rounded-xl border px-2.5 py-2 transition-colors',
          featured
            ? selected
              ? 'border-primary/35 bg-sidebar-accent text-sidebar-accent-foreground shadow-2xs'
              : 'border-sidebar-border/80 bg-card/60 hover:bg-sidebar-accent/70'
            : selected
              ? 'border-transparent bg-sidebar-accent text-sidebar-accent-foreground'
              : 'border-transparent hover:bg-sidebar-accent/60',
        )}
      >
        <button
          type="button"
          onClick={() => onSelectBot(bot.bot_id)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-base">
            {bot.avatar || '🤖'}
            {bot.is_primary && (
              <Crown className="absolute -top-1.5 -right-1.5 size-3 text-amber-500" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground">{bot.name}</span>
              {badge.tone === 'warning' && (
                <span className="shrink-0 rounded-full bg-warning-subtle px-1.5 py-0.2 text-2xs font-medium text-warning-subtle-foreground">
                  {badge.label}
                </span>
              )}
              {badge.tone === 'running' && (
                <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.2 text-2xs font-medium text-emerald-500">
                  {badge.label}
                </span>
              )}
              {badge.tone === 'unread' && (
                <span className="size-2 shrink-0 rounded-full bg-primary" title="有新进展" />
              )}
            </div>
            <p className="m-0 truncate text-xs text-muted-foreground">{subtitle}</p>
          </div>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelectBot(bot.bot_id);
            onOpenBotDetail(bot.bot_id);
          }}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100"
          title="岗位设定、记忆与巡检"
          aria-label={`${bot.name} 设定`}
        >
          <SlidersHorizontal className="size-3.5" />
        </button>
      </div>
    );
  };

  return (
    <aside
      data-slot="bot-roster-sidebar"
      data-testid="bot-roster-sidebar"
      className="flex h-full w-66 shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground select-none"
    >
      {/* Top Brand + Actions */}
      <div className="flex h-13 shrink-0 items-center justify-between border-b border-sidebar-border px-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-6 items-center justify-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
            V
          </span>
          <div className="leading-tight">
            <div className="text-sm font-semibold text-foreground">VBot</div>
            <div className="text-2xs text-muted-foreground">持久 AI 同事工作台</div>
          </div>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setFilterOpen((v) => !v)}
            className={cn(
              'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground',
              filterOpen && 'bg-sidebar-accent text-foreground',
            )}
            title="筛选同事"
          >
            <Search className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenNewBot}
            disabled={!connected}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground disabled:opacity-40"
            title={connected ? '添加 AI 同事' : '请先连接云端控制面'}
          >
            <Plus className="size-4" />
          </button>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            title="收起侧栏 (⌘B)"
          >
            <PanelLeftClose className="size-3.5" />
          </button>
        </div>
      </div>

      {filterOpen && (
        <div className="border-b border-sidebar-border px-3 py-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索同事姓名、职责或进展…"
            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            autoFocus
          />
        </div>
      )}

      {/* Global Pending Inbox Banner */}
      <div className="px-2.5 pt-2.5">
        <button
          type="button"
          onClick={onOpenPendingInbox}
          data-testid="open-pending-inbox-btn"
          className={cn(
            'flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors',
            pendingCount > 0
              ? 'border-warning/40 bg-warning-subtle text-warning-subtle-foreground hover:brightness-98'
              : 'border-sidebar-border bg-background/60 text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground',
          )}
        >
          <span className="flex items-center gap-2 text-xs font-medium">
            {pendingCount > 0 ? <Bell className="size-3.5 text-warning" /> : <Inbox className="size-3.5" />}
            <span>待我处理收件箱</span>
          </span>
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-xs font-semibold',
              pendingCount > 0
                ? 'bg-warning text-white'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {pendingCount}
          </span>
        </button>
      </div>

      {/* Bot Roster Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-2.5 py-3">
        {!connected ? (
          <div className="rounded-xl border border-dashed border-border bg-background/50 p-3.5 text-xs">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
              <PlugZap className="size-3.5 text-warning" />
              <span>尚未连接云端控制面</span>
            </div>
            <p className="mb-2.5 text-muted-foreground">
              连接 <code className="font-mono">bot-controld</code> 后将自动为你分配持久云电脑与首席总助。
            </p>
            {lastError && (
              <p className="mb-2 rounded bg-destructive/10 px-2 py-1 text-2xs text-destructive">
                {lastError}
              </p>
            )}
            <div className="flex flex-col gap-1.5">
              {canLoginWithSso && (
                <Button
                  size="sm"
                  variant="default"
                  className="w-full gap-1.5"
                  disabled={ssoBusy}
                  onClick={() => void handleSsoLogin()}
                >
                  <LogIn className="size-3.5" />
                  <span>{ssoBusy ? '正在发起登录…' : ssoButtonLabel}</span>
                </Button>
              )}
              <Button
                size="sm"
                variant={canLoginWithSso ? 'outline' : 'default'}
                className="w-full"
                onClick={openConnPanel}
              >
                配置云端连接
              </Button>
            </div>
          </div>
        ) : (
          <>
            {primaryBot && (
              <section className="space-y-1">
                <div className="px-1 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                  首席总助（Pinned）
                </div>
                {renderBotCard(primaryBot, true)}
              </section>
            )}

            <section className="space-y-1">
              <div className="flex items-center justify-between px-1">
                <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                  专职同事 ({specialistBots.length})
                </span>
                <button
                  type="button"
                  onClick={onOpenNewBot}
                  className="text-2xs text-primary hover:underline"
                >
                  + 添加同事
                </button>
              </div>
              {specialistBots.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenNewBot}
                  className="flex w-full flex-col items-center gap-1 rounded-xl border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
                >
                  <span>按职责雇佣研发、PR 审查或值班哨兵</span>
                  <span className="font-medium text-primary">从岗位模板一键添加 →</span>
                </button>
              ) : (
                <div className="space-y-1">
                  {specialistBots.map((bot) => renderBotCard(bot, false))}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* Persistent Cloud Machine + Connection Footer */}
      <div className="border-t border-sidebar-border bg-sidebar p-2.5 space-y-2">
        {connOpen && (
          <form
            onSubmit={handleSaveConn}
            className="space-y-2 rounded-xl border border-border bg-popover p-2.5 text-xs shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="font-medium text-popover-foreground">云端控制面连接</span>
              {authToken && (
                <button
                  type="button"
                  onClick={() => void handleCopyToken()}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-muted hover:text-foreground"
                  title="复制当前访问令牌供桌面或 CLI 使用"
                >
                  {copiedToken ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
                  <span>{copiedToken ? '已复制' : '复制令牌'}</span>
                </button>
              )}
            </div>
            <input
              type="text"
              value={draftUrl}
              onChange={(e) => setDraftUrl(e.target.value)}
              placeholder="http://127.0.0.1:8787"
              className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
            />
            <input
              type="password"
              value={draftToken}
              onChange={(e) => setDraftToken(e.target.value)}
              placeholder={
                authState?.authRequired
                  ? '粘贴 JWT 访问令牌，或使用下方一键登录'
                  : '访问令牌（无鉴权模式可填 local:local-user）'
              }
              autoComplete="off"
              className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
            />
            {connErr && <div className="text-2xs text-destructive">{connErr}</div>}
            <div className="flex items-center justify-between gap-1.5">
              {canLoginWithSso ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={ssoBusy || connBusy}
                  onClick={() => void handleSsoLogin()}
                >
                  {ssoBusy ? '登录中…' : ssoButtonLabel}
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="ghost" onClick={() => setConnOpen(false)}>
                  取消
                </Button>
                <Button type="submit" size="sm" variant="default" disabled={connBusy}>
                  {connBusy ? '连接中…' : '保存并连接'}
                </Button>
              </div>
            </div>
          </form>
        )}

        <div className="flex items-center justify-between gap-1.5 rounded-xl border border-sidebar-border bg-background/60 px-2.5 py-2 text-xs">
          <button
            type="button"
            onClick={openConnPanel}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            title="点击配置云端控制面连接"
          >
            {machineSleeping ? (
              <Moon className="size-3.5 shrink-0 text-indigo-400" />
            ) : (
              <Cloud
                className={cn(
                  'size-3.5 shrink-0',
                  !connected
                    ? 'text-warning'
                    : machineReady
                      ? 'text-emerald-500'
                      : 'text-muted-foreground',
                )}
              />
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-foreground">
                {!connected
                  ? connectionStatus === 'connecting' || connectionStatus === 'reconnecting'
                    ? '正在连接云端…'
                    : '云端未连接'
                  : machineSleeping
                    ? '持久云电脑 · 已休眠'
                    : machineReady
                      ? '持久云电脑 · 运行中'
                      : machineInfo?.pool_enabled
                        ? '持久云电脑 · 按需就绪'
                        : '云端已连接（本机 Runner）'}
              </div>
              <div className="truncate font-mono text-2xs text-muted-foreground">
                {machineInfo?.machine?.workspace_dir || serverUrl || '点击配置连接'}
              </div>
            </div>
          </button>

          {machineSleeping && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={wakeBusy}
              onClick={handleWake}
            >
              {wakeBusy ? '唤醒…' : '唤醒'}
            </Button>
          )}
        </div>

        {/* Compact Local Workbench Utilities */}
        <div className="flex items-center justify-between px-0.5 text-muted-foreground">
          <div className="flex items-center gap-1">
            {desktopMode && (
              <button
                type="button"
                onClick={onOpenLocalFolder}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-2xs hover:bg-sidebar-accent hover:text-foreground"
                title="切换本机绑定的工作目录"
              >
                <FolderOpen className="size-3" />
                <span>本机目录</span>
              </button>
            )}
            <button
              type="button"
              onClick={onShowEcosystem}
              disabled={!connected}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-2xs hover:bg-sidebar-accent hover:text-foreground disabled:opacity-40"
              title="管理当前同事的外部应用连接与技能库"
            >
              <Blocks className="size-3" />
              <span>应用/技能</span>
            </button>
            {onOpenPlatformSettings && (
              <button
                type="button"
                onClick={onOpenPlatformSettings}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-2xs hover:bg-sidebar-accent hover:text-foreground"
                title="自定义模型 (BYOK) 与平台管理"
              >
                <SlidersHorizontal className="size-3" />
                <span>模型/管理</span>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="rounded-md px-1.5 py-1 font-mono text-2xs hover:bg-sidebar-accent hover:text-foreground"
            title="全局命令面板 (⌘K)"
          >
            ⌘K
          </button>
        </div>
      </div>
    </aside>
  );
}
