import { useCallback, useEffect, useState } from 'react';
import { ClipboardPaste, Code2, ExternalLink, KeyRound, Moon, Play, QrCode, RefreshCw } from 'lucide-react';
import { Button } from '@vcoder/ui/components/button';
import { cn } from '@vcoder/ui/lib/utils';
import type { CloudBotBridgeController } from '../cloudBotBridge.ts';
import type {
  BotSummary,
  CatalogAppItem,
  DeviceFlowStatusInfo,
  FeishuScanStatusInfo,
  FeishuStatusInfo,
} from '../botClient.ts';
import { parseMcpPaste } from '../mcpPaste.ts';

interface BotDetailCatalogSectionProps {
  bot: BotSummary;
  controller: CloudBotBridgeController;
  feishuInfo: FeishuStatusInfo | null;
  onReloadGrants: () => Promise<void>;
  onPrefillMcp: (name: string, url: string, token?: string) => void;
  onStatus: (msg: string | null) => void;
  onError: (msg: string | null) => void;
}

export function BotDetailCatalogSection({
  bot,
  controller,
  feishuInfo,
  onReloadGrants,
  onPrefillMcp,
  onStatus,
  onError,
}: BotDetailCatalogSectionProps) {
  const [catalog, setCatalog] = useState<CatalogAppItem[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [endpointInput, setEndpointInput] = useState('');
  const [ghClientId, setGhClientId] = useState('');
  const [deviceStatus, setDeviceStatus] = useState<DeviceFlowStatusInfo | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteRaw, setPasteRaw] = useState('');
  const [scanStatus, setScanStatus] = useState<FeishuScanStatusInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [coderWorkspaces, setCoderWorkspaces] = useState<
    Array<{
      id: string;
      name: string;
      owner_name: string;
      status: string;
      runner_online: boolean;
      coder_web_ide_url?: string;
    }>
  >([]);
  const [cloudTasks, setCloudTasks] = useState<
    Array<{
      task_id: string;
      title: string;
      workspace_name: string;
      branch_name: string;
      status: string;
      coder_web_ide_url?: string;
      vscode_remote_uri?: string;
      pr_url?: string;
    }>
  >([]);
  const [pairingCmd, setPairingCmd] = useState<string | null>(null);

  const loadCoderState = useCallback(async () => {
    try {
      const wsRes = await controller.callCloudRpc<{
        workspaces: Array<{
          id: string;
          name: string;
          owner_name: string;
          status: string;
          runner_online: boolean;
          coder_web_ide_url?: string;
        }>;
      }>('coder.workspaces.list', { bot_id: bot.bot_id });
      setCoderWorkspaces(Array.isArray(wsRes?.workspaces) ? wsRes.workspaces : []);
    } catch {
      setCoderWorkspaces([]);
    }
    try {
      const tkRes = await controller.callCloudRpc<{
        tasks: Array<{
          task_id: string;
          title: string;
          workspace_name: string;
          branch_name: string;
          status: string;
          coder_web_ide_url?: string;
          vscode_remote_uri?: string;
          pr_url?: string;
        }>;
      }>('vcoder.tasks.list', {});
      setCloudTasks(Array.isArray(tkRes?.tasks) ? tkRes.tasks : []);
    } catch {
      setCloudTasks([]);
    }
  }, [bot.bot_id, controller]);

  const loadCatalog = useCallback(async () => {
    try {
      const res = await controller.callCloudRpc<{ apps: CatalogAppItem[] }>(
        'apps.catalog.list',
        {},
      );
      setCatalog(Array.isArray(res?.apps) ? res.apps : []);
    } catch {
      // non-fatal
    }
  }, [controller]);

  useEffect(() => {
    void loadCatalog();
    void loadCoderState();
  }, [loadCatalog, loadCoderState]);

  // Poll GitHub Device Flow while pending
  useEffect(() => {
    if (deviceStatus?.state !== 'pending') return;
    const t = setInterval(() => {
      void controller
        .callCloudRpc<DeviceFlowStatusInfo>('apps.device.status', { slug: 'github' })
        .then(async (st) => {
          setDeviceStatus(st);
          if (st.state === 'done') {
            onStatus('GitHub 设备码登录成功，已自动加密保存凭据');
            await loadCatalog();
            await onReloadGrants();
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [controller, deviceStatus?.state, loadCatalog, onReloadGrants, onStatus]);

  // Poll Feishu QR Scan while pending
  useEffect(() => {
    if (scanStatus?.status !== 'pending') return;
    const t = setInterval(() => {
      void controller
        .callCloudRpc<FeishuScanStatusInfo>('channel.feishu.scan.status', {})
        .then(async (st) => {
          setScanStatus(st);
          if (st.status === 'connected') {
            onStatus(`飞书扫码创建成功（App ID: ${st.app_id ?? ''}）`);
            await onReloadGrants();
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [controller, onReloadGrants, onStatus, scanStatus?.status]);

  const activeCat = catalog.find((c) => c.slug === selectedSlug) ?? null;

  return (
    <div className="space-y-4">
      {/* 8-App Built-in Catalog */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="m-0 text-xs font-semibold text-foreground">
            平台预置外部应用目录 ({catalog.length})
          </h3>
          <button
            type="button"
            onClick={() => setPasteOpen((p) => !p)}
            className="inline-flex items-center gap-1 text-2xs text-primary hover:underline"
          >
            <ClipboardPaste className="size-3" />
            粘贴 JSON 一键填表
          </button>
        </div>

        {pasteOpen && (
          <div className="space-y-1.5 rounded-xl border border-primary/30 bg-primary/5 p-2.5">
            <textarea
              value={pasteRaw}
              onChange={(e) => setPasteRaw(e.target.value)}
              rows={3}
              placeholder='粘贴 Claude Desktop / Cursor 的 {"mcpServers": {...}} 或单个远程 HTTP MCP 地址…'
              className="w-full rounded-md border border-border bg-background p-2 font-mono text-2xs"
            />
            <div className="flex justify-end gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  const res = parseMcpPaste(pasteRaw);
                  if (res.error) {
                    onError(res.error);
                    return;
                  }
                  if (res.items.length > 0) {
                    const first = res.items[0];
                    const authHdr =
                      first.headers.Authorization || first.headers.authorization || '';
                    const bearer = authHdr.replace(/^Bearer\s+/i, '');
                    onPrefillMcp(first.name, first.url, bearer || undefined);
                    onStatus(
                      `已自动填入 ${first.name} (${first.url})${
                        res.skipped.length > 0 ? `；跳过：${res.skipped.join('；')}` : ''
                      }`,
                    );
                    setPasteOpen(false);
                    setPasteRaw('');
                  } else if (res.skipped.length > 0) {
                    onError(res.skipped.join('；'));
                  }
                }}
              >
                解析并填入下方表单
              </Button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          {catalog.map((app) => {
            const isSel = selectedSlug === app.slug;
            return (
              <button
                key={app.slug}
                type="button"
                onClick={() => {
                  setSelectedSlug(isSel ? null : app.slug);
                  setEndpointInput(app.endpoint_url || '');
                  setTokenInput('');
                }}
                className={cn(
                  'flex flex-col items-start rounded-xl border p-2 text-left transition-colors',
                  isSel
                    ? 'border-primary bg-primary/10'
                    : 'border-border bg-background hover:bg-muted/40',
                )}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="truncate text-xs font-medium text-foreground">{app.title}</span>
                  <span
                    className={cn(
                      'shrink-0 rounded px-1.5 py-0.2 text-2xs',
                      app.connected
                        ? 'bg-emerald-500/15 text-emerald-500'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {app.connected ? '已连接' : '连接'}
                  </span>
                </div>
                <span className="mt-0.5 line-clamp-1 text-2xs text-muted-foreground">
                  {app.description}
                </span>
              </button>
            );
          })}
        </div>

        {activeCat && (
          <div className="space-y-2 rounded-xl border border-primary/35 bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">
                快速连接 {activeCat.title}（自动授权给 {bot.name}）
              </span>
              <span className="font-mono text-2xs text-muted-foreground">{activeCat.slug}</span>
            </div>
            <input
              type="text"
              value={endpointInput}
              onChange={(e) => setEndpointInput(e.target.value)}
              placeholder="服务端地址"
              className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
            />
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder={activeCat.token_hint || '填入访问令牌 / API Key（AES-256-GCM 加密）'}
              className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
            />
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                {activeCat.slug === 'github' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      onError(null);
                      try {
                        const st = await controller.callCloudRpc<DeviceFlowStatusInfo>(
                          'apps.device.start',
                          { ...(ghClientId.trim() ? { client_id: ghClientId.trim() } : {}) },
                        );
                        setDeviceStatus(st);
                      } catch (e) {
                        onError(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <KeyRound className="mr-1 size-3" />
                    GitHub 设备码登录
                  </Button>
                )}
                {activeCat.auth_type === 'oauth' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      onError(null);
                      try {
                        const res = await controller.callCloudRpc<{ authorize_url: string }>(
                          'apps.oauth.start',
                          { slug: activeCat.slug, return_origin: window.location.origin },
                        );
                        if (res?.authorize_url) {
                          window.open(res.authorize_url, '_blank', 'noopener,noreferrer');
                        }
                      } catch (e) {
                        onError(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <ExternalLink className="mr-1 size-3" />
                    OAuth 网页授权
                  </Button>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  onError(null);
                  try {
                    await controller.callCloudRpc('apps.catalog.connect', {
                      slug: activeCat.slug,
                      token: tokenInput.trim(),
                      endpoint_url: endpointInput.trim(),
                      bot_id: bot.bot_id,
                    });
                    setTokenInput('');
                    setSelectedSlug(null);
                    onStatus(`已连接 ${activeCat.title} 并授权给 ${bot.name}`);
                    await loadCatalog();
                    await onReloadGrants();
                  } catch (e) {
                    onError(e instanceof Error ? e.message : String(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                保存并授权
              </Button>
            </div>

            {activeCat.slug === 'github' && (
              <input
                type="text"
                value={ghClientId}
                onChange={(e) => setGhClientId(e.target.value)}
                placeholder="可选：自建 GitHub OAuth App Client ID（用于设备码登录）"
                className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-2xs"
              />
            )}

            {deviceStatus?.state === 'pending' && (
              <div className="rounded-lg border border-primary/40 bg-primary/10 p-2 text-2xs">
                请在浏览器打开{' '}
                <a
                  href={deviceStatus.verification_uri}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono underline"
                >
                  {deviceStatus.verification_uri}
                </a>{' '}
                并输入一次性设备码：
                <strong className="ml-1 font-mono text-xs">{deviceStatus.user_code}</strong>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Feishu QR-Code One-Click Registration & Away Mode */}
      <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/20 p-2.5">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              onError(null);
              try {
                const st = await controller.callCloudRpc<FeishuScanStatusInfo>(
                  'channel.feishu.scan.start',
                  {},
                );
                setScanStatus(st);
              } catch (e) {
                onError(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <QrCode className="mr-1 size-3.5" />
            飞书扫码一键建应用
          </Button>
          {scanStatus?.status === 'pending' && scanStatus.qr_url && (
            <a
              href={scanStatus.qr_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-2xs text-primary underline"
            >
              打开飞书扫码页 <ExternalLink className="size-2.5" />
            </a>
          )}
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const nextAway = !feishuInfo?.away;
              await controller.callCloudRpc('channel.feishu.set_away', { away: nextAway });
              onStatus(
                nextAway
                  ? '已开启外出模式（审批与进展同步推送飞书；回到桌面发消息自动关闭）'
                  : '已关闭飞书外出模式',
              );
              await onReloadGrants();
            } catch (e) {
              onError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
          className={cn(
            'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-2xs font-medium transition-colors',
            feishuInfo?.away
              ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-500'
              : 'border-border bg-background text-muted-foreground hover:text-foreground',
          )}
          title="离开电脑时开启，回到桌面发消息自动复位"
        >
          <Moon className="size-3" />
          {feishuInfo?.away ? '外出模式 · 已开启' : '外出模式 · 关闭'}
        </button>
      </section>

      {/* K8s Coder Persistent Workspaces & VCoder Cloud Tasks */}
      {catalog.some((c) => c.slug === 'coder' && c.connected) && (
        <section className="space-y-2 rounded-xl border border-border bg-muted/15 p-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Code2 className="size-3.5 text-primary" />
              K8s Coder 常驻工作区 & VCoder Cloud 研发任务
            </span>
            <button
              type="button"
              onClick={() => void loadCoderState()}
              className="inline-flex items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="size-3" />
              刷新
            </button>
          </div>

          {coderWorkspaces.length === 0 ? (
            <p className="m-0 text-2xs text-muted-foreground">
              已连接个人 Coder 令牌；将此连接授权给当前同事后即可查看并按需唤醒你的常驻 Coder 工作区。
            </p>
          ) : (
            <div className="space-y-1.5">
              {coderWorkspaces.map((ws) => (
                <div
                  key={ws.id || ws.name}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-2xs"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-foreground">
                      {ws.owner_name}/{ws.name}
                    </span>
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.2',
                        ws.status === 'running'
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : 'bg-amber-500/15 text-amber-500',
                      )}
                    >
                      {ws.status}
                    </span>
                    {ws.runner_online && (
                      <span className="rounded bg-primary/15 px-1.5 py-0.2 text-primary">
                        Runner 在线
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        onError(null);
                        try {
                          const res = await controller.callCloudRpc<{
                            woke_from_sleep: boolean;
                            pairing_command?: string;
                          }>('coder.workspaces.wake', {
                            bot_id: bot.bot_id,
                            workspace_owner: ws.owner_name,
                            workspace_name: ws.name,
                          });
                          if (res?.pairing_command) {
                            setPairingCmd(res.pairing_command);
                          }
                          onStatus(
                            res?.woke_from_sleep
                              ? `已唤醒 Coder 工作区 ${ws.name}`
                              : `Coder 工作区 ${ws.name} 已处于运行态`,
                          );
                          await loadCoderState();
                        } catch (e) {
                          onError(e instanceof Error ? e.message : String(e));
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 hover:bg-muted"
                    >
                      <Play className="size-2.5" />
                      唤醒 / 配对命令
                    </button>
                    {ws.coder_web_ide_url && (
                      <a
                        href={ws.coder_web_ide_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-primary hover:underline"
                      >
                        Web IDE <ExternalLink className="size-2.5" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {pairingCmd && (
            <div className="space-y-1 rounded-lg border border-primary/30 bg-primary/5 p-2">
              <div className="text-2xs font-medium text-foreground">
                首次在 Coder 终端执行一次写入连接凭据（此后由模板 coder_script 自动拉起）：
              </div>
              <pre className="m-0 overflow-x-auto rounded bg-background p-1.5 font-mono text-2xs">
                {pairingCmd}
              </pre>
            </div>
          )}

          {cloudTasks.length > 0 && (
            <div className="space-y-1 pt-1">
              <div className="text-2xs font-medium text-muted-foreground">
                最近 VCoder Cloud 独立 Worktree 研发任务
              </div>
              {cloudTasks.slice(0, 5).map((tk) => (
                <div
                  key={tk.task_id}
                  className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-2xs"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-foreground">{tk.title}</span>
                    <span className="ml-1.5 font-mono text-muted-foreground">
                      ({tk.workspace_name} · {tk.status})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {tk.coder_web_ide_url && (
                      <a
                        href={tk.coder_web_ide_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-primary hover:underline"
                      >
                        Web IDE 接手 <ExternalLink className="size-2.5" />
                      </a>
                    )}
                    {tk.vscode_remote_uri && (
                      <a
                        href={tk.vscode_remote_uri}
                        className="inline-flex items-center gap-0.5 text-primary hover:underline"
                      >
                        VS Code
                      </a>
                    )}
                    {tk.pr_url && (
                      <a
                        href={tk.pr_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-emerald-500 hover:underline"
                      >
                        查看 PR <ExternalLink className="size-2.5" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
