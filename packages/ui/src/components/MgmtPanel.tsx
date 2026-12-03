/**
 * Settings / Ecosystem Management Panel — Minimalist V2 Push Architecture
 *
 * Design principles:
 * 1. Zero 5-Tab segmented bar & zero nested card borders ("box soup").
 * 2. Root Overview (`activeTab === 'general'`) shows live right-aligned summaries + direct preferences
 *    (including Thinking synced with Composer) + tactile system actions.
 * 3. Drill-down push navigation (`account`, `providers` -> `token-form`, `mcp` -> `mcp-detail`,
 *    `plugins` -> `market-form`, `permissions` -> `rule-form`): list row heights NEVER jump.
 * 4. Single primary control per row (Switch / `✓` / `[批准]`); low-frequency & destructive actions
 *    tucked into a quiet right-side `···` DropdownMenu.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MgmtTabId, PermissionMode, UiLanguage } from '@vcoder/shared';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import { postMessage } from '../bridge';
import { useUIHost } from '../context/UIHostContext';
import { fetchEcosystemData, fetchProviderCatalog } from '../hostQueries';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { PermissionRulesPanel } from './PermissionRulesPanel';
import { ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, X } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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
import type { CliPluginRequest } from '../types';

type TabId = MgmtTabId;

interface MgmtPanelProps {
  visible: boolean;
  activeTab: TabId;
  onClose: () => void;
}

type LeafView =
  | null
  | { kind: 'account' }
  | { kind: 'token-form'; providerId: string }
  | { kind: 'mcp-detail'; serverId: string }
  | { kind: 'market-form' };

function describeRequest(request: CliPluginRequest): string {
  switch (request.action) {
    case 'marketplace-add':
      return `plugin marketplace add ${request.source}`;
    case 'marketplace-remove':
      return `plugin marketplace remove ${request.name}`;
    case 'marketplace-update':
      return `plugin marketplace update${request.name ? ` ${request.name}` : ''}`;
    default:
      return `plugin ${request.action} ${request.plugin}`;
  }
}

const ROW_BASE =
  'group/row flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-100';
const ROW_CLICKABLE = cn(ROW_BASE, 'cursor-pointer border-0 bg-transparent hover:bg-muted/65');
const SECTION_TITLE = 'px-2.5 pt-2 pb-1 text-2xs font-semibold text-muted-foreground';
const DIVIDER = 'mx-2.5 my-1.5 h-px bg-border/60';
const FORM_INPUT =
  'h-8 w-full rounded-lg border border-border bg-muted/50 px-2.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-primary';
const PRIMARY_BTN =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border-0 bg-primary px-3 font-sans text-xs font-semibold text-primary-foreground transition-all duration-120 hover:brightness-108 disabled:cursor-not-allowed disabled:opacity-45';
const GHOST_BTN =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border-0 bg-muted px-3 font-sans text-xs font-medium text-foreground transition-colors duration-100 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45';
const MORE_TRIGGER =
  'inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground opacity-0 transition-opacity duration-100 outline-none group-hover/row:opacity-100 group-focus-within/row:opacity-100 data-[popup-open]:bg-muted data-[popup-open]:text-foreground data-[popup-open]:opacity-100 hover:bg-muted hover:text-foreground [&_svg]:size-3.5';

// 设置项右侧的单选下拉：替代原生 select，展开层统一走 dropdown-menu 样式
function SettingSelect<T extends string>({
  slot,
  value,
  options,
  onChange,
}: {
  slot: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const current = options.find((o) => o.value === value)?.label ?? value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-slot={slot}
        data-value={value}
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 font-sans text-xs text-muted-foreground outline-none transition-colors duration-100 hover:bg-muted hover:text-foreground focus-visible:text-foreground data-[popup-open]:bg-muted data-[popup-open]:text-foreground [&_svg]:size-3.5"
      >
        <span>{current}</span>
        <ChevronDown className="opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-36">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
          {options.map((o) => (
            <DropdownMenuRadioItem
              key={o.value}
              value={o.value}
              closeOnClick
              data-slot={`${slot}-option`}
              data-value={o.value}
              className="text-xs"
            >
              {o.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SwitchControl({
  checked,
  disabled,
  slot,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  slot: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-slot={slot}
      disabled={disabled}
      className={cn(
        'inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border-0 p-0.5 transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45',
        checked ? 'bg-primary' : 'bg-border',
      )}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      <span
        className={cn(
          'size-3.5 rounded-full bg-white transition-transform duration-150',
          checked && 'translate-x-3.5',
        )}
      />
    </button>
  );
}

export function MgmtPanel({ visible, activeTab, onClose }: MgmtPanelProps) {
  const { t } = useI18n();
  const { hostType, userName } = useUIHost();
  const {
    providerCatalog,
    installedPlugins,
    uninstallPlugin,
    setMgmtTab,
    ecosystemData,
    cliPlugins,
    cliPluginBusy,
    cliPluginResult,
    uiLanguage,
    setUiLanguage,
    defaultPermissionMode,
    bypassPermissionsAvailable,
    generalSettings,
    thinkingEnabled,
    setThinkingEnabled,
    model,
    setModel,
    planMode,
    permissionRules,
    loadPermissionRules,
  } = useStore(
    (s) => ({
      providerCatalog: s.providerCatalog,
      installedPlugins: s.installedPlugins,
      uninstallPlugin: s.uninstallPlugin,
      setMgmtTab: s.setMgmtTab,
      ecosystemData: s.ecosystemData,
      cliPlugins: s.cliPlugins,
      cliPluginBusy: s.cliPluginBusy,
      cliPluginResult: s.cliPluginResult,
      uiLanguage: s.uiLanguage,
      setUiLanguage: s.setUiLanguage,
      defaultPermissionMode: s.defaultPermissionMode,
      bypassPermissionsAvailable: s.bypassPermissionsAvailable,
      generalSettings: s.generalSettings,
      thinkingEnabled: s.thinkingEnabled,
      setThinkingEnabled: s.setThinkingEnabled,
      model: s.model,
      setModel: s.setModel,
      planMode: s.planMode,
      permissionRules: s.permissionRules,
      loadPermissionRules: s.loadPermissionRules,
    }),
    shallow,
  );

  const [leafView, setLeafView] = useState<LeafView>(null);
  const [uninstallTarget, setUninstallTarget] = useState<{ kind: 'registry' | 'cli'; name: string } | null>(null);
  const [clearCredTarget, setClearCredTarget] = useState<{ id: string; name: string } | null>(null);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);
  const [marketplaceDraft, setMarketplaceDraft] = useState('');
  const [tokenDraft, setTokenDraft] = useState<Record<string, string>>({});

  const [ruleCreateSignal, setRuleCreateSignal] = useState(0);
  const [ruleCancelSignal, setRuleCancelSignal] = useState(0);
  const [ruleFormState, setRuleFormState] = useState<{ editing: boolean; isCreating: boolean }>({
    editing: false,
    isCreating: false,
  });

  const [restartStatus, setRestartStatus] = useState<'idle' | 'running' | 'done'>('idle');
  const [reloadStatus, setReloadStatus] = useState<'idle' | 'done'>('idle');
  const restartTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      for (const timer of restartTimersRef.current) clearTimeout(timer);
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setLeafView(null);
  }, [activeTab]);

  useEffect(() => {
    if (!visible) {
      setLeafView(null);
      setUninstallTarget(null);
      setClearCredTarget(null);
      setConfirmSignOutOpen(false);
      setRestartStatus('idle');
      setReloadStatus('idle');
      return;
    }
    fetchProviderCatalog(() => useStore.getState());
    postMessage({ type: 'pluginRegistry:list', params: { page: 1, pageSize: 100 } });
    fetchEcosystemData(() => useStore.getState());
    postMessage({ type: 'cliPlugins:list' });
    loadPermissionRules();
    if (hostType === 'vscode') {
      postMessage({ type: 'getGeneralSettings' });
    }
  }, [visible, hostType, loadPermissionRules]);

  const handleStepBack = useCallback(() => {
    if (leafView !== null) {
      setLeafView(null);
      return;
    }
    if (activeTab === 'permissions' && ruleFormState.editing) {
      setRuleCancelSignal((n) => n + 1);
      return;
    }
    if (activeTab !== 'general') {
      setMgmtTab('general');
      return;
    }
    onClose();
  }, [leafView, activeTab, ruleFormState.editing, setMgmtTab, onClose]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (uninstallTarget || clearCredTarget || confirmSignOutOpen) return;
      if (document.querySelector('[data-slot="dropdown-menu-content"]')) return;
      if (document.querySelector('[data-slot="permission-rules-panel"][data-confirming="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      handleStepBack();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [visible, uninstallTarget, clearCredTarget, confirmSignOutOpen, handleStepBack]);

  const handleRuleEditingChange = useCallback((editing: boolean, isCreating: boolean) => {
    setRuleFormState((prev) =>
      prev.editing === editing && prev.isCreating === isCreating ? prev : { editing, isCreating },
    );
  }, []);

  if (!visible) return null;

  const cliDisabled = !cliPlugins?.cliAvailable || cliPluginBusy !== null;
  const installedCliIds = new Set((cliPlugins?.plugins ?? []).map((plugin) => plugin.id));
  const liveStatus = new Map((ecosystemData?.mcpStatus ?? []).map((entry) => [entry.name, entry]));
  const pendingMcpServers = (ecosystemData?.mcp ?? []).filter(
    (s) => s.scope === 'project' && s.status === 'pending',
  );
  const connectedMcpCount = (ecosystemData?.mcpStatus ?? []).filter((s) => s.status === 'connected').length;

  const runCli = (request: CliPluginRequest) => postMessage({ type: 'cliPlugins:run', request });
  const addMarketplace = () => {
    const source = marketplaceDraft.trim();
    if (!source || cliDisabled) return;
    runCli({ action: 'marketplace-add', source });
    setMarketplaceDraft('');
    setLeafView(null);
  };

  const saveProviderToken = (providerId: string) => {
    const value = (tokenDraft[providerId] ?? '').trim();
    if (!value) return;
    postMessage({ type: 'setProviderCredential', providerId, value });
    setTokenDraft((draft) => ({ ...draft, [providerId]: '' }));
    setLeafView(null);
  };

  const handleRestartRuntime = () => {
    if (restartStatus === 'running') return;
    postMessage({ type: 'executeCommand', command: 'vcoder.restart' });
    setRestartStatus('running');
    for (const timer of restartTimersRef.current) clearTimeout(timer);
    const t1 = setTimeout(() => setRestartStatus('done'), 550);
    const t2 = setTimeout(() => setRestartStatus('idle'), 2200);
    restartTimersRef.current = [t1, t2];
  };

  const handleReloadMcp = () => {
    postMessage({ type: 'mcp:reload' });
    setReloadStatus('done');
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => setReloadStatus('idle'), 1600);
  };

  const providers = providerCatalog?.providers ?? [];
  const activeProvider = providerCatalog?.activeProvider;
  const activeProviderObj = providers.find((p) => p.id === activeProvider);
  const ssoProvider = providers.find((p) => p.id === 'enterprise-sso');
  const ssoSignedIn = generalSettings?.ssoStatus?.signedIn ?? Boolean(ssoProvider?.credentialSource);
  const ssoAccountLabel = generalSettings?.ssoStatus?.accountLabel || userName || 'Enterprise SSO';
  const effectiveDefaultMode = generalSettings?.defaultPermissionMode ?? defaultPermissionMode ?? 'default';
  const autoOpenChanges = generalSettings?.autoOpenChangesEditor ?? true;
  const ideEnabled = generalSettings?.ideEnabled ?? true;

  const activeModelLabel =
    (planMode && providerCatalog?.planModel) ||
    providerCatalog?.activeModel ||
    model ||
    activeProviderObj?.models[0] ||
    'Default';

  const enabledPluginsCount =
    (cliPlugins?.plugins.filter((p) => p.enabled).length ?? 0) + installedPlugins.length;

  // ── 计算 40px 顶栏返回文案与标题 ──────────────────────────────────────────
  let backLabel = t('V2.SessionHistory.BackToChat');
  let headerTitle = t('V2.Mgmt.Title');

  if (leafView?.kind === 'account') {
    backLabel = t('V2.Mgmt.BackToSettings');
    headerTitle = t('V2.Mgmt.AccountAndModelTitle');
  } else if (leafView?.kind === 'token-form') {
    const p = providers.find((item) => item.id === leafView.providerId);
    backLabel = t('V2.Mgmt.TabProviders');
    headerTitle = p?.name ?? leafView.providerId;
  } else if (leafView?.kind === 'mcp-detail') {
    const s = ecosystemData?.mcp.find((item) => item.id === leafView.serverId);
    backLabel = t('V2.Mgmt.TabMcp');
    headerTitle = s?.name ?? s?.command ?? s?.url ?? leafView.serverId;
  } else if (leafView?.kind === 'market-form') {
    backLabel = t('V2.Mgmt.TabPlugins');
    headerTitle = t('V2.Mgmt.MarketplaceAdd');
  } else if (activeTab === 'providers') {
    backLabel = t('V2.Mgmt.BackToSettings');
    headerTitle = t('V2.Mgmt.ProvidersRow');
  } else if (activeTab === 'mcp') {
    backLabel = t('V2.Mgmt.BackToSettings');
    headerTitle = t('V2.Mgmt.McpRow');
  } else if (activeTab === 'plugins') {
    backLabel = t('V2.Mgmt.BackToSettings');
    headerTitle = t('V2.Mgmt.PluginsRow');
  } else if (activeTab === 'permissions') {
    if (ruleFormState.editing) {
      backLabel = t('V2.Mgmt.TabPermissions');
      headerTitle = t(
        ruleFormState.isCreating ? 'PermissionRules.NewRuleTitle' : 'PermissionRules.EditRuleTitle',
      );
    } else {
      backLabel = t('V2.Mgmt.BackToSettings');
      headerTitle = t('V2.Mgmt.PermissionsRow');
    }
  }

  const tokenProvider =
    leafView?.kind === 'token-form'
      ? providers.find((p) => p.id === leafView.providerId)
      : undefined;

  const detailMcpServer =
    leafView?.kind === 'mcp-detail'
      ? ecosystemData?.mcp.find((s) => s.id === leafView.serverId)
      : undefined;

  const panelBody = (
    <div
      id="mgmt-panel"
      data-panel="mgmt-panel"
      role="region"
      aria-label={t('V2.Mgmt.Title')}
      className={cn(
        'flex flex-col overflow-hidden bg-background text-foreground animate-slide-in-right',
        hostType === 'desktop'
          ? 'absolute inset-y-0 right-0 z-45 w-full max-w-[388px] border-l border-border shadow-pop'
          : 'absolute inset-0 z-35',
      )}
    >
      {/* 单层 40px 推入式顶栏 */}
      <div
        data-slot="mgmt-head"
        className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2.5"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            data-slot="mgmt-back-btn"
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-0.5 rounded-md border-0 bg-transparent px-1.5 font-sans text-xs font-medium text-secondary-foreground transition-colors duration-100 hover:bg-muted/70 hover:text-foreground"
            onClick={handleStepBack}
          >
            <ChevronLeft size={12} />
            <span>{backLabel}</span>
          </button>
          <span data-slot="mgmt-title" className="truncate text-sm font-semibold text-foreground">
            {headerTitle}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeTab === 'mcp' && !leafView && ecosystemData && ecosystemData.mcp.length > 0 && (
            <button
              type="button"
              data-slot="mcp-reload"
              className={cn(
                'h-7 cursor-pointer rounded-md border-0 bg-transparent px-2 font-sans text-xs font-semibold transition-colors duration-100 hover:bg-muted/70',
                reloadStatus === 'done' ? 'text-success' : 'text-primary',
              )}
              onClick={handleReloadMcp}
            >
              {reloadStatus === 'done' ? (
                <span className="inline-flex items-center gap-1">
                  <Check className="size-3.5" aria-hidden="true" />
                  {t('V2.Mgmt.ReloadedDone')}
                </span>
              ) : (
                t('V2.Mgmt.ReloadShort')
              )}
            </button>
          )}

          {activeTab === 'plugins' && !leafView && cliPlugins && (
            <button
              type="button"
              data-slot="plugins-add-market-btn"
              className="h-7 cursor-pointer rounded-md border-0 bg-transparent px-2 font-sans text-xs font-semibold text-primary transition-colors duration-100 hover:bg-primary/10"
              onClick={() => setLeafView({ kind: 'market-form' })}
            >
              {t('V2.Mgmt.AddPluginAction')}
            </button>
          )}

          {activeTab === 'permissions' && !leafView && !ruleFormState.editing && (
            <button
              type="button"
              data-slot="create-rule-btn"
              className="h-7 cursor-pointer rounded-md border-0 bg-transparent px-2 font-sans text-xs font-semibold text-primary transition-colors duration-100 hover:bg-primary/10"
              onClick={() => setRuleCreateSignal((n) => n + 1)}
            >
              {t('V2.Mgmt.AddRuleAction')}
            </button>
          )}

          {hostType === 'desktop' && activeTab === 'general' && !leafView && (
            <button
              type="button"
              data-slot="mgmt-desktop-close"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-base text-muted-foreground hover:bg-muted/70 hover:text-foreground"
              aria-label={t('Common.Close')}
              onClick={onClose}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* 主体无框滚动区 */}
      <div data-slot="mgmt-body" className="flex-1 overflow-y-auto px-1.5 py-2">
        {/* ══ 1. 设置总览根视图（零 5-Tab、零套框、一眼掌握全局状态） ══ */}
        {activeTab === 'general' && !leafView && (
          <div data-slot="mgmt-general" className="flex flex-col">
            <div className={SECTION_TITLE}>{t('V2.Mgmt.GeneralAccountSection')}</div>

            <button
              type="button"
              data-slot="nav-account"
              className={ROW_CLICKABLE}
              onClick={() => setLeafView({ kind: 'account' })}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {t('V2.Mgmt.AccountAndModelRow')}
              </span>
              <span className="flex max-w-[58%] shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    ssoSignedIn || activeProviderObj?.credentialSource ? 'bg-success' : 'bg-muted-foreground',
                  )}
                />
                <span className="truncate">
                  {ssoSignedIn ? ssoAccountLabel : (activeProviderObj?.name ?? 'Cloud')} · {activeModelLabel}
                </span>
                <ChevronRight className="opacity-45" size={12} />
              </span>
            </button>

            <button
              type="button"
              data-slot="nav-providers"
              className={ROW_CLICKABLE}
              onClick={() => setMgmtTab('providers')}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {t('V2.Mgmt.ProvidersRow')}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span className="truncate">
                  {activeProviderObj?.name ??
                    (providers.some((p) => p.credentialSource !== null)
                      ? t('V2.Mgmt.Configured')
                      : t('V2.Mgmt.NotConfigured'))}
                </span>
                <ChevronRight className="opacity-45" size={12} />
              </span>
            </button>

            <button
              type="button"
              data-slot="nav-mcp"
              className={ROW_CLICKABLE}
              onClick={() => setMgmtTab('mcp')}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {t('V2.Mgmt.McpRow')}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                {pendingMcpServers.length > 0 ? (
                  <>
                    <span data-slot="mcp-tab-dot" className="size-1.5 rounded-full bg-warning" />
                    <span className="font-medium text-warning">
                      {t('V2.Mgmt.McpPendingShort', { count: pendingMcpServers.length })}
                    </span>
                  </>
                ) : connectedMcpCount > 0 ? (
                  <>
                    <span className="size-1.5 rounded-full bg-success" />
                    <span>{t('V2.Mgmt.McpConnectedShort', { count: connectedMcpCount })}</span>
                  </>
                ) : (
                  <span>{ecosystemData?.mcp.length ?? 0}</span>
                )}
                <ChevronRight className="opacity-45" size={12} />
              </span>
            </button>

            <button
              type="button"
              data-slot="nav-plugins"
              className={ROW_CLICKABLE}
              onClick={() => setMgmtTab('plugins')}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {t('V2.Mgmt.PluginsRow')}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span>{t('V2.Mgmt.PluginsEnabledShort', { count: enabledPluginsCount })}</span>
                <ChevronRight className="opacity-45" size={12} />
              </span>
            </button>

            <button
              type="button"
              data-slot="nav-permissions"
              className={ROW_CLICKABLE}
              onClick={() => setMgmtTab('permissions')}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {t('V2.Mgmt.PermissionsRow')}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span>{t('V2.Mgmt.PermissionsCountShort', { count: permissionRules.length })}</span>
                <ChevronRight className="opacity-45" size={12} />
              </span>
            </button>

            <div className={DIVIDER} />
            <div className={SECTION_TITLE}>{t('V2.Mgmt.GeneralPrefsSection')}</div>

            <div className={ROW_BASE}>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{t('V2.Mgmt.PrefThinking')}</div>
                <div className="mt-0.5 truncate text-2xs text-muted-foreground">
                  {t('V2.Mgmt.PrefThinkingDesc')}
                </div>
              </div>
              <SwitchControl
                checked={thinkingEnabled}
                slot="pref-thinking"
                onToggle={() => setThinkingEnabled(!thinkingEnabled)}
              />
            </div>

            <div className={ROW_BASE}>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{t('V2.Mgmt.PrefDefaultMode')}</div>
              </div>
              <SettingSelect<PermissionMode>
                slot="pref-default-mode"
                value={effectiveDefaultMode}
                options={[
                  { value: 'default', label: t('Common.ModeDefault') },
                  { value: 'plan', label: t('Common.ModePlan') },
                  { value: 'acceptEdits', label: t('Common.ModeAcceptEdits') },
                  ...(bypassPermissionsAvailable
                    ? [{ value: 'bypassPermissions' as const, label: t('Common.ModeBypass') }]
                    : []),
                ]}
                onChange={(mode) => {
                  if (mode !== 'dontAsk') {
                    postMessage({ type: 'setGeneralSettings', defaultPermissionMode: mode });
                  }
                }}
              />
            </div>

            {hostType === 'vscode' && (
              <>
                <div className={ROW_BASE}>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-foreground">
                      {t('V2.Mgmt.PrefAutoOpenChanges')}
                    </div>
                  </div>
                  <SwitchControl
                    checked={autoOpenChanges}
                    slot="pref-auto-open-changes"
                    onToggle={() =>
                      postMessage({ type: 'setGeneralSettings', autoOpenChangesEditor: !autoOpenChanges })
                    }
                  />
                </div>

                <div className={ROW_BASE}>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-foreground">
                      {t('V2.Mgmt.PrefIdeIntegration')}
                    </div>
                  </div>
                  <SwitchControl
                    checked={ideEnabled}
                    slot="pref-ide-enabled"
                    onToggle={() => postMessage({ type: 'setGeneralSettings', ideEnabled: !ideEnabled })}
                  />
                </div>
              </>
            )}

            <div className={ROW_BASE}>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{t('V2.Mgmt.PrefLanguage')}</div>
              </div>
              <SettingSelect<UiLanguage>
                slot="pref-ui-language"
                value={uiLanguage}
                options={[
                  { value: 'auto', label: t('Common.LanguageAuto') },
                  { value: 'zh-CN', label: t('Common.LanguageChinese') },
                  { value: 'en-US', label: t('Common.LanguageEnglish') },
                ]}
                onChange={(lang) => setUiLanguage(lang, 'user')}
              />
            </div>

            {hostType === 'vscode' && (
              <div data-slot="general-advanced-actions">
                <div className={DIVIDER} />
                <div className={SECTION_TITLE}>{t('V2.Mgmt.GeneralAdvancedSection')}</div>

                <button
                  type="button"
                  data-slot="restart-runtime-btn"
                  className={ROW_CLICKABLE}
                  onClick={handleRestartRuntime}
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {t('V2.Mgmt.RestartRuntime')}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {restartStatus === 'running' ? (
                      t('V2.Mgmt.Restarting')
                    ) : restartStatus === 'done' ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-success">
                        <Check className="size-3.5" aria-hidden="true" />
                        {t('V2.Mgmt.RestartedDone')}
                      </span>
                    ) : null}
                  </span>
                </button>

                <button
                  type="button"
                  data-slot="export-audit-btn"
                  className={ROW_CLICKABLE}
                  onClick={() => postMessage({ type: 'exportAuditLog' })}
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {t('V2.Mgmt.ExportAuditLogs')}
                  </span>
                </button>

                <button
                  type="button"
                  data-slot="open-vscode-settings"
                  className={ROW_CLICKABLE}
                  onClick={() => postMessage({ type: 'openSettings', setting: 'vbot' })}
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {t('V2.Mgmt.OpenVscodeSettings')}
                  </span>
                  <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* ══ 2A. 推入子页：账号与当前模型（与底部 Composer 模型状态实时同步） ══ */}
        {leafView?.kind === 'account' && (
          <div data-slot="mgmt-account-view" className="flex flex-col animate-slide-in-right">
            <div className={SECTION_TITLE}>Enterprise SSO</div>
            <div data-slot="general-account-card" className={ROW_BASE}>
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  ssoSignedIn ? 'bg-success' : 'bg-muted-foreground',
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground">
                  {ssoSignedIn ? ssoAccountLabel : 'Enterprise SSO'}
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {t(ssoSignedIn ? 'V2.Mgmt.SsoSignedIn' : 'V2.Mgmt.SsoNotSignedIn')}
                </div>
              </div>
              {ssoSignedIn ? (
                <button
                  type="button"
                  data-slot="general-sso-signout"
                  className="shrink-0 cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 font-sans text-xs font-medium text-muted-foreground transition-colors duration-100 hover:bg-destructive-subtle hover:text-destructive"
                  onClick={() => setConfirmSignOutOpen(true)}
                >
                  {t('V2.Mgmt.SsoSignOut')}
                </button>
              ) : (
                <button
                  type="button"
                  data-slot="general-sso-signin"
                  className="h-7 shrink-0 cursor-pointer rounded-md border-0 bg-primary px-2.5 font-sans text-xs font-semibold text-primary-foreground transition-all duration-120 hover:brightness-108"
                  onClick={() => postMessage({ type: 'loginWithSso' })}
                >
                  {t('V2.Mgmt.SsoSignIn')}
                </button>
              )}
            </div>

            {providers.some((p) => p.credentialSource !== null && p.models.length > 0) && (
              <>
                <div className={DIVIDER} />
                <div className={SECTION_TITLE}>{t('V2.Mgmt.ActiveModelSection')}</div>
                {providers
                  .filter((p) => p.credentialSource !== null)
                  .flatMap((provider) =>
                    provider.models.map((modelId) => {
                      const isSelected =
                        modelId === activeModelLabel &&
                        (!activeProvider || provider.id === activeProvider);
                      return (
                        <button
                          key={`${provider.id}:${modelId}`}
                          type="button"
                          data-slot="account-model-row"
                          data-active={isSelected ? 'true' : undefined}
                          className={cn(ROW_CLICKABLE, isSelected && 'bg-primary/11')}
                          onClick={() => {
                            if (provider.id !== activeProvider) {
                              postMessage({ type: 'setProvider', providerId: provider.id });
                            }
                            setModel(modelId);
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-xs font-medium text-foreground">
                              {modelId}
                            </div>
                            <div className="mt-0.5 truncate text-2xs text-muted-foreground">
                              {provider.name}
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="shrink-0 size-3 text-primary" />
                          )}
                        </button>
                      );
                    }),
                  )}
              </>
            )}
          </div>
        )}

        {/* ══ 2B. 模型服务商二级页 & API Key 三级表单页 ══ */}
        {activeTab === 'providers' && !leafView && (
          <div data-slot="mgmt-providers" className="flex flex-col">
            {providers.map((provider) => {
              const configured = provider.credentialSource !== null;
              const isDefault = provider.id === activeProvider;
              return (
                <div
                  key={provider.id}
                  data-slot="provider-card"
                  data-default={isDefault ? 'true' : undefined}
                  className={cn(
                    ROW_BASE,
                    'cursor-pointer hover:bg-muted/65',
                    isDefault && 'bg-primary/11 hover:bg-primary/14',
                  )}
                  onClick={() => {
                    if (configured && !isDefault) {
                      postMessage({ type: 'setProvider', providerId: provider.id });
                    } else if (!configured && provider.credentialEnvName) {
                      setLeafView({ kind: 'token-form', providerId: provider.id });
                    }
                  }}
                >
                  <span
                    data-slot="status-dot"
                    data-status={configured ? 'ok' : 'off'}
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      configured ? 'bg-success' : 'bg-muted-foreground/55',
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">{provider.name}</div>
                    <div
                      data-slot="provider-meta"
                      className="mt-0.5 truncate text-xs text-muted-foreground"
                    >
                      {configured
                        ? [
                            provider.credentialEnvName ?? t('V2.Mgmt.Configured'),
                            t('V2.Mgmt.ModelsCount', { count: provider.models.length }),
                          ].join(' · ')
                        : t('V2.Mgmt.NotConfigured')}
                    </div>
                  </div>

                  {isDefault ? (
                    <span
                      data-slot="provider-default-badge"
                      className="shrink-0 text-sm font-bold text-primary"
                      aria-label={t('V2.Mgmt.DefaultBadge')}
                    >
                      <Check className="size-3" />
                    </span>
                  ) : !configured ? (
                    <span className="shrink-0 flex items-center text-xs text-muted-foreground">
                      {t('V2.Mgmt.GoConfigure')}
                      <ChevronRight size={12} />
                    </span>
                  ) : null}

                  {(provider.credentialEnvName || provider.id === 'enterprise-sso' || (configured && !isDefault)) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        data-slot="provider-more-btn"
                        className={MORE_TRIGGER}
                        aria-label={t('V2.SessionHistory.MoreActions')}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <Ellipsis size={14} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        sideOffset={4}
                        className="w-44 rounded-xl p-1"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {configured && !isDefault && (
                          <DropdownMenuItem
                            data-slot="provider-default-btn"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() => postMessage({ type: 'setProvider', providerId: provider.id })}
                          >
                            <span>{t('V2.Mgmt.SetDefault')}</span>
                          </DropdownMenuItem>
                        )}
                        {provider.id === 'enterprise-sso' && (
                          <DropdownMenuItem
                            data-slot="provider-sso-btn"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() => postMessage({ type: 'loginWithSso' })}
                          >
                            <span>{t('V2.Mgmt.SsoSignIn')}</span>
                          </DropdownMenuItem>
                        )}
                        {provider.credentialEnvName && (
                          <DropdownMenuItem
                            data-slot="provider-token-toggle"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() => setLeafView({ kind: 'token-form', providerId: provider.id })}
                          >
                            <span>
                              {t(configured ? 'V2.Mgmt.UpdateTokenMenu' : 'V2.Mgmt.AddTokenMenu')}
                            </span>
                          </DropdownMenuItem>
                        )}
                        {configured && provider.credentialEnvName && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              data-slot="provider-token-clear"
                              variant="destructive"
                              className="rounded-lg px-2.5 py-1.5 text-xs"
                              onClick={() => setClearCredTarget({ id: provider.id, name: provider.name })}
                            >
                              <span>{t('V2.Mgmt.ClearToken')}</span>
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {leafView?.kind === 'token-form' && tokenProvider && (
          <div
            data-slot="provider-token-row"
            className="flex flex-col gap-3 px-2.5 py-2 animate-slide-in-right"
          >
            <div>
              <label className="mb-1 block font-mono text-xs text-secondary-foreground">
                {tokenProvider.credentialEnvName}
              </label>
              <input
                data-slot="provider-token-input"
                type="password"
                className={FORM_INPUT}
                value={tokenDraft[tokenProvider.id] ?? ''}
                placeholder="sk-..."
                autoFocus
                autoComplete="off"
                spellCheck={false}
                onChange={(event) =>
                  setTokenDraft((draft) => ({ ...draft, [tokenProvider.id]: event.target.value }))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') saveProviderToken(tokenProvider.id);
                }}
              />
            </div>

            <button
              type="button"
              data-slot="provider-token-save"
              className={cn(PRIMARY_BTN, 'w-full')}
              disabled={!((tokenDraft[tokenProvider.id] ?? '').trim())}
              onClick={() => saveProviderToken(tokenProvider.id)}
            >
              {t('V2.Mgmt.SaveToken')}
            </button>

            {tokenProvider.id === 'enterprise-sso' && (
              <button
                type="button"
                data-slot="provider-sso-btn"
                className={cn(GHOST_BTN, 'w-full')}
                onClick={() => postMessage({ type: 'loginWithSso' })}
              >
                {t('V2.Mgmt.SsoSignIn')}
              </button>
            )}

            {tokenProvider.credentialSource !== null && (
              <button
                type="button"
                data-slot="provider-token-clear"
                className="h-8 w-full cursor-pointer rounded-lg border-0 bg-transparent font-sans text-xs font-semibold text-destructive transition-colors duration-100 hover:bg-destructive-subtle"
                onClick={() => setClearCredTarget({ id: tokenProvider.id, name: tokenProvider.name })}
              >
                {t('V2.Mgmt.ClearToken')}
              </button>
            )}
          </div>
        )}

        {/* ══ 2C. MCP 服务二级页 & 传输详情三级页 ══ */}
        {activeTab === 'mcp' && !leafView && (
          <div data-slot="mgmt-mcp" className="flex flex-col">
            {ecosystemData?.mcp.map((server) => {
              const detail =
                server.type === 'stdio'
                  ? [server.command, ...(server.args ?? [])].filter(Boolean).join(' ')
                  : server.url ?? t('V2.Mgmt.McpServerFallback');
              const live =
                server.status === 'active' && server.name ? liveStatus.get(server.name) : undefined;
              const name = server.name ?? server.id;
              const canToggle =
                server.scope !== undefined &&
                server.scope !== 'registry' &&
                (server.status === 'active' || server.status === 'disabled');
              const needsApproval =
                server.scope === 'project' &&
                (server.status === 'pending' || server.status === 'rejected');
              const isFailed = live?.status === 'failed';

              return (
                <div
                  key={server.id}
                  data-slot="mcp-item"
                  className={cn(ROW_BASE, 'hover:bg-muted/65')}
                >
                  {needsApproval ? (
                    <span
                      data-slot="status-dot"
                      data-status="pending"
                      className="size-1.5 shrink-0 rounded-full bg-warning"
                    />
                  ) : live ? (
                    <span
                      data-slot="status-dot"
                      data-status={live.status === 'connected' ? 'ok' : 'off'}
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        live.status === 'connected' ? 'bg-success' : 'bg-destructive',
                      )}
                    />
                  ) : server.status === 'disabled' ? (
                    <span
                      data-slot="status-dot"
                      data-status="off"
                      className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
                    />
                  ) : null}

                  <button
                    type="button"
                    data-slot="mcp-disclosure"
                    className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-inherit"
                    onClick={() => setLeafView({ kind: 'mcp-detail', serverId: server.id })}
                  >
                    <div className="flex items-center gap-1.5 truncate">
                      <span
                        data-slot="plugin-name"
                        className="truncate text-sm font-medium text-foreground"
                      >
                        {server.name ?? server.command ?? server.url ?? server.id}
                      </span>
                      {server.scope && (
                        <span data-slot="mcp-scope" className="shrink-0 text-2xs text-muted-foreground">
                          {t(`V2.Mgmt.McpScope.${server.scope}`)}
                        </span>
                      )}
                    </div>

                    <div
                      data-slot="plugin-desc"
                      className={cn(
                        'mt-0.5 truncate text-xs',
                        needsApproval
                          ? 'text-warning'
                          : isFailed
                            ? 'text-destructive'
                            : 'text-muted-foreground',
                      )}
                    >
                      {server.status && server.status !== 'active' && (
                        <span data-slot="mcp-status" className="mr-1.5 font-medium">
                          {t(`V2.Mgmt.McpStatus.${server.status}`)}
                        </span>
                      )}
                      {isFailed && live?.error ? (
                        <span data-slot="mcp-inline-error">
                          {t('V2.Mgmt.McpFailed', { error: live.error })}
                        </span>
                      ) : live?.status === 'connected' ? (
                        `${t('V2.Mgmt.McpConnected', { count: live.toolCount })} · ${server.type}`
                      ) : (
                        `${server.type} · ${detail}`
                      )}
                    </div>
                  </button>

                  {needsApproval ? (
                    <button
                      type="button"
                      data-slot="mcp-approve"
                      className="h-6 shrink-0 cursor-pointer rounded-md border-0 bg-primary px-2.5 font-sans text-xs font-semibold text-primary-foreground transition-all duration-120 hover:brightness-108"
                      onClick={() => postMessage({ type: 'mcp:approve', name, choice: 'approve' })}
                    >
                      {t('V2.Mgmt.McpApprove')}
                    </button>
                  ) : canToggle ? (
                    <SwitchControl
                      checked={server.status === 'active'}
                      slot="mcp-toggle"
                      onToggle={() =>
                        postMessage({
                          type: 'mcp:setEnabled',
                          name,
                          enabled: server.status !== 'active',
                        })
                      }
                    />
                  ) : null}

                  <DropdownMenu>
                    <DropdownMenuTrigger
                      data-slot="mcp-more-btn"
                      className={MORE_TRIGGER}
                      aria-label={t('V2.SessionHistory.MoreActions')}
                    >
                      <Ellipsis size={14} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" sideOffset={4} className="w-44 rounded-xl p-1">
                      <DropdownMenuItem
                        data-slot="mcp-detail-btn"
                        className="rounded-lg px-2.5 py-1.5 text-xs"
                        onClick={() => setLeafView({ kind: 'mcp-detail', serverId: server.id })}
                      >
                        <span>{t('V2.Mgmt.ViewMcpDetail')}</span>
                      </DropdownMenuItem>
                      {hostType === 'vscode' && (
                        <DropdownMenuItem
                          data-slot="mcp-open-json"
                          className="rounded-lg px-2.5 py-1.5 text-xs"
                          onClick={() =>
                            postMessage({ type: 'openMcpConfig', path: server.sourcePath })
                          }
                        >
                          <span>{t('V2.Mgmt.OpenMcpJson')}</span>
                        </DropdownMenuItem>
                      )}
                      {needsApproval && (
                        <>
                          <DropdownMenuItem
                            data-slot="mcp-approve-all"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() =>
                              postMessage({ type: 'mcp:approve', name, choice: 'approve_all' })
                            }
                          >
                            <span>{t('V2.Mgmt.McpApproveAll')}</span>
                          </DropdownMenuItem>
                          {server.status === 'pending' && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                data-slot="mcp-reject"
                                variant="destructive"
                                className="rounded-lg px-2.5 py-1.5 text-xs"
                                onClick={() =>
                                  postMessage({ type: 'mcp:approve', name, choice: 'reject' })
                                }
                              >
                                <span>{t('V2.Mgmt.McpReject')}</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            })}

            {ecosystemData?.mcpErrors && ecosystemData.mcpErrors.length > 0 && (
              <div
                data-slot="mcp-errors"
                className="mx-2.5 mt-2 rounded-lg bg-destructive-subtle px-2.5 py-2 font-mono text-2xs leading-[1.6] text-destructive"
              >
                <div className="font-sans font-semibold">{t('V2.Mgmt.McpErrors')}</div>
                {ecosystemData.mcpErrors.map((error, index) => (
                  <div key={`${error.scope}:${error.serverName ?? ''}:${index}`}>
                    [{error.scope}
                    {error.serverName ? ` · ${error.serverName}` : ''}] {error.message}
                  </div>
                ))}
              </div>
            )}

            {!ecosystemData || ecosystemData.mcp.length === 0 ? (
              <div data-slot="panel-empty" className="py-10 text-center text-xs text-muted-foreground">
                {t('V2.Mgmt.NoMcp')}
              </div>
            ) : null}
          </div>
        )}

        {leafView?.kind === 'mcp-detail' && detailMcpServer && (() => {
          const detail =
            detailMcpServer.type === 'stdio'
              ? [detailMcpServer.command, ...(detailMcpServer.args ?? [])].filter(Boolean).join(' ')
              : detailMcpServer.url ?? t('V2.Mgmt.McpServerFallback');
          const live =
            detailMcpServer.status === 'active' && detailMcpServer.name
              ? liveStatus.get(detailMcpServer.name)
              : undefined;
          return (
            <div
              data-slot="mcp-config"
              className="flex flex-col gap-2.5 px-2.5 py-2 text-xs text-secondary-foreground animate-slide-in-right"
            >
              <div>
                <span className="text-muted-foreground">{t('V2.Mgmt.Transport')} </span>
                <span className="font-mono font-medium text-foreground">{detailMcpServer.type}</span>
              </div>
              <code className="block wrap-anywhere rounded-lg bg-muted/65 px-2.5 py-2 font-mono text-xs whitespace-pre-wrap text-foreground">
                {detail}
              </code>
              {detailMcpServer.sourcePath && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-muted-foreground">{t('V2.Mgmt.McpSource')}</span>
                  {hostType === 'vscode' ? (
                    <button
                      type="button"
                      data-slot="mcp-open-source"
                      className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 font-mono text-xs text-primary hover:underline"
                      onClick={() =>
                        postMessage({ type: 'openMcpConfig', path: detailMcpServer.sourcePath })
                      }
                    >
                      {detailMcpServer.sourcePath}
                      <ArrowUpRight className="size-3" aria-hidden="true" />
                    </button>
                  ) : (
                    <span className="font-mono">{detailMcpServer.sourcePath}</span>
                  )}
                </div>
              )}
              {detailMcpServer.pluginId && (
                <div>
                  <span className="text-muted-foreground">{t('V2.Mgmt.McpSource')} </span>
                  <span className="font-mono text-foreground">{detailMcpServer.pluginId}</span>
                </div>
              )}
              {detailMcpServer.reason && <div data-slot="mcp-reason">{detailMcpServer.reason}</div>}
              {live && (
                <div
                  data-slot="mcp-live"
                  className={live.status === 'connected' ? 'text-success' : 'text-destructive'}
                >
                  {live.status === 'connected'
                    ? t('V2.Mgmt.McpConnected', { count: live.toolCount })
                    : t('V2.Mgmt.McpFailed', { error: live.error ?? '' })}
                </div>
              )}
              {detailMcpServer.readonly && (
                <div className="text-muted-foreground">{t('V2.Mgmt.ReadOnly')}</div>
              )}
            </div>
          );
        })()}

        {/* ══ 2D. 插件扩展二级页 & 添加市场三级表单页 ══ */}
        {activeTab === 'plugins' && !leafView && (
          <div data-slot="mgmt-plugins" className="flex flex-col">
            {cliPlugins && (
              <>
                {!cliPlugins.cliAvailable && (
                  <div
                    data-slot="cli-missing"
                    className="mx-2.5 mb-2 rounded-lg bg-muted/65 px-2.5 py-2 font-mono text-2xs leading-[1.6] text-muted-foreground"
                  >
                    {t('V2.Mgmt.CliMissing')}
                  </div>
                )}
                {cliPluginBusy && (
                  <div
                    data-slot="cli-status"
                    className="px-2.5 pb-1.5 font-mono text-2xs text-muted-foreground"
                    role="status"
                  >
                    {t('V2.Mgmt.CliRunning', { command: describeRequest(cliPluginBusy) })}
                  </div>
                )}
                {!cliPluginBusy && cliPluginResult && (
                  <div
                    data-slot="cli-status"
                    className="px-2.5 pb-1.5 font-mono text-2xs text-muted-foreground"
                    role="status"
                  >
                    {t(cliPluginResult.ok ? 'V2.Mgmt.CliDone' : 'V2.Mgmt.CliFailed', {
                      command: describeRequest(cliPluginResult.request),
                    })}
                    {cliPluginResult.output && (
                      <div
                        data-slot="cli-output"
                        className="mt-1 rounded-lg bg-muted/65 px-2 py-1.5 whitespace-pre-wrap text-secondary-foreground"
                      >
                        <code>{cliPluginResult.output}</code>
                      </div>
                    )}
                  </div>
                )}

                {cliPlugins.plugins.length > 0 && (
                  <div className={SECTION_TITLE}>{t('V2.Mgmt.CliPlugins')}</div>
                )}
                {cliPlugins.plugins.map((plugin) => (
                  <div
                    key={plugin.id}
                    data-slot="cli-plugin"
                    className={cn(ROW_BASE, 'hover:bg-muted/65')}
                  >
                    <div data-slot="plugin-body" className="min-w-0 flex-1">
                      <div
                        data-slot="plugin-name"
                        className="truncate text-sm font-medium text-foreground"
                      >
                        {plugin.name}
                      </div>
                      <div
                        data-slot="plugin-desc"
                        className="mt-0.5 truncate text-xs text-muted-foreground"
                        title={plugin.description}
                      >
                        {[
                          plugin.version,
                          plugin.marketplace,
                          t('V2.Mgmt.PluginComponents', {
                            skills: plugin.components.skills.length,
                            commands: plugin.components.commands.length,
                            agents: plugin.components.agents.length,
                            mcp: plugin.components.mcpServers.length,
                          }),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>

                    <SwitchControl
                      checked={plugin.enabled}
                      disabled={cliDisabled}
                      slot="cli-toggle"
                      onToggle={() =>
                        runCli({ action: plugin.enabled ? 'disable' : 'enable', plugin: plugin.id })
                      }
                    />

                    <DropdownMenu>
                      <DropdownMenuTrigger
                        data-slot="cli-more-btn"
                        disabled={cliDisabled}
                        className={MORE_TRIGGER}
                        aria-label={t('V2.SessionHistory.MoreActions')}
                      >
                        <Ellipsis size={14} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" sideOffset={4} className="w-36 rounded-xl p-1">
                        <DropdownMenuItem
                          data-slot="cli-uninstall"
                          variant="destructive"
                          disabled={cliDisabled}
                          className="rounded-lg px-2.5 py-1.5 text-xs"
                          onClick={() => setUninstallTarget({ kind: 'cli', name: plugin.id })}
                        >
                          <span>{t('V2.Mgmt.Uninstall')}</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ))}

                {cliPlugins.errors.length > 0 && (
                  <div
                    data-slot="cli-errors"
                    className="mx-2.5 my-1.5 rounded-lg bg-destructive-subtle px-2.5 py-2 font-mono text-2xs leading-[1.6] text-destructive"
                  >
                    <div className="font-sans font-semibold">{t('V2.Mgmt.PluginErrors')}</div>
                    {cliPlugins.errors.map((error) => (
                      <div key={`${error.pluginId}:${error.message}`}>
                        {error.pluginId}: {error.message}
                      </div>
                    ))}
                  </div>
                )}

                {cliPlugins.marketplaces.map((marketplace) => {
                  const available = marketplace.plugins.filter(
                    (entry) => !installedCliIds.has(entry.id),
                  );
                  if (available.length === 0) return null;
                  return (
                    <div key={marketplace.name} data-slot="cli-marketplace">
                      <div className={SECTION_TITLE}>
                        {t('V2.Mgmt.Marketplace', { name: marketplace.name })}
                      </div>
                      {available.map((entry) => (
                        <div
                          key={entry.id}
                          data-slot="cli-market-entry"
                          className={cn(ROW_BASE, 'hover:bg-muted/65')}
                        >
                          <div data-slot="plugin-body" className="min-w-0 flex-1">
                            <div
                              data-slot="plugin-name"
                              className="truncate text-sm font-medium text-foreground"
                            >
                              {entry.name}
                            </div>
                            <div
                              data-slot="plugin-desc"
                              className="mt-0.5 truncate text-xs text-muted-foreground"
                              title={entry.description}
                            >
                              {[entry.version, entry.description].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <button
                            type="button"
                            data-slot="cli-install"
                            className="h-6 shrink-0 cursor-pointer rounded-md border-0 bg-muted px-2.5 font-sans text-xs font-medium text-foreground transition-colors duration-100 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
                            disabled={cliDisabled}
                            onClick={() => runCli({ action: 'install', plugin: entry.id })}
                          >
                            {t('V2.Mgmt.PluginInstall')}
                          </button>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </>
            )}

            {installedPlugins.length > 0 && (
              <>
                {cliPlugins && <div className={SECTION_TITLE}>{t('V2.Mgmt.RegistryPlugins')}</div>}
                {installedPlugins.map((plugin) => (
                  <div
                    key={plugin.name}
                    data-slot="plugin-row"
                    className={cn(ROW_BASE, 'hover:bg-muted/65')}
                  >
                    <div data-slot="plugin-body" className="min-w-0 flex-1">
                      <div
                        data-slot="plugin-name"
                        className="truncate text-sm font-medium text-foreground"
                      >
                        {plugin.displayName || plugin.name}
                      </div>
                      <div
                        data-slot="plugin-desc"
                        className="mt-0.5 truncate text-xs text-muted-foreground"
                      >
                        {plugin.version} · {plugin.source}
                      </div>
                    </div>
                    {plugin.source === 'registry' ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          data-slot="plugin-more-btn"
                          className={MORE_TRIGGER}
                          aria-label={t('V2.SessionHistory.MoreActions')}
                        >
                          <Ellipsis size={14} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          sideOffset={4}
                          className="w-36 rounded-xl p-1"
                        >
                          <DropdownMenuItem
                            data-slot="plugin-uninstall"
                            variant="destructive"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() => setUninstallTarget({ kind: 'registry', name: plugin.name })}
                          >
                            <span>{t('V2.Mgmt.Uninstall')}</span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <span data-slot="plugin-readonly" className="shrink-0 text-xs text-muted-foreground">
                        {t('V2.Mgmt.LocalReadOnly')}
                      </span>
                    )}
                  </div>
                ))}
              </>
            )}

            {installedPlugins.length === 0 && !cliPlugins?.plugins.length && (
              <div data-slot="panel-empty" className="py-10 text-center text-xs text-muted-foreground">
                {t('V2.Mgmt.NoPlugins')}
              </div>
            )}
          </div>
        )}

        {leafView?.kind === 'market-form' && cliPlugins && (
          <div
            data-slot="cli-marketplace-add"
            className="flex flex-col gap-3 px-2.5 py-2 animate-slide-in-right"
          >
            <div>
              <label className="mb-1 block text-xs text-secondary-foreground">
                {t('V2.Mgmt.MarketplaceAddPlaceholder')}
              </label>
              <input
                data-slot="cli-marketplace-input"
                type="text"
                className={FORM_INPUT}
                value={marketplaceDraft}
                placeholder="owner/repo"
                aria-label={t('V2.Mgmt.MarketplaceAddPlaceholder')}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setMarketplaceDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') addMarketplace();
                }}
              />
            </div>
            <button
              type="button"
              data-slot="cli-marketplace-add-btn"
              className={cn(PRIMARY_BTN, 'w-full')}
              disabled={cliDisabled || !marketplaceDraft.trim()}
              onClick={addMarketplace}
            >
              {t('V2.Mgmt.MarketplaceAdd')}
            </button>
            {cliPlugins.marketplaces.length > 0 && (
              <button
                type="button"
                data-slot="cli-marketplace-update-btn"
                className={cn(GHOST_BTN, 'w-full')}
                disabled={cliDisabled}
                onClick={() => runCli({ action: 'marketplace-update' })}
              >
                {t('V2.Mgmt.MarketplaceUpdate')}
              </button>
            )}
          </div>
        )}

        {/* ══ 2E. 自动审批规则二级页 ══ */}
        {activeTab === 'permissions' && !leafView && (
          <PermissionRulesPanel
            visible
            onClose={onClose}
            embedded
            hideToolbarCreate
            createSignal={ruleCreateSignal}
            cancelSignal={ruleCancelSignal}
            onEditingChange={handleRuleEditingChange}
          />
        )}
      </div>
    </div>
  );

  return (
    <>
      {hostType === 'desktop' && (
        <div
          id="mgmt-overlay"
          data-slot="mgmt-desktop-overlay"
          className="absolute inset-0 z-44 bg-black/32 backdrop-blur-[2px]"
          onClick={onClose}
        />
      )}

      {panelBody}

      {uninstallTarget && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setUninstallTarget(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('V2.Mgmt.UninstallTitle')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{t('Common.EcosystemConfirmUninstall', { name: uninstallTarget.name })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant="destructive"
                onClick={() => {
            if (uninstallTarget.kind === 'cli') runCli({ action: 'uninstall', plugin: uninstallTarget.name });
            else uninstallPlugin(uninstallTarget.name);
            setUninstallTarget(null);
          }}
              >
                {t('V2.Mgmt.Uninstall')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {clearCredTarget && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setClearCredTarget(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('V2.Confirm.ClearCredentialTitle')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{t('V2.Confirm.ClearCredentialBody', { name: clearCredTarget.name })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant="destructive"
                onClick={() => {
            postMessage({ type: 'clearProviderCredential', providerId: clearCredTarget.id });
            setClearCredTarget(null);
          }}
              >
                {t('V2.Mgmt.ClearToken')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {confirmSignOutOpen && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setConfirmSignOutOpen(false); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('V2.Confirm.SignOutSsoTitle')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{t('V2.Confirm.SignOutSsoBody')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant="destructive"
                onClick={() => {
            postMessage({ type: 'logoutSso' });
            setConfirmSignOutOpen(false);
          }}
              >
                {t('V2.Mgmt.SsoSignOut')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

export type { TabId };
