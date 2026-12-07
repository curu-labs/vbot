import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getCloudBotBridge,
  type CloudBotBridgeController,
  type CloudBotSnapshot,
  type CloudRunnerSummary,
  type CloudSandboxSummary,
} from './cloudBotBridge.ts';
import { getRustDesktopController } from './rustDesktopBridge.ts';

export interface BotSummary {
  bot_id: string;
  org_id: string;
  user_id: string;
  session_id: string;
  name: string;
  avatar: string;
  role: string;
  instructions: string;
  model: string;
  runner_id: string;
  tools_allowlist: string[];
  require_rules: string[];
  allow_rules: string[];
  is_primary: boolean;
  last_finished_seq: number;
  last_quiet_seq: number;
  created_at_ms: number;
  updated_at_ms: number;
  turn_status?: string;
  active_turn_id?: string;
  preview?: string;
  has_pending?: boolean;
  has_unread?: boolean;
}

export interface BotTemplate {
  template_id: string;
  name: string;
  avatar: string;
  role: string;
  tagline: string;
  instructions: string;
  tools_allowlist: string[] | null;
  require_rules: string[] | null;
  allow_rules: string[] | null;
  default_primary: boolean;
  suggested_schedule?: string;
}

export interface CreateBotParams {
  template_id?: string;
  name?: string;
  avatar?: string;
  role?: string;
  instructions?: string;
  model?: string;
  runner_id?: string;
  tools_allowlist?: string[];
  require_rules?: string[];
  allow_rules?: string[];
  is_primary?: boolean;
}

export interface UpdateBotParams {
  bot_id: string;
  name?: string;
  avatar?: string;
  instructions?: string;
  model?: string;
  runner_id?: string;
  tools_allowlist?: string[];
  require_rules?: string[];
  allow_rules?: string[];
  is_primary?: boolean;
}

export interface BotMemory {
  memory_id: string;
  bot_id: string;
  content: string;
  created_at_ms: number;
}

export interface UserFact {
  key: string;
  value: string;
  updated_at_ms: number;
}

export interface BotSchedule {
  schedule_id: string;
  bot_id: string;
  name: string;
  cron_expr?: string;
  interval_minutes?: number;
  once_at_ms?: number;
  prompt: string;
  enabled: boolean;
  next_run_ms: number;
  last_run_ms: number;
  last_status: string;
  created_at_ms: number;
}

export interface BotWakeup {
  wakeup_id: string;
  bot_id: string;
  session_id: string;
  event_kind: 'timer' | 'process_exit';
  target_id?: string;
  note: string;
  deadline_ms: number;
  status: string;
}

export interface PendingInboxItem {
  gate_id: string;
  gate_kind: 'approval' | 'question' | string;
  session_id: string;
  turn_id: string;
  bot_id?: string;
  bot_name?: string;
  bot_avatar?: string;
  tool_call_id: string;
  tool_name: string;
  reason?: string;
  tainted?: boolean;
  arguments?: Record<string, unknown>;
  outbound_request?: Record<string, unknown>;
  created_at_ms: number;
}

export interface BotDeliverable {
  deliverable_id: string;
  bot_id: string;
  session_id: string;
  kind: 'file' | 'pr' | 'link' | string;
  name: string;
  target_ref: string;
  note: string;
  updated_at_ms: number;
}

export interface BotDailyUsage {
  day_key: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  turns_count: number;
}

export interface BotUsageSummary {
  bot_id: string;
  day_key: string;
  today_input_tokens: number;
  today_output_tokens: number;
  today_total_tokens: number;
  today_turns: number;
  total_tokens_7d: number;
  daily_token_limit: number;
  budget_exceeded: boolean;
  recent_days: BotDailyUsage[];
}

export interface MachineStatusInfo {
  machine_id: string;
  pool_enabled: boolean;
  machine: CloudSandboxSummary | null;
  local_runners: CloudRunnerSummary[];
}

export interface AppConnectionItem {
  connection_id: string;
  name: string;
  slug: string;
  kind: 'github' | 'gitea' | 'mcp_http';
  endpoint_url: string;
  has_secret: boolean;
  secret_mask?: string;
  status: string;
}

export interface BotGrantViewItem {
  connection: AppConnectionItem;
  enabled: boolean;
  tool_perms?: Record<string, string>;
}

export interface RemoteMcpToolItem {
  name: string;
  exposed_name: string;
  description: string;
  read_only: boolean;
  effective_mode: string;
}

export interface TakeoverLeaseInfo {
  bot_id: string;
  conn_id: string;
  target_url?: string;
  active: boolean;
  taken_at_ms: number;
  last_touch_ms: number;
}

export interface FeishuStatusInfo {
  app_id: string;
  has_secret: boolean;
  secret_mask?: string;
  api_base_url?: string;
  bound_open_id?: string;
  away?: boolean;
}

export interface FeishuScanStatusInfo {
  status: 'none' | 'pending' | 'connected' | 'denied' | 'expired' | 'error' | string;
  qr_url?: string;
  expires_in?: number;
  app_id?: string;
  open_id?: string;
  error?: string;
}

export interface BotSkillItem {
  skill_id: string;
  scope: 'public' | 'user' | string;
  name: string;
  description: string;
  body?: string;
  sha256: string;
  can_undo: boolean;
  enabled: boolean;
  source: string;
  used_by_bot?: boolean;
  updated_at_ms: number;
}

export interface CatalogAppItem {
  app_id: string;
  slug: string;
  title: string;
  description: string;
  kind: 'github' | 'gitea' | 'mcp_http' | string;
  endpoint_url: string;
  auth_type: 'token' | 'oauth' | 'none' | string;
  token_header?: string;
  token_prefix?: string;
  token_hint?: string;
  oauth_client_id?: string;
  enabled: boolean;
  connected?: AppConnectionItem | null;
}

export interface DeviceFlowStatusInfo {
  state: 'none' | 'pending' | 'done' | 'error' | string;
  app_slug?: string;
  user_code?: string;
  verification_uri?: string;
  expires_at_ms?: number;
  connection_id?: string;
  error?: string;
}

export interface MarketTemplateItem {
  template_id: string;
  name: string;
  avatar: string;
  role: string;
  tagline: string;
  source: string;
  enabled: boolean;
  updated_at_ms: number;
}

export interface BotSharePreviewInfo {
  code: string;
  package: {
    name: string;
    avatar: string;
    role: string;
    description?: string;
    instructions: string;
    getting_started?: string;
    skills?: Array<{ name: string; description: string }>;
    memories?: string[];
  };
}

export interface DeliverableContentInfo {
  deliverable_id: string;
  name: string;
  content_type: string;
  size: number;
  inline_safe: boolean;
  content_base64: string;
  text?: string;
}

export interface UserLLMConfigInfo {
  org_id: string;
  user_id: string;
  provider_kind: 'anthropic' | 'openai' | string;
  base_url: string;
  has_api_key: boolean;
  key_mask?: string;
  default_model: string;
  enabled: boolean;
  updated_at_ms: number;
}

export interface AdminUserInfo {
  org_id: string;
  user_id: string;
  bot_count: number;
  session_count: number;
  disabled: boolean;
  is_admin: boolean;
  has_byok_llm: boolean;
  machine_id: string;
  machine_status: string;
}

export interface AdminOverviewInfo {
  users: AdminUserInfo[];
  catalog_apps: CatalogAppItem[];
  public_skills: BotSkillItem[];
  market: MarketTemplateItem[];
}

export function resolveActiveCloudController(): CloudBotBridgeController {
  return getRustDesktopController()?.cloud ?? getCloudBotBridge();
}

const SEEN_SEQ_STORAGE_KEY = 'vbot.seenSeqByBot.v1';

function loadSeenSeqMap(): Record<string, number> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(SEEN_SEQ_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function saveSeenSeqMap(map: Record<string, number>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SEEN_SEQ_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function useBotWorkspace() {
  const controller = resolveActiveCloudController();
  const [cloudSnap, setCloudSnap] = useState<CloudBotSnapshot>(() => controller.getSnapshot());
  const [bots, setBots] = useState<BotSummary[]>([]);
  const [templates, setTemplates] = useState<BotTemplate[]>([]);
  const [pendingItems, setPendingItems] = useState<PendingInboxItem[]>([]);
  const [machineInfo, setMachineInfo] = useState<MachineStatusInfo | null>(null);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [seenSeqByBot, setSeenSeqByBot] = useState<Record<string, number>>(loadSeenSeqMap);
  const bootstrappedRef = useRef(false);

  useEffect(() => {
    return controller.subscribe(() => {
      setCloudSnap(controller.getSnapshot());
    });
  }, [controller]);

  const markBotSeen = useCallback((bot: BotSummary) => {
    if (!bot.last_finished_seq) return;
    setSeenSeqByBot((prev) => {
      if ((prev[bot.bot_id] ?? 0) >= bot.last_finished_seq) return prev;
      const next = { ...prev, [bot.bot_id]: bot.last_finished_seq };
      saveSeenSeqMap(next);
      return next;
    });
  }, []);

  const refreshAll = useCallback(
    async (allowBootstrap = false) => {
      const snap = controller.getSnapshot();
      if (snap.connectionStatus !== 'connected') return;
      try {
        const [botRes, pendRes, machRes] = await Promise.all([
          controller.callCloudRpc<{ bots: BotSummary[] }>('bot.list', {
            auto_bootstrap: allowBootstrap,
          }),
          controller.callCloudRpc<{ items: PendingInboxItem[] }>('pending.list', {}),
          controller.callCloudRpc<MachineStatusInfo>('machine.status', {}),
        ]);
        const nextBots = Array.isArray(botRes?.bots) ? botRes.bots : [];
        setBots(nextBots);
        setPendingItems(Array.isArray(pendRes?.items) ? pendRes.items : []);
        setMachineInfo(machRes ?? null);

        if (nextBots.length > 0) {
          const activeSid = controller.getSnapshot().activeSessionId;
          const matchedBySid = nextBots.find((b) => b.session_id === activeSid);
          if (matchedBySid) {
            setSelectedBotId(matchedBySid.bot_id);
            markBotSeen(matchedBySid);
          } else if (allowBootstrap) {
            const primary = nextBots.find((b) => b.is_primary) ?? nextBots[0];
            setSelectedBotId(primary.bot_id);
            markBotSeen(primary);
            void controller.openSession(primary.session_id);
          } else {
            setSelectedBotId((prev) =>
              prev && nextBots.some((b) => b.bot_id === prev)
                ? prev
                : (nextBots.find((b) => b.is_primary) ?? nextBots[0]).bot_id,
            );
          }
        }
      } catch {
        // transient RPC race during reconnect
      }
    },
    [controller, markBotSeen],
  );

  useEffect(() => {
    if (cloudSnap.connectionStatus !== 'connected') {
      bootstrappedRef.current = false;
      return;
    }
    const firstConnect = !bootstrappedRef.current;
    bootstrappedRef.current = true;
    void refreshAll(firstConnect);
    if (firstConnect) {
      void controller
        .callCloudRpc<{ templates: BotTemplate[] }>('bot.templates', {})
        .then((res) => {
          if (Array.isArray(res?.templates)) setTemplates(res.templates);
        })
        .catch(() => {});
    }

    const poll = setInterval(() => {
      void refreshAll(false);
    }, 5000);
    return () => clearInterval(poll);
  }, [cloudSnap.connectionStatus, controller, refreshAll]);

  const selectBot = useCallback(
    async (botId: string) => {
      const target = bots.find((b) => b.bot_id === botId);
      if (!target) return;
      setSelectedBotId(target.bot_id);
      markBotSeen(target);
      await controller.openSession(target.session_id);
    },
    [bots, controller, markBotSeen],
  );

  const createBot = useCallback(
    async (input: CreateBotParams): Promise<BotSummary> => {
      const created = await controller.callCloudRpc<BotSummary>('bot.create', input as Record<string, unknown>);
      await refreshAll(false);
      setSelectedBotId(created.bot_id);
      await controller.openSession(created.session_id);
      return created;
    },
    [controller, refreshAll],
  );

  const importBotSpec = useCallback(
    async (rawJson: string): Promise<BotSummary> => {
      const created = await controller.callCloudRpc<BotSummary>('bot.spec.import', {
        raw_json: rawJson,
      });
      await refreshAll(false);
      setSelectedBotId(created.bot_id);
      await controller.openSession(created.session_id);
      return created;
    },
    [controller, refreshAll],
  );

  const importShareCode = useCallback(
    async (code: string, runnerId?: string): Promise<BotSummary> => {
      const created = await controller.callCloudRpc<BotSummary>('bot.share.import', {
        code,
        ...(runnerId ? { runner_id: runnerId } : {}),
      });
      await refreshAll(false);
      setSelectedBotId(created.bot_id);
      await controller.openSession(created.session_id);
      return created;
    },
    [controller, refreshAll],
  );

  const updateBot = useCallback(
    async (input: UpdateBotParams): Promise<BotSummary> => {
      const updated = await controller.callCloudRpc<BotSummary>('bot.update', input as unknown as Record<string, unknown>);
      await refreshAll(false);
      if (input.runner_id !== undefined && controller.getSnapshot().activeSessionId === updated.session_id) {
        await controller.openSession(updated.session_id);
      }
      return updated;
    },
    [controller, refreshAll],
  );

  const deleteBot = useCallback(
    async (botId: string, force = false): Promise<void> => {
      const wasActive = botId === selectedBotId;
      await controller.callCloudRpc('bot.delete', { bot_id: botId, force });
      await refreshAll(wasActive);
    },
    [controller, refreshAll, selectedBotId],
  );

  const respondApproval = useCallback(
    async (
      item: PendingInboxItem,
      decision: 'allow_once' | 'allow_with_patch' | 'allow_session' | 'deny',
      options?: { modifiedArguments?: Record<string, unknown>; feedback?: string },
    ) => {
      await controller.callCloudRpc('approval.respond', {
        session_id: item.session_id,
        approval_id: item.gate_id,
        decision,
        ...(options?.feedback ? { feedback: options.feedback } : {}),
        ...(options?.modifiedArguments ? { modified_arguments: options.modifiedArguments } : {}),
      });
      await refreshAll(false);
    },
    [controller, refreshAll],
  );

  const wakeMachine = useCallback(async () => {
    await controller.callCloudRpc('machine.wake', {});
    await refreshAll(false);
  }, [controller, refreshAll]);

  const handoffFork = useCallback(
    async (fromBotId: string, toBotId: string, note?: string) => {
      const res = await controller.callCloudRpc<{
        to_bot_id: string;
        session_id: string;
        turn_id: string;
      }>('bot.handoff_fork', {
        from_bot_id: fromBotId,
        to_bot_id: toBotId,
        note: note ?? '',
      });
      await refreshAll(false);
      setSelectedBotId(res.to_bot_id);
      await controller.openSession(res.session_id);
      return res;
    },
    [controller, refreshAll],
  );

  const saveConnection = useCallback(
    async (serverUrl: string, authToken: string) => {
      const rustHost = getRustDesktopController();
      if (rustHost) {
        await rustHost.updateCloudConnection({ serverUrl, authToken });
      } else {
        controller.updateConfig({ serverUrl, authToken });
      }
    },
    [controller],
  );

  const loginWithSso = useCallback(
    async (serverUrl?: string) => {
      const targetUrl = (serverUrl ?? controller.getSnapshot().config.serverUrl).trim();
      const rustHost = getRustDesktopController();
      if (rustHost) {
        await rustHost.startDesktopSso(targetUrl);
        return;
      }
      if (targetUrl && targetUrl !== controller.getSnapshot().config.serverUrl) {
        controller.updateConfig({ serverUrl: targetUrl });
      }
      controller.loginWithSso();
    },
    [controller],
  );

  const isBotUnread = useCallback(
    (bot: BotSummary): boolean => {
      if (!bot.has_unread || bot.bot_id === selectedBotId) return false;
      return bot.last_finished_seq > (seenSeqByBot[bot.bot_id] ?? 0);
    },
    [seenSeqByBot, selectedBotId],
  );

  const activeBot =
    bots.find((b) => b.bot_id === selectedBotId) ??
    bots.find((b) => b.session_id === cloudSnap.activeSessionId) ??
    null;

  return {
    controller,
    cloudSnap,
    bots,
    activeBot,
    templates,
    pendingItems,
    machineInfo,
    isBotUnread,
    refreshAll,
    selectBot,
    createBot,
    importBotSpec,
    importShareCode,
    updateBot,
    deleteBot,
    respondApproval,
    wakeMachine,
    handoffFork,
    saveConnection,
    loginWithSso,
  };
}
