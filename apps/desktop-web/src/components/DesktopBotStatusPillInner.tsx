/** Connection and execution status for the native desktop host. */
import { useCallback, useId, useState, useSyncExternalStore } from 'react';
import { CircleAlert, Cloud, LoaderCircle, Monitor, RefreshCw } from 'lucide-react';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { Button } from '@vcoder/ui/components/button';
import { Alert, AlertDescription, AlertTitle } from '@vcoder/ui/components/alert';
import { Field, FieldGroup, FieldLabel } from '@vcoder/ui/components/field';
import { Input } from '@vcoder/ui/components/input';
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@vcoder/ui/components/popover';
import { Separator } from '@vcoder/ui/components/separator';
import { cn } from '@vcoder/ui/lib/utils';
import { useStore } from '@vcoder/ui/store/useStore';
import { getRustDesktopController, type RustDesktopHostController } from '../rustDesktopBridge.ts';

export default function DesktopBotStatusPillLoaded() {
  const controller = getRustDesktopController();
  if (!controller) return null;
  return <DesktopBotStatusPillInner controller={controller} />;
}

function DesktopBotStatusPillInner({ controller }: { controller: RustDesktopHostController }) {
  const { language } = useI18n();
  const zh = language.startsWith('zh');
  const id = useId();
  const snap = useSyncExternalStore(
    useCallback((cb) => controller.subscribe(cb), [controller]),
    useCallback(() => controller.getSnapshot(), [controller]),
  );
  const [open, setOpen] = useState(false);
  const [draftUrl, setDraftUrl] = useState(snap.cloud.config.serverUrl);
  const [draftToken, setDraftToken] = useState(snap.cloud.config.authToken);
  const [pendingAction, setPendingAction] = useState<'bot' | 'vm' | 'connection' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [saved, setSaved] = useState(false);

  const connection = snap.cloud.connectionStatus;
  const configured = Boolean(snap.cloud.config.serverUrl);
  const cloudConnected = connection === 'connected';
  const selectedRunner = snap.cloud.config.selectedRunnerId;
  const localWorkspace = snap.localBot?.workspace_root.split(/[\\/]/).filter(Boolean).pop();
  const runner = snap.cloud.runners.find((item) => item.runner_id === selectedRunner);
  const isLocal = Boolean(snap.localBot && selectedRunner === snap.localBot.runner_id);
  const botOn = snap.localBot?.bot_enabled ?? false;
  const runnerReady = isLocal ? botOn && snap.localBot!.connected_to_cloud : Boolean(runner);
  const cloudLabel = !configured
    ? (zh ? '待配置' : 'Not configured')
    : cloudConnected
    ? (zh ? '已连接' : 'Connected')
    : connection === 'connecting'
      ? (zh ? '连接中' : 'Connecting')
      : connection === 'reconnecting'
        ? (zh ? '正在重连' : 'Reconnecting')
        : (zh ? '未连接' : 'Disconnected');
  const runnerLabel = !selectedRunner
    ? (zh ? '未选择' : 'Not selected')
    : isLocal && !botOn
      ? (zh ? '已暂停' : 'Paused')
      : runnerReady
        ? (zh ? '就绪' : 'Ready')
        : (zh ? '离线' : 'Offline');
  const statusLabel = !configured
    ? (zh ? '配置远程连接' : 'Connect to cloud')
    : !cloudConnected
    ? (connection === 'disconnected' ? (zh ? '云端未连接' : 'Cloud offline') : cloudLabel)
    : !selectedRunner
      ? (zh ? '选择执行环境' : 'Choose runner')
      : isLocal && !botOn
        ? (zh ? '本地 Bot 已暂停' : 'Local Bot paused')
        : runnerReady
          ? (isLocal ? (zh ? '本机就绪' : 'Local ready') : (zh ? '远程就绪' : 'Remote ready'))
          : (zh ? '执行环境离线' : 'Runner offline');
  const ready = cloudConnected && runnerReady;
  const working = connection === 'connecting' || connection === 'reconnecting';
  const StatusIcon = working ? LoaderCircle : isLocal ? Monitor : Cloud;
  const manageLabel = zh ? '连接与执行环境' : 'Connection & execution';
  const error = actionError || (configured && !cloudConnected ? snap.cloud.lastError : null);

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setDraftUrl(snap.cloud.config.serverUrl);
      setDraftToken(snap.cloud.config.authToken);
      setActionError(null);
      setUrlInvalid(false);
      setSaved(false);
    }
    setOpen(next);
  };

  const applyConnection = async (serverUrl: string, authToken: string) => {
    const state = useStore.getState();
    const changingConnection = serverUrl !== snap.cloud.config.serverUrl || authToken !== snap.cloud.config.authToken;
    const running = state.isLoading || state.sessionStatus === 'active'
      || [...state.sessionStates.values()].some((session) => session.sessionStatus === 'active');
    if (changingConnection && running) {
      setSaved(false);
      setActionError(zh ? '请先停止或完成正在运行的任务，再切换服务或账号。' : 'Stop or finish running tasks before switching servers or accounts.');
      return;
    }
    setPendingAction('connection');
    setActionError(null);
    setSaved(false);
    try {
      await controller.updateCloudConnection({ serverUrl, authToken });
      const config = controller.getSnapshot().cloud.config;
      setDraftUrl(config.serverUrl);
      setDraftToken(config.authToken);
      setSaved(true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : (zh ? '连接设置保存失败，请重试。' : 'Could not save connection settings. Please retry.'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleSaveCloud = (event: React.FormEvent) => {
    event.preventDefault();
    if (pendingAction) return;
    const serverUrl = draftUrl.trim();
    try {
      const url = new URL(serverUrl);
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) throw new Error('protocol');
    } catch {
      setUrlInvalid(true);
      setActionError(zh ? '请输入有效的 HTTP(S) 或 WS(S) 服务地址。' : 'Enter a valid HTTP(S) or WS(S) server URL.');
      return;
    }
    setUrlInvalid(false);
    void applyConnection(serverUrl, draftToken.trim());
  };

  const runAction = async (action: 'bot' | 'vm') => {
    setPendingAction(action);
    setActionError(null);
    try {
      if (action === 'bot') await controller.toggleLocalBot();
      else await controller.cloud.provisionCloudSandbox({ forceNew: false });
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : (zh ? '操作失败，请重试。' : 'Action failed. Please try again.'));
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={<Button variant={ready ? 'success-subtle' : 'secondary'} size="sm" />}
        data-testid="desktop-bot-status-pill"
        aria-label={`${manageLabel}: ${statusLabel}`}
        title={`${manageLabel}: ${statusLabel}`}
      >
        <StatusIcon data-icon="inline-start" className={cn(working && 'motion-safe:animate-spin')} />
        <span className="max-w-36 truncate @max-[520px]/desktop-stage:hidden" aria-live="polite">{statusLabel}</span>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-90 max-w-[calc(100vw-16px)] max-h-[var(--available-height)] overflow-x-hidden overflow-y-auto p-4">
        <PopoverHeader>
          <PopoverTitle>{manageLabel}</PopoverTitle>
          <PopoverDescription>{configured
            ? (zh ? '连接远程 Agent 服务，选择任务运行的位置。' : 'Connect to your remote Agent service and choose where tasks run.')
            : (zh ? '填写远程 Agent 服务地址后即可开始对话。本地文件与终端仍可使用。' : 'Enter your remote Agent service URL to start chatting. Local files and terminal remain available.')}</PopoverDescription>
        </PopoverHeader>
        <dl className="m-0 flex flex-col gap-2 text-xs" aria-live="polite">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">{zh ? '云端连接' : 'Cloud connection'}</dt>
            <dd className={cn('m-0', cloudConnected ? 'text-success' : 'text-muted-foreground')}>{cloudLabel}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">{zh ? '执行环境' : 'Execution target'}</dt>
            <dd className={cn('m-0', runnerReady ? 'text-success' : 'text-muted-foreground')}>{runnerLabel}</dd>
          </div>
        </dl>
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{zh ? '需要处理' : 'Needs attention'}</AlertTitle>
            <AlertDescription className="min-w-0 [overflow-wrap:anywhere]">{error}</AlertDescription>
          </Alert>
        )}
        {configured && !cloudConnected && (
          <Button variant="outline" size="sm" disabled={pendingAction !== null} onClick={() => { setActionError(null); controller.cloud.connect(); }}>
            <RefreshCw data-icon="inline-start" />
            {zh ? '立即重连' : 'Reconnect now'}
          </Button>
        )}
        <Separator />
        <FieldGroup className="gap-3">
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor={`${id}-runner`}>{zh ? '运行位置' : 'Run tasks on'}</FieldLabel>
              {snap.cloud.auth.sandboxPoolReady && (
                <Button variant="ghost" size="xs" disabled={pendingAction !== null || !cloudConnected} onClick={() => void runAction('vm')}>
                  {pendingAction === 'vm' ? (zh ? '创建中…' : 'Creating…') : (zh ? '+ 云端 VM' : '+ Cloud VM')}
                </Button>
              )}
            </div>
            <select
              id={`${id}-runner`}
              value={selectedRunner}
              disabled={pendingAction !== null}
              onChange={(event) => controller.cloud.selectRunner(event.target.value)}
              className="h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {!selectedRunner && <option value="" disabled>{zh ? '选择执行环境' : 'Choose a runner'}</option>}
              {selectedRunner && !isLocal && !runner && <option value={selectedRunner}>{selectedRunner} ({zh ? '离线' : 'Offline'})</option>}
              {snap.localBot && <option value={snap.localBot.runner_id}>{zh ? '本机' : 'This computer'}{localWorkspace ? ` · ${localWorkspace}` : ''}</option>}
              {snap.cloud.runners.filter((item) => item.runner_id !== snap.localBot?.runner_id).map((item) => (
                <option key={item.runner_id} value={item.runner_id}>{item.hostname || item.runner_id}{item.workspace_root ? ` · ${item.workspace_root.split(/[\\/]/).filter(Boolean).pop() || item.workspace_root}` : ''}</option>
              ))}
            </select>
          </Field>
        </FieldGroup>
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium">{zh ? '本地 Bot' : 'Local Bot'}</span>
            <span className="text-xs text-muted-foreground">{zh ? '应用运行期间，允许任务在本机执行。' : 'Allow tasks to run on this computer while the app is running.'}</span>
          </div>
          <Button variant={botOn ? 'secondary' : 'outline'} size="xs" disabled={pendingAction !== null || !snap.localBot} aria-pressed={botOn} onClick={() => void runAction('bot')}>
            {pendingAction === 'bot' ? (zh ? '更新中…' : 'Updating…') : botOn ? (zh ? '暂停' : 'Pause') : (zh ? '启用' : 'Enable')}
          </Button>
        </div>
        <Separator />
        <form onSubmit={handleSaveCloud} className="flex flex-col gap-3">
          <FieldGroup className="gap-3">
            <Field data-invalid={urlInvalid || undefined} data-disabled={pendingAction === 'connection' || undefined}>
              <FieldLabel htmlFor={`${id}-url`}>{zh ? '云端服务地址' : 'Cloud server URL'}</FieldLabel>
              <Input id={`${id}-url`} value={draftUrl} onChange={(event) => { setDraftUrl(event.target.value); setUrlInvalid(false); setSaved(false); }} disabled={pendingAction === 'connection'} aria-invalid={urlInvalid} placeholder="https://agent.example.com" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </Field>
            <Field data-disabled={pendingAction === 'connection' || undefined}>
              <FieldLabel htmlFor={`${id}-token`}>{zh ? '访问令牌（可选）' : 'Access token (optional)'}</FieldLabel>
              <Input id={`${id}-token`} type="password" value={draftToken} onChange={(event) => { setDraftToken(event.target.value); setSaved(false); }} disabled={pendingAction === 'connection'} autoComplete="off" />
            </Field>
          </FieldGroup>
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-xs text-muted-foreground" title={snap.cloud.auth.displayName || snap.cloud.auth.userId || undefined}>
              {snap.cloud.auth.displayName || snap.cloud.auth.userId}
            </span>
            {(snap.cloud.auth.ssoEnabled || snap.cloud.auth.devLoginEnabled) && !snap.cloud.config.authToken ? (
              <Button variant="ghost" size="xs" disabled={pendingAction !== null} onClick={() => void controller.startDesktopSso(draftUrl)}>{zh ? 'SSO 登录' : 'SSO sign in'}</Button>
            ) : snap.cloud.config.authToken ? (
              <Button variant="ghost" size="xs" disabled={pendingAction !== null} onClick={() => void applyConnection(snap.cloud.config.serverUrl, '')}>{zh ? '退出账号' : 'Sign out'}</Button>
            ) : null}
          </div>
          {saved && <p role="status" className="m-0 text-xs text-muted-foreground">{zh ? '已保存，连接状态见上方。' : 'Saved. Connection status is shown above.'}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>{zh ? '关闭' : 'Close'}</Button>
            <Button type="submit" size="sm" disabled={pendingAction !== null}>{pendingAction === 'connection' ? (zh ? '保存中…' : 'Saving…') : (zh ? '应用设置' : 'Apply settings')}</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
