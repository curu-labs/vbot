import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Brain,
  Clock,
  Copy,
  Crown,
  Download,
  ExternalLink,
  Eye,
  FileText,
  GitPullRequest,
  Lock,
  Package,
  Play,
  Plug,
  Plus,
  Save,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Button } from '@vcoder/ui/components/button';
import { useStore } from '@vcoder/ui/store/useStore';
import { cn } from '@vcoder/ui/lib/utils';
import type { CloudBotBridgeController } from '../cloudBotBridge.ts';
import type {
  BotDeliverable,
  BotGrantViewItem,
  BotMemory,
  BotSchedule,
  BotSummary,
  BotUsageSummary,
  BotWakeup,
  DeliverableContentInfo,
  FeishuStatusInfo,
  MachineStatusInfo,
  RemoteMcpToolItem,
  UpdateBotParams,
  UserFact,
} from '../botClient.ts';
import { BotDetailCatalogSection } from './BotDetailCatalogSection.tsx';
import { BotDetailSkillsSection } from './BotDetailSkillsSection.tsx';

export type BotDetailTab =
  | 'settings'
  | 'skills'
  | 'deliverables'
  | 'integrations'
  | 'memory'
  | 'routines';

interface BotDetailDrawerProps {
  open: boolean;
  bot: BotSummary | null;
  initialTab?: BotDetailTab;
  controller: CloudBotBridgeController;
  machineInfo: MachineStatusInfo | null;
  canDelete: boolean;
  onClose: () => void;
  onUpdateBot: (input: UpdateBotParams) => Promise<BotSummary>;
  onDeleteBot: (botId: string, force?: boolean) => Promise<void>;
}

const AVATAR_OPTIONS = ['👑', '🛠️', '🔍', '📡', '🤖', '⚡', '🧭', '📊'];

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function BotDetailDrawer({
  open,
  bot,
  initialTab = 'settings',
  controller,
  machineInfo,
  canDelete,
  onClose,
  onUpdateBot,
  onDeleteBot,
}: BotDetailDrawerProps) {
  const [tab, setTab] = useState<BotDetailTab>(initialTab);

  // Settings form state
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState('🤖');
  const [isPrimary, setIsPrimary] = useState(false);
  const [model, setModel] = useState('');
  const [runnerId, setRunnerId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [toolsText, setToolsText] = useState('');
  const [requireRulesText, setRequireRulesText] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Memories & User Facts state
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [facts, setFacts] = useState<UserFact[]>([]);
  const [newMemory, setNewMemory] = useState('');
  const [factKey, setFactKey] = useState('');
  const [factVal, setFactVal] = useState('');
  const [memBusy, setMemBusy] = useState(false);

  // Schedules & Wakeups state
  const [schedules, setSchedules] = useState<BotSchedule[]>([]);
  const [wakeups, setWakeups] = useState<BotWakeup[]>([]);
  const [schedName, setSchedName] = useState('');
  const [schedMode, setSchedMode] = useState<'interval' | 'cron'>('interval');
  const [schedInterval, setSchedInterval] = useState('30');
  const [schedCron, setSchedCron] = useState('*/30 * * * *');
  const [schedPrompt, setSchedPrompt] = useState('');
  const [schedBusy, setSchedBusy] = useState(false);

  // M3: App Connections & Per-Bot Grants state
  const [grants, setGrants] = useState<BotGrantViewItem[]>([]);
  const [connKind, setConnKind] = useState<'github' | 'gitea' | 'mcp_http'>('github');
  const [connName, setConnName] = useState('GitHub');
  const [connUrl, setConnUrl] = useState('https://api.github.com');
  const [connSecret, setConnSecret] = useState('');
  const [connBusy, setConnBusy] = useState(false);
  const [toolsByConn, setToolsByConn] = useState<Record<string, RemoteMcpToolItem[]>>({});

  // M4: Feishu Private Channel & Card Sync state
  const [feishuInfo, setFeishuInfo] = useState<FeishuStatusInfo | null>(null);
  const [feishuAppId, setFeishuAppId] = useState('');
  const [feishuAppSecret, setFeishuAppSecret] = useState('');
  const [feishuBindInstruction, setFeishuBindInstruction] = useState<string | null>(null);

  // M5 + M6: Deliverables, Per-Bot Token Budget, Upload, Preview & Share Code state
  const [deliverables, setDeliverables] = useState<BotDeliverable[]>([]);
  const [usageSummary, setUsageSummary] = useState<BotUsageSummary | null>(null);
  const [dailyLimitInput, setDailyLimitInput] = useState('0');
  const [budgetBusy, setBudgetBusy] = useState(false);
  const [previewDeliv, setPreviewDeliv] = useState<DeliverableContentInfo | null>(null);
  const [shareCode, setShareCode] = useState('');
  const [uploadBusy, setUploadBusy] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!bot) return;
    setName(bot.name);
    setAvatar(bot.avatar || '🤖');
    setIsPrimary(bot.is_primary);
    setModel(bot.model || '');
    setRunnerId(bot.runner_id || '');
    setInstructions(bot.instructions || '');
    setToolsText((bot.tools_allowlist ?? []).join(', '));
    setRequireRulesText((bot.require_rules ?? []).join('\n'));
    setStatusMsg(null);
    setErrMsg(null);
  }, [bot]);

  const loadMemoriesAndFacts = useCallback(async () => {
    if (!bot) return;
    try {
      const [memRes, factRes] = await Promise.all([
        controller.callCloudRpc<{ memories: BotMemory[] }>('bot.memories.list', {
          bot_id: bot.bot_id,
        }),
        controller.callCloudRpc<{ facts: UserFact[] }>('user.facts.list', {}),
      ]);
      setMemories(Array.isArray(memRes?.memories) ? memRes.memories : []);
      setFacts(Array.isArray(factRes?.facts) ? factRes.facts : []);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  }, [bot, controller]);

  const loadSchedules = useCallback(async () => {
    if (!bot) return;
    try {
      const res = await controller.callCloudRpc<{
        schedules: BotSchedule[];
        wakeups: BotWakeup[];
      }>('bot.schedules.list', { bot_id: bot.bot_id });
      setSchedules(Array.isArray(res?.schedules) ? res.schedules : []);
      setWakeups(Array.isArray(res?.wakeups) ? res.wakeups : []);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  }, [bot, controller]);

  const loadGrants = useCallback(async () => {
    if (!bot) return;
    try {
      const [res, fsRes] = await Promise.all([
        controller.callCloudRpc<{ grants: BotGrantViewItem[] }>('bot.grants.list', {
          bot_id: bot.bot_id,
        }),
        controller.callCloudRpc<FeishuStatusInfo>('channel.feishu.status', {}),
      ]);
      setGrants(Array.isArray(res?.grants) ? res.grants : []);
      if (fsRes) {
        setFeishuInfo(fsRes);
        if (fsRes.app_id) setFeishuAppId(fsRes.app_id);
      }
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  }, [bot, controller]);

  const loadDeliverablesAndUsage = useCallback(async () => {
    if (!bot) return;
    try {
      const [delivRes, usageRes, shareRes] = await Promise.all([
        controller.callCloudRpc<{ deliverables: BotDeliverable[] }>('bot.deliverables.list', {
          bot_id: bot.bot_id,
        }),
        controller.callCloudRpc<BotUsageSummary>('bot.usage.get', {
          bot_id: bot.bot_id,
        }),
        controller
          .callCloudRpc<{ code: string }>('bot.share.get', { bot_id: bot.bot_id })
          .catch(() => ({ code: '' })),
      ]);
      setDeliverables(Array.isArray(delivRes?.deliverables) ? delivRes.deliverables : []);
      if (usageRes) {
        setUsageSummary(usageRes);
        setDailyLimitInput(String(usageRes.daily_token_limit ?? 0));
      }
      setShareCode(shareRes?.code ?? '');
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  }, [bot, controller]);

  useEffect(() => {
    if (!open || !bot) return;
    if (tab === 'deliverables') void loadDeliverablesAndUsage();
    if (tab === 'integrations') void loadGrants();
    if (tab === 'memory') void loadMemoriesAndFacts();
    if (tab === 'routines') void loadSchedules();
  }, [open, bot, tab, loadDeliverablesAndUsage, loadGrants, loadMemoriesAndFacts, loadSchedules]);

  if (!open || !bot) return null;

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const toolsAllowlist = toolsText
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const requireRules = requireRulesText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      await onUpdateBot({
        bot_id: bot.bot_id,
        name: name.trim(),
        avatar,
        is_primary: isPrimary,
        model: model.trim(),
        runner_id: runnerId || undefined,
        instructions,
        tools_allowlist: toolsAllowlist,
        require_rules: requireRules,
      });
      setStatusMsg('岗位设定已保存');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteBot = async () => {
    if (!window.confirm(`确定解散同事「${bot.name}」及其专属会话记录吗？`)) return;
    setErrMsg(null);
    try {
      await onDeleteBot(bot.bot_id, false);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('force=true') || msg.includes('currently working')) {
        if (window.confirm(`「${bot.name}」当前正在执行任务，是否强制中止并解散？`)) {
          await onDeleteBot(bot.bot_id, true);
          onClose();
        }
      } else {
        setErrMsg(msg);
      }
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemory.trim()) return;
    setMemBusy(true);
    setErrMsg(null);
    try {
      await controller.callCloudRpc('bot.memories.save', {
        bot_id: bot.bot_id,
        content: newMemory.trim(),
      });
      setNewMemory('');
      await loadMemoriesAndFacts();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setMemBusy(false);
    }
  };

  const handleDeleteMemory = async (memoryId: string) => {
    setErrMsg(null);
    try {
      await controller.callCloudRpc('bot.memories.delete', {
        bot_id: bot.bot_id,
        memory_id: memoryId,
      });
      await loadMemoriesAndFacts();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveFact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factKey.trim() || !factVal.trim()) return;
    setMemBusy(true);
    setErrMsg(null);
    try {
      await controller.callCloudRpc('user.facts.set', {
        key: factKey.trim(),
        value: factVal.trim(),
      });
      setFactKey('');
      setFactVal('');
      await loadMemoriesAndFacts();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setMemBusy(false);
    }
  };

  const handleDeleteFact = async (key: string) => {
    setErrMsg(null);
    try {
      await controller.callCloudRpc('user.facts.set', { key, value: '' });
      await loadMemoriesAndFacts();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedPrompt.trim()) {
      setErrMsg('请填写巡检或定时任务指令');
      return;
    }
    setSchedBusy(true);
    setErrMsg(null);
    try {
      const payload: Record<string, unknown> = {
        bot_id: bot.bot_id,
        name: schedName.trim() || '例行巡检',
        prompt: schedPrompt.trim(),
        enabled: true,
      };
      if (schedMode === 'cron') {
        payload.cron_expr = schedCron.trim();
      } else {
        payload.interval_minutes = Math.max(3, Number.parseInt(schedInterval, 10) || 30);
      }
      await controller.callCloudRpc('bot.schedules.save', payload);
      setSchedName('');
      setSchedPrompt('');
      await loadSchedules();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSchedBusy(false);
    }
  };

  const handleToggleSchedule = async (sc: BotSchedule) => {
    setErrMsg(null);
    try {
      await controller.callCloudRpc('bot.schedules.save', {
        schedule_id: sc.schedule_id,
        bot_id: bot.bot_id,
        name: sc.name,
        cron_expr: sc.cron_expr,
        interval_minutes: sc.interval_minutes,
        once_at_ms: sc.once_at_ms,
        prompt: sc.prompt,
        enabled: !sc.enabled,
      });
      await loadSchedules();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteSchedule = async (scheduleId: string) => {
    setErrMsg(null);
    try {
      await controller.callCloudRpc('bot.schedules.delete', {
        bot_id: bot.bot_id,
        schedule_id: scheduleId,
      });
      await loadSchedules();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelWakeup = async (wakeupId: string) => {
    setErrMsg(null);
    try {
      await controller.callCloudRpc('bot.wakeups.cancel', {
        bot_id: bot.bot_id,
        wakeup_id: wakeupId,
      });
      await loadSchedules();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connUrl.trim()) {
      setErrMsg('请填写连接服务地址');
      return;
    }
    setConnBusy(true);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const created = await controller.callCloudRpc<{ connection_id: string }>(
        'ecosystem.connections.save',
        {
          name: connName.trim() || connKind,
          kind: connKind,
          endpoint_url: connUrl.trim(),
          ...(connSecret.trim() ? { secret: connSecret.trim() } : {}),
        },
      );
      if (created?.connection_id) {
        await controller.callCloudRpc('bot.grants.save', {
          bot_id: bot.bot_id,
          connection_id: created.connection_id,
          enabled: true,
        });
      }
      setConnSecret('');
      setStatusMsg('凭据已加密保存并授权给当前同事');
      await loadGrants();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setConnBusy(false);
    }
  };

  const handleToggleGrant = async (g: BotGrantViewItem) => {
    setErrMsg(null);
    try {
      await controller.callCloudRpc('bot.grants.save', {
        bot_id: bot.bot_id,
        connection_id: g.connection.connection_id,
        enabled: !g.enabled,
        tool_perms: g.tool_perms ?? {},
      });
      await loadGrants();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteConnection = async (connId: string, connTitle: string) => {
    if (!window.confirm(`确定删除加密连接「${connTitle}」吗？`)) return;
    setErrMsg(null);
    try {
      await controller.callCloudRpc('ecosystem.connections.delete', { connection_id: connId });
      await loadGrants();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLoadMcpTools = async (connId: string) => {
    setErrMsg(null);
    try {
      const res = await controller.callCloudRpc<{ tools: RemoteMcpToolItem[] }>(
        'ecosystem.connections.tools',
        { connection_id: connId, refresh: true },
      );
      setToolsByConn((prev) => ({
        ...prev,
        [connId]: Array.isArray(res?.tools) ? res.tools : [],
      }));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const memBytes = utf8ByteLength(newMemory);

  return (
    <aside
      data-slot="bot-detail-drawer"
      data-testid="bot-detail-drawer"
      className="flex h-full w-96 shrink-0 flex-col border-l border-border bg-card text-card-foreground"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-lg">
            {bot.avatar || '🤖'}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="m-0 truncate text-sm font-semibold">{bot.name}</h2>
              {bot.is_primary && (
                <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-2xs font-medium text-amber-500">
                  <Crown className="size-2.5" /> 总助
                </span>
              )}
            </div>
            <div className="truncate font-mono text-2xs text-muted-foreground">
              {bot.role} · {bot.runner_id || 'auto:machine'}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="关闭同事档案"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-6 border-b border-border bg-muted/30 px-1 pt-1.5 text-2xs">
        <button
          type="button"
          onClick={() => setTab('settings')}
          className={cn(
            'flex items-center justify-center gap-1 border-b-2 py-2 font-medium transition-colors',
            tab === 'settings'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <SlidersHorizontal className="size-3" />
          <span>设定</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('skills')}
          className={cn(
            'flex items-center justify-center gap-1 border-b-2 py-2 font-medium transition-colors',
            tab === 'skills'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <BookOpen className="size-3" />
          <span>技能</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('deliverables')}
          className={cn(
            'flex items-center justify-center gap-1 border-b-2 py-2 font-medium transition-colors',
            tab === 'deliverables'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <Package className="size-3" />
          <span>产物·账单</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('integrations')}
          className={cn(
            'flex items-center justify-center gap-1 border-b-2 py-2 font-medium transition-colors',
            tab === 'integrations'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <Plug className="size-3" />
          <span>连接</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('memory')}
          className={cn(
            'flex items-center justify-center gap-1 border-b-2 py-2 font-medium transition-colors',
            tab === 'memory'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <Brain className="size-3" />
          <span>记忆</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('routines')}
          className={cn(
            'flex items-center justify-center gap-1 border-b-2 py-2 font-medium transition-colors',
            tab === 'routines'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <Clock className="size-3" />
          <span>巡检</span>
        </button>
      </div>

      {errMsg && (
        <div className="mx-4 mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {errMsg}
        </div>
      )}
      {statusMsg && (
        <div className="mx-4 mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-500">
          {statusMsg}
        </div>
      )}

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-4 text-xs">
        {tab === 'settings' && (
          <form onSubmit={handleSaveSettings} className="space-y-3.5">
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <label className="space-y-1">
                <span className="text-muted-foreground">同事名称</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
                />
              </label>
              <div className="space-y-1">
                <span className="text-muted-foreground">头像</span>
                <div className="flex flex-wrap gap-1">
                  {AVATAR_OPTIONS.slice(0, 4).map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => setAvatar(em)}
                      className={cn(
                        'size-7 rounded-md border text-sm',
                        avatar === em
                          ? 'border-primary bg-primary/15'
                          : 'border-border bg-background',
                      )}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
              <input
                type="checkbox"
                checked={isPrimary}
                onChange={(e) => setIsPrimary(e.target.checked)}
              />
              <span>设为首席总助（置顶并承担统一调度）</span>
            </label>

            <label className="block space-y-1">
              <span className="text-muted-foreground">默认运行位置</span>
              <select
                value={runnerId}
                onChange={(e) => setRunnerId(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
              >
                <option value="auto:machine">
                  ☁️ 持久云电脑（{machineInfo?.machine_id || '保留 /workspace'}）
                </option>
                {machineInfo?.machine && (
                  <option value={machineInfo.machine.sandbox_id}>
                    ☁️ {machineInfo.machine.sandbox_id} ({machineInfo.machine.status})
                  </option>
                )}
                {(machineInfo?.local_runners ?? []).map((r) => (
                  <option key={r.runner_id} value={r.runner_id}>
                    💻 本机 Runner · {r.hostname} ({r.workspace_root})
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-muted-foreground">指定模型（留空使用系统默认）</span>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="例如 claude-sonnet-4-5 / gpt-5"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-muted-foreground">岗位职责说明（System Instructions）</span>
              <textarea
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                rows={5}
                className="w-full rounded-lg border border-border bg-background p-2.5 text-xs leading-relaxed text-foreground"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-muted-foreground">
                工具白名单（逗号分隔，留空允许全部标准工具）
              </span>
              <input
                type="text"
                value={toolsText}
                onChange={(e) => setToolsText(e.target.value)}
                placeholder="Read, Glob, Grep, Bash, WebSearch"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-muted-foreground">
                高危必审正则规则（每行一条，命中后进入待我处理收件箱）
              </span>
              <textarea
                value={requireRulesText}
                onChange={(e) => setRequireRulesText(e.target.value)}
                rows={3}
                placeholder={'git\\s+push\nrm\\s+-rf'}
                className="w-full rounded-lg border border-border bg-background p-2 font-mono text-xs text-foreground"
              />
            </label>

            <div className="flex items-center justify-between pt-2">
              {canDelete ? (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={handleDeleteBot}
                >
                  <Trash2 className="mr-1 size-3.5" />
                  解散同事
                </Button>
              ) : (
                <span className="text-2xs text-muted-foreground">至少保留一位同事</span>
              )}
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    setErrMsg(null);
                    try {
                      const res = await controller.callCloudRpc<{ raw_json: string }>(
                        'bot.spec.export',
                        { bot_id: bot.bot_id, include_memories: true },
                      );
                      const blob = new Blob([res.raw_json], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${bot.name || 'bot'}.botspec.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                      setStatusMsg('已导出声明式岗位包（vcoderbot.grok/1 JSON）');
                    } catch (err) {
                      setErrMsg(err instanceof Error ? err.message : String(err));
                    }
                  }}
                >
                  <Download className="mr-1 size-3.5" />
                  导出岗位包
                </Button>
                <Button type="submit" size="sm" variant="default" disabled={saving}>
                  <Save className="mr-1 size-3.5" />
                  {saving ? '保存中…' : '保存设定'}
                </Button>
              </div>
            </div>
          </form>
        )}

        {tab === 'skills' && (
          <BotDetailSkillsSection
            bot={bot}
            controller={controller}
            onStatus={setStatusMsg}
            onError={setErrMsg}
          />
        )}

        {tab === 'deliverables' && (
          <div className="space-y-5">
            {/* M6: Upload reference files to `/workspace/uploads/` & `XXXX-XXXX` Share Code */}
            <section className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">上传文件到云工作区</div>
                  <div className="text-2xs text-muted-foreground">
                    自动写入 <span className="font-mono">/workspace/uploads/</span>（上限 10 MB）
                  </div>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent">
                  <Upload className="size-3.5 text-primary" />
                  <span>{uploadBusy ? '上传中…' : '选择文件'}</span>
                  <input
                    type="file"
                    disabled={uploadBusy}
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      if (f.size > 10 * 1024 * 1024) {
                        setErrMsg('文件不能超过 10 MB');
                        return;
                      }
                      setUploadBusy(true);
                      setErrMsg(null);
                      try {
                        const buf = await f.arrayBuffer();
                        let binary = '';
                        const bytes = new Uint8Array(buf);
                        for (let i = 0; i < bytes.length; i += 1) {
                          binary += String.fromCharCode(bytes[i]);
                        }
                        const b64 = window.btoa(binary);
                        const res = await controller.callCloudRpc<{ path: string }>(
                          'workspace.upload_file',
                          {
                            bot_id: bot.bot_id,
                            file_name: f.name,
                            content_base64: b64,
                          },
                        );
                        setStatusMsg(`已上传至 /workspace/${res.path}`);
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setUploadBusy(false);
                      }
                    }}
                  />
                </label>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                <div className="flex items-center gap-1.5 text-xs">
                  <Share2 className="size-3.5 text-primary" />
                  <span className="font-medium text-foreground">岗位分享码：</span>
                  {shareCode ? (
                    <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono font-semibold text-primary">
                      {shareCode}
                    </span>
                  ) : (
                    <span className="text-2xs text-muted-foreground">未发布</span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {shareCode && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(shareCode);
                          setStatusMsg(`已复制分享码 ${shareCode}`);
                        }}
                        className="inline-flex items-center gap-0.5 rounded border border-border bg-background px-2 py-0.5 text-2xs hover:bg-accent"
                      >
                        <Copy className="size-2.5" /> 复制
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await controller.callCloudRpc('bot.share.revoke', { bot_id: bot.bot_id });
                          setShareCode('');
                          setStatusMsg('已撤销分享码');
                        }}
                        className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:text-destructive"
                      >
                        撤销
                      </button>
                    </>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      setErrMsg(null);
                      try {
                        const res = await controller.callCloudRpc<{ code: string }>(
                          'bot.share.publish',
                          { bot_id: bot.bot_id },
                        );
                        setShareCode(res.code);
                        setStatusMsg(`已发布岗位分享码：${res.code}`);
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    {shareCode ? '更新快照' : '生成分享码'}
                  </Button>
                </div>
              </div>
            </section>

            {/* G1: First-class Deliverables */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  正式交付物与 PR 成果 ({deliverables.length})
                </h3>
                <span className="text-2xs text-muted-foreground">与底层工具日志分层</span>
              </div>
              {deliverables.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-3 text-center text-muted-foreground">
                  暂无交付物。同事可通过 deliver_file 登记报告/脚本，或通过 swe_propose_pr 自动沉淀 PR 链接。
                </p>
              ) : (
                <div className="space-y-2">
                  {deliverables.map((d) => {
                    const isPR = d.kind === 'pr' || d.target_ref.startsWith('http');
                    return (
                      <div
                        key={d.deliverable_id}
                        className="space-y-1 rounded-xl border border-border bg-background p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                            {isPR ? (
                              <GitPullRequest className="size-3.5 shrink-0 text-primary" />
                            ) : (
                              <FileText className="size-3.5 shrink-0 text-primary" />
                            )}
                            <span className="truncate">{d.name}</span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {d.kind === 'file' && !d.target_ref.startsWith('http') && (
                              <button
                                type="button"
                                onClick={async () => {
                                  setErrMsg(null);
                                  try {
                                    const content =
                                      await controller.callCloudRpc<DeliverableContentInfo>(
                                        'bot.deliverables.content',
                                        { deliverable_id: d.deliverable_id },
                                      );
                                    if (content.inline_safe && content.text !== undefined) {
                                      setPreviewDeliv(content);
                                    } else {
                                      const raw = window.atob(content.content_base64);
                                      const arr = new Uint8Array(raw.length);
                                      for (let i = 0; i < raw.length; i += 1) {
                                        arr[i] = raw.charCodeAt(i);
                                      }
                                      const blob = new Blob([arr], {
                                        type: 'application/octet-stream',
                                      });
                                      const url = URL.createObjectURL(blob);
                                      const a = document.createElement('a');
                                      a.href = url;
                                      a.download = content.name || 'deliverable';
                                      a.click();
                                      URL.revokeObjectURL(url);
                                    }
                                  } catch (err) {
                                    setErrMsg(err instanceof Error ? err.message : String(err));
                                  }
                                }}
                                className="rounded p-1 text-primary hover:bg-muted"
                                title="安全在线预览或下载文件"
                              >
                                <Eye className="size-3" />
                              </button>
                            )}
                            {d.target_ref.startsWith('http') && (
                              <a
                                href={d.target_ref}
                                target="_blank"
                                rel="noreferrer"
                                className="rounded p-1 text-primary hover:bg-muted"
                                title="打开外部链接"
                              >
                                <ExternalLink className="size-3" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                await controller.callCloudRpc('bot.deliverables.delete', {
                                  bot_id: bot.bot_id,
                                  deliverable_id: d.deliverable_id,
                                });
                                await loadDeliverablesAndUsage();
                              }}
                              className="rounded p-1 text-muted-foreground hover:text-destructive"
                              title="移除记录"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        </div>
                        <div className="truncate font-mono text-2xs text-muted-foreground">
                          {d.target_ref}
                        </div>
                        {d.note && <p className="m-0 text-2xs text-foreground/85">{d.note}</p>}
                      </div>
                    );
                  })}
                </div>
              )}
              {previewDeliv && (
                <div className="space-y-1.5 rounded-xl border border-primary/35 bg-muted/30 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-semibold text-foreground">
                      预览：{previewDeliv.name} ({previewDeliv.size} B)
                    </span>
                    <button
                      type="button"
                      onClick={() => setPreviewDeliv(null)}
                      className="text-2xs text-muted-foreground hover:text-foreground"
                    >
                      关闭
                    </button>
                  </div>
                  <pre className="m-0 max-h-56 overflow-auto rounded-lg bg-background p-2.5 font-mono text-2xs whitespace-pre-wrap text-foreground">
                    {previewDeliv.text}
                  </pre>
                </div>
              )}
            </section>

            {/* G3: Per-Bot Token Usage & Daily Circuit Breaker */}
            <section className="space-y-2.5 border-t border-border pt-4">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  单同事 Token 账单与日预算熔断
                </h3>
                {usageSummary?.budget_exceeded && (
                  <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-2xs font-medium text-destructive">
                    已触发熔断
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-border bg-background p-2.5">
                  <div className="text-2xs text-muted-foreground">今日累计消耗 ({usageSummary?.today_turns ?? 0} 轮)</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-foreground">
                    {(usageSummary?.today_total_tokens ?? 0).toLocaleString()} tok
                  </div>
                  <div className="mt-0.5 font-mono text-2xs text-muted-foreground">
                    入 {(usageSummary?.today_input_tokens ?? 0).toLocaleString()} · 出{' '}
                    {(usageSummary?.today_output_tokens ?? 0).toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-background p-2.5">
                  <div className="text-2xs text-muted-foreground">近 7 日累计消耗</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-foreground">
                    {(usageSummary?.total_tokens_7d ?? 0).toLocaleString()} tok
                  </div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">
                    {usageSummary?.daily_token_limit
                      ? `上限 ${usageSummary.daily_token_limit.toLocaleString()}/日`
                      : '当前不限单日额度'}
                  </div>
                </div>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBudgetBusy(true);
                  setErrMsg(null);
                  try {
                    const limitVal = Math.max(0, Number.parseInt(dailyLimitInput, 10) || 0);
                    const updated = await controller.callCloudRpc<BotUsageSummary>(
                      'bot.usage.set_limit',
                      {
                        bot_id: bot.bot_id,
                        daily_token_limit: limitVal,
                      },
                    );
                    setUsageSummary(updated);
                    setStatusMsg(
                      limitVal > 0
                        ? `已设置单日预算熔断上限：${limitVal.toLocaleString()} tokens`
                        : '已解除单日 Token 预算上限',
                    );
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBudgetBusy(false);
                  }
                }}
                className="space-y-2 rounded-xl border border-border bg-muted/20 p-3"
              >
                <label className="block text-2xs text-muted-foreground">
                  每日 Token 预算熔断上限（设为 0 表示不限制，防止后台 Routine 异常空烧配额）
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    step={10000}
                    value={dailyLimitInput}
                    onChange={(e) => setDailyLimitInput(e.target.value)}
                    className="flex-1 rounded-md border border-border bg-background px-2.5 py-1 font-mono text-xs"
                  />
                  <Button type="submit" size="sm" variant="secondary" disabled={budgetBusy}>
                    保存上限
                  </Button>
                </div>
              </form>
            </section>
          </div>
        )}

        {tab === 'memory' && (
          <div className="space-y-5">
            {/* Bot Private Memories */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  专属岗位记忆 ({memories.length}/50)
                </h3>
                <span className="text-2xs text-muted-foreground">仅 {bot.name} 可见</span>
              </div>
              <form onSubmit={handleAddMemory} className="space-y-1.5">
                <textarea
                  value={newMemory}
                  onChange={(e) => setNewMemory(e.target.value)}
                  rows={2}
                  placeholder="记录该岗位的长期经验、仓库约定或排障线索（单条 ≤ 500 字节）…"
                  className="w-full rounded-lg border border-border bg-background p-2 text-xs text-foreground"
                />
                <div className="flex items-center justify-between">
                  <span
                    className={cn(
                      'font-mono text-2xs',
                      memBytes > 500 ? 'text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {memBytes} / 500 bytes
                  </span>
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    disabled={memBusy || !newMemory.trim() || memBytes > 500}
                  >
                    <Plus className="mr-1 size-3" />
                    写入记忆
                  </Button>
                </div>
              </form>

              <div className="space-y-1.5">
                {memories.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-3 text-center text-muted-foreground">
                    暂无专属记忆，同事也可在工作中调用 memory_save 自主沉淀。
                  </p>
                ) : (
                  memories.map((m) => (
                    <div
                      key={m.memory_id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background p-2.5"
                    >
                      <p className="m-0 whitespace-pre-wrap leading-relaxed text-foreground">
                        {m.content}
                      </p>
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(m.memory_id)}
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                        title="删除该条记忆"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Shared User Facts */}
            <section className="space-y-2 border-t border-border pt-4">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  跨同事共享画像 ({facts.length})
                </h3>
                <span className="text-2xs text-muted-foreground">所有 AI 同事共享</span>
              </div>
              <form onSubmit={handleSaveFact} className="grid grid-cols-[1fr_1.3fr_auto] gap-1.5">
                <input
                  type="text"
                  value={factKey}
                  onChange={(e) => setFactKey(e.target.value)}
                  placeholder="键（如 timezone）"
                  className="rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                />
                <input
                  type="text"
                  value={factVal}
                  onChange={(e) => setFactVal(e.target.value)}
                  placeholder="值（如 Asia/Shanghai）"
                  className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                />
                <Button type="submit" size="sm" variant="secondary" disabled={memBusy}>
                  保存
                </Button>
              </form>

              <div className="space-y-1">
                {facts.map((f) => (
                  <div
                    key={f.key}
                    className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono font-semibold text-foreground">{f.key}</span>
                      <span className="mx-1.5 text-muted-foreground">=</span>
                      <span className="text-muted-foreground">{f.value}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteFact(f.key)}
                      className="shrink-0 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === 'routines' && (
          <div className="space-y-5">
            {/* Active Self-Wakeups */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  挂起中的自唤醒预约 ({wakeups.length}/5)
                </h3>
                <span className="text-2xs text-muted-foreground">wait_for 触发器</span>
              </div>
              {wakeups.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-2.5 text-center text-muted-foreground">
                  当前无挂起的定时器或后台进程退出监听。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {wakeups.map((w) => (
                    <div
                      key={w.wakeup_id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-foreground">
                          {w.event_kind === 'process_exit'
                            ? `监听进程 ${w.target_id || ''}（防休眠保护）`
                            : '定时自唤醒'}
                        </div>
                        <div className="truncate text-2xs text-muted-foreground">
                          {w.note || '无备注'} · 截止 {new Date(w.deadline_ms).toLocaleTimeString()}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handleCancelWakeup(w.wakeup_id)}
                      >
                        取消
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Scheduled Routines */}
            <section className="space-y-2.5 border-t border-border pt-4">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  例行巡检与定时任务 ({schedules.length})
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    const msgs = useStore.getState().messages;
                    const lastUserMsg = [...msgs]
                      .reverse()
                      .find((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim());
                    const seed = lastUserMsg?.content?.trim() ?? '';
                    if (!seed) {
                      setStatusMsg('当前会话暂无历史提问，可先 1-on-1 手动跑通一次再提炼');
                      return;
                    }
                    setSchedName('对话提炼例行任务');
                    setSchedPrompt(
                      `${seed}\n\n（例行执行规则：若检查发现一切正常无新增异常，请调用 no_update 静默收尾不打扰；若有重要变化请简明汇报。）`,
                    );
                    setStatusMsg('已从最近对话提炼草稿！保存后建议先点击「试跑」验证一次。');
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary hover:bg-primary/20"
                >
                  <Sparkles className="size-3" /> 从当前对话提炼
                </button>
              </div>

              <form
                onSubmit={handleCreateSchedule}
                className="space-y-2 rounded-xl border border-border bg-muted/20 p-3"
              >
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={schedName}
                    onChange={(e) => setSchedName(e.target.value)}
                    placeholder="任务名（如 CI 巡检）"
                    className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                  />
                  <select
                    value={schedMode}
                    onChange={(e) => setSchedMode(e.target.value as 'interval' | 'cron')}
                    className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                  >
                    <option value="interval">按分钟间隔 (≥3m)</option>
                    <option value="cron">5 段 Cron 表达式</option>
                  </select>
                </div>

                {schedMode === 'interval' ? (
                  <label className="flex items-center gap-2">
                    <span className="text-muted-foreground">每隔</span>
                    <input
                      type="number"
                      min={3}
                      value={schedInterval}
                      onChange={(e) => setSchedInterval(e.target.value)}
                      className="w-20 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                    />
                    <span className="text-muted-foreground">分钟唤醒一次</span>
                  </label>
                ) : (
                  <input
                    type="text"
                    value={schedCron}
                    onChange={(e) => setSchedCron(e.target.value)}
                    placeholder="*/15 * * * * （最小间隔 3 分钟）"
                    className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                  />
                )}

                <textarea
                  value={schedPrompt}
                  onChange={(e) => setSchedPrompt(e.target.value)}
                  rows={2}
                  placeholder="巡检指令（提示：若无异常，同事会自动调用 no_update 静默结束，不打扰你）"
                  className="w-full rounded-md border border-border bg-background p-2 text-xs"
                />

                <div className="flex justify-end">
                  <Button type="submit" size="sm" variant="default" disabled={schedBusy}>
                    <Plus className="mr-1 size-3.5" />
                    添加例行任务
                  </Button>
                </div>
              </form>

              <div className="space-y-1.5">
                {schedules.map((sc) => (
                  <div
                    key={sc.schedule_id}
                    className="space-y-1 rounded-lg border border-border bg-background p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        <span>{sc.name}</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                          {sc.cron_expr || `每 ${sc.interval_minutes}m`}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            setErrMsg(null);
                            try {
                              await controller.callCloudRpc('bot.schedules.run_now', {
                                bot_id: bot.bot_id,
                                schedule_id: sc.schedule_id,
                              });
                              setStatusMsg(`已触发「${sc.name}」立即试跑（Dry Run），可在主对话查看过程`);
                            } catch (err) {
                              setErrMsg(err instanceof Error ? err.message : String(err));
                            }
                          }}
                          className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary hover:bg-primary/20"
                          title="立即试跑一次（Dry Run）验证无误后再开启周期调度"
                        >
                          <Play className="size-2.5" /> 试跑
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleSchedule(sc)}
                          className={cn(
                            'rounded px-1.5 py-0.5 text-2xs font-medium',
                            sc.enabled
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : 'bg-muted text-muted-foreground',
                          )}
                        >
                          {sc.enabled ? '已启用' : '已暂停'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSchedule(sc.schedule_id)}
                          className="rounded p-1 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    </div>
                    <p className="m-0 line-clamp-2 text-muted-foreground">{sc.prompt}</p>
                    {sc.enabled && sc.next_run_ms > 0 && (
                      <div className="text-2xs text-muted-foreground">
                        下次运行：{new Date(sc.next_run_ms).toLocaleString()}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === 'integrations' && (
          <div className="space-y-5">
            <div className="flex items-start gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-2.5 text-2xs text-emerald-600 dark:text-emerald-400">
              <Lock className="mt-0.5 size-3.5 shrink-0" />
              <span>
                所有 GitHub / Gitea Token 与 MCP 凭据经 AES-256-GCM 加密保存在控制面，
                <strong>零明文进入云电脑或本地终端环境</strong>；SWE 提 PR 与写工具均强制走收件箱审批。
              </span>
            </div>

            <BotDetailCatalogSection
              bot={bot}
              controller={controller}
              feishuInfo={feishuInfo}
              onReloadGrants={loadGrants}
              onPrefillMcp={(n, u, tok) => {
                setConnKind('mcp_http');
                setConnName(n);
                setConnUrl(u);
                if (tok) setConnSecret(tok);
              }}
              onStatus={setStatusMsg}
              onError={setErrMsg}
            />

            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  当前同事授权连接 ({grants.filter((g) => g.enabled).length}/{grants.length})
                </h3>
                <span className="text-2xs text-muted-foreground">按岗位最小授权</span>
              </div>

              {grants.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-3 text-center text-muted-foreground">
                  尚未配置外部连接。在下方添加 GitHub / Gitea 或自定义 Streamable HTTP MCP 即可启用提 PR、PR 评审与外部工具。
                </p>
              ) : (
                <div className="space-y-2">
                  {grants.map((g) => {
                    const c = g.connection;
                    const discovered = toolsByConn[c.connection_id];
                    return (
                      <div
                        key={c.connection_id}
                        className="space-y-2 rounded-xl border border-border bg-background p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-medium text-foreground">
                              <span className="truncate">{c.name}</span>
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs uppercase text-muted-foreground">
                                {c.kind}
                              </span>
                            </div>
                            <div className="truncate font-mono text-2xs text-muted-foreground">
                              {c.endpoint_url}
                              {c.secret_mask ? ` · 凭据 ${c.secret_mask}` : ''}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleToggleGrant(g)}
                              className={cn(
                                'rounded px-2 py-0.5 text-2xs font-medium',
                                g.enabled
                                  ? 'bg-emerald-500/15 text-emerald-500'
                                  : 'bg-muted text-muted-foreground',
                              )}
                            >
                              {g.enabled ? '已授权' : '未授权'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteConnection(c.connection_id, c.name)}
                              className="rounded p-1 text-muted-foreground hover:text-destructive"
                              title="删除连接"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        </div>

                        {c.kind === 'mcp_http' && (
                          <div className="border-t border-border pt-1.5">
                            <button
                              type="button"
                              onClick={() => void handleLoadMcpTools(c.connection_id)}
                              className="text-2xs text-primary hover:underline"
                            >
                              {discovered ? `刷新工具清单 (${discovered.length})` : '探测远端 MCP 工具清单'}
                            </button>
                            {discovered && discovered.length > 0 && (
                              <div className="mt-1.5 space-y-1">
                                {discovered.map((t) => (
                                  <div
                                    key={t.name}
                                    className="flex items-center justify-between rounded bg-muted/40 px-2 py-1 text-2xs"
                                  >
                                    <span className="truncate font-mono text-foreground">{t.name}</span>
                                    <span
                                      className={cn(
                                        'shrink-0 rounded px-1.5 py-0.2',
                                        t.read_only
                                          ? 'bg-emerald-500/15 text-emerald-500'
                                          : 'bg-warning-subtle text-warning-subtle-foreground',
                                      )}
                                    >
                                      {t.read_only ? '只读免审' : '写操作必审'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="space-y-2 border-t border-border pt-4">
              <h3 className="m-0 text-xs font-semibold text-foreground">
                新增代码托管或 Streamable HTTP MCP
              </h3>
              <form
                onSubmit={handleCreateConnection}
                className="space-y-2 rounded-xl border border-border bg-muted/20 p-3"
              >
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={connKind}
                    onChange={(e) => {
                      const next = e.target.value as 'github' | 'gitea' | 'mcp_http';
                      setConnKind(next);
                      if (next === 'github') {
                        setConnName('GitHub');
                        setConnUrl('https://api.github.com');
                      } else if (next === 'gitea') {
                        setConnName('Gitea');
                        setConnUrl('https://git.example.com');
                      } else {
                        setConnName('Custom MCP');
                        setConnUrl('https://mcp.example.com/mcp');
                      }
                    }}
                    className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                  >
                    <option value="github">GitHub (PR / SWE)</option>
                    <option value="gitea">Gitea (PR / SWE)</option>
                    <option value="mcp_http">Streamable HTTP MCP</option>
                  </select>
                  <input
                    type="text"
                    value={connName}
                    onChange={(e) => setConnName(e.target.value)}
                    placeholder="显示名称"
                    className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                  />
                </div>

                <input
                  type="text"
                  value={connUrl}
                  onChange={(e) => setConnUrl(e.target.value)}
                  placeholder="API / MCP 地址（自动拦截内网 SSRF）"
                  className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                />

                <input
                  type="password"
                  value={connSecret}
                  onChange={(e) => setConnSecret(e.target.value)}
                  placeholder="Personal Access Token / Bearer Token（加密入库）"
                  className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                />

                <div className="flex justify-end">
                  <Button type="submit" size="sm" variant="default" disabled={connBusy}>
                    <Plus className="mr-1 size-3.5" />
                    {connBusy ? '加密保存中…' : '保存并授权给该同事'}
                  </Button>
                </div>
              </form>
            </section>

            {/* M4: Feishu Private Entry & Interactive Card Sync */}
            <section className="space-y-2 border-t border-border pt-4">
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-xs font-semibold text-foreground">
                  飞书私聊与审批卡片同步
                </h3>
                <span className="text-2xs text-muted-foreground">
                  {feishuInfo?.bound_open_id ? '🟢 已绑定飞书账号' : '未绑定'}
                </span>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!feishuAppId.trim()) return;
                  setConnBusy(true);
                  setErrMsg(null);
                  try {
                    const saved = await controller.callCloudRpc<FeishuStatusInfo>(
                      'channel.feishu.configure',
                      {
                        app_id: feishuAppId.trim(),
                        ...(feishuAppSecret.trim() ? { app_secret: feishuAppSecret.trim() } : {}),
                      },
                    );
                    setFeishuInfo(saved);
                    setFeishuAppSecret('');
                    setStatusMsg('飞书自建应用配置已加密保存');
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : String(err));
                  } finally {
                    setConnBusy(false);
                  }
                }}
                className="space-y-2 rounded-xl border border-border bg-muted/20 p-3"
              >
                <input
                  type="text"
                  value={feishuAppId}
                  onChange={(e) => setFeishuAppId(e.target.value)}
                  placeholder="飞书企业自建应用 App ID（cli_xxx）"
                  className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                />
                <input
                  type="password"
                  value={feishuAppSecret}
                  onChange={(e) => setFeishuAppSecret(e.target.value)}
                  placeholder={
                    feishuInfo?.secret_mask
                      ? `App Secret 已存 (${feishuInfo.secret_mask})，留空保持不变`
                      : '飞书应用 App Secret（加密入库）'
                  }
                  className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                />
                <div className="flex items-center justify-between gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!feishuInfo?.app_id}
                    onClick={async () => {
                      try {
                        const res = await controller.callCloudRpc<{ instruction: string }>(
                          'channel.feishu.bind_code',
                          {},
                        );
                        setFeishuBindInstruction(res.instruction);
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  >
                    生成一次性绑定码
                  </Button>
                  <Button type="submit" size="sm" variant="default" disabled={connBusy}>
                    保存飞书配置
                  </Button>
                </div>
                {feishuBindInstruction && (
                  <div className="rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-2 font-mono text-2xs text-foreground">
                    {feishuBindInstruction}
                  </div>
                )}
              </form>
            </section>
          </div>
        )}
      </div>
    </aside>
  );
}
