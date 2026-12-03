/**
 * useHostMessages —— 宿主→webview 消息的统一接线。
 *
 * Shell（VSCode webview）、desktop-shell App.tsx、preview.tsx 共用此 hook，
 * 消除"每个宿主各复制一份消息处理"的双份维护（runtime 协议 / 历史 / worktree /
 * providerCatalog / pluginRegistry / 管理面板触发等统一在此写入 store）。
 *
 * 挂载时同时发出初始请求：listSessions + refreshContext + getPerfConfig +
 * getEditorContext + getProviderCatalog。
 */
import { useEffect, useRef } from 'react';
import {
  getAttachmentId,
  isExternalPermissionMode,
  type InstalledPlugin,
  type PluginRegistryDetail,
  type PluginRegistryListResult,
} from '@vcoder/shared';
import { useStore } from '../store/useStore';
import { postMessage } from '../bridge';
import { subscribeHostMessages } from '../hostMessageBus';
import {
  applyProviderCatalogToStore,
  fetchAuditStats,
  fetchEcosystemData,
  fetchProviderCatalog,
} from '../hostQueries';
import type { ExtensionMessage } from '../types';
import { HISTORY_PAGE_SIZE } from '../utils/groupSessionHistory';
import { configureWebviewPerf, stopWebviewPerf } from '../utils/perfProbe';

/** 与宿主 WEBVIEW_HEARTBEAT_INTERVAL_MS 保持一致；宿主 30s 无消息即告警「webview 失联」。 */
const HEARTBEAT_INTERVAL_MS = 5_000;

/** 首屏耗时：从 `ui:start` 标记（宿主入口自行打点，缺失则不上报）到现在。 */
function measureTti(): number | undefined {
  const start = performance.getEntriesByName('ui:start', 'mark')[0];
  return start ? performance.now() - start.startTime : undefined;
}

export function useHostMessages(): void {
  // StrictMode 下 effect 会挂载 → 卸载 → 再挂载，ref 在两次之间保留，保证 uiReady 只发一次。
  const uiReadySentRef = useRef(false);

  useEffect(() => {
    const canonicalTerminalAt = new Map<string, number>();

    const dispatchMessage = (message: ExtensionMessage) => {
      const state = useStore.getState();
      switch (message.type) {
        case 'perfConfig':
          configureWebviewPerf(message.data);
          break;
        case 'permissionRules':
          state.setPermissionRules(message.data);
          break;
        case 'runtimeEvent':
          if (message.data.type === 'session_complete') {
            canonicalTerminalAt.set(message.data.sessionId, Date.now());
          }
          state.handleRuntimeEvent(message.data);
          break;
        case 'complete': {
          const sessionId = message.data?.sessionId ?? state.currentSessionId ?? undefined;
          if (sessionId && Date.now() - (canonicalTerminalAt.get(sessionId) ?? 0) <= 1_000) {
            break;
          }
          state.handleSessionComplete(
            message.data.reason,
            message.data.message,
            message.data.error,
            sessionId,
          );
          break;
        }
        case 'settingsChanged':
          // 宿主把 runtime 的 settings_changed 拦截成独立消息（chatViewProvider /
          // desktopRuntime），不再走 runtimeEvent。配置项/settings.json 切到
          // bypass、agent 自主 Enter/ExitPlanMode 都只经由这里到达 webview。
          if (typeof message.data?.bypassPermissionsAvailable === 'boolean') {
            useStore.setState({ bypassPermissionsAvailable: message.data.bypassPermissionsAvailable });
          }
          if (message.data?.defaultPermissionMode && isExternalPermissionMode(message.data.defaultPermissionMode)) {
            useStore.setState({ defaultPermissionMode: message.data.defaultPermissionMode });
          }
          if (message.data?.permissionMode && isExternalPermissionMode(message.data.permissionMode)) {
            state.setPermissionModeFromSystem(message.data.permissionMode, message.sessionId);
          }
          break;
        case 'sessions':
          state.setSessions(message.data);
          break;
        case 'currentSession': {
          state.setCurrentSession(message.data.sessionId);
          const wtMap = state.desktopWorkspaceState?.sessionWorktrees;
          if (wtMap) {
            const sid = message.data.sessionId;
            const bound = sid ? wtMap[sid] : undefined;
            state.setCurrentWorktree(bound && sid ? { path: bound.path, branch: bound.branch, sessionId: sid } : null);
          }
          break;
        }
        case 'reviewStats':
          state.setReviewStats(message.data.sessionId, message.data.stats);
          break;
        case 'changeLedger':
          state.setChangeLedger(message.data.sessionId, message.data.entries);
          break;
        case 'desktopWorkspaceState': {
          state.setDesktopWorkspaceState(message.data);
          const wtMap = message.data.sessionWorktrees;
          const sid = state.currentSessionId;
          if (wtMap && sid) {
            const bound = wtMap[sid];
            if (bound) {
              state.setCurrentWorktree({ path: bound.path, branch: bound.branch, sessionId: sid });
            } else if (state.currentWorktree?.sessionId === sid) {
              state.setCurrentWorktree(null);
            }
          }
          break;
        }
        case 'fileAttribution':
          if (state.viewer && state.viewer.path === message.data.path) {
            state.setViewer({ ...state.viewer, attributions: message.data.attributions });
          }
          break;
        case 'worktreeSessionCreated':
          state.setCurrentWorktree(message.data);
          break;
        case 'workspaceEntries':
          state.setWorkspaceEntries(message.data);
          break;
        case 'editorContext':
          state.setEditorContext(message.data);
          break;
        case 'prefillComposer':
          state.setComposerPrefill({ ...message.data, requestId: Date.now() });
          break;
        case 'addChatAttachment':
          state.addComposerAttachments(
            state.currentSessionId,
            message.data
              .map((a) => ({ id: getAttachmentId(a), type: a.type, name: a.name ?? '', path: a.path, content: a.content, lineRange: a.lineRange })),
          );
          break;
        case 'fileViewerContent':
          state.setViewer(message.data);
          break;
        case 'showUsage':
          state.setUsageOpen(true);
          state.fetchDailySummary();
          fetchAuditStats(() => useStore.getState());
          break;
        case 'auditStats':
          state.setAuditStats(message.data);
          break;
        case 'agentDefinitions':
          state.setAgentDefinitions(message.data);
          break;
        case 'historySessions':
          if (message.page) state.applyHistoryPage(message.data, message.page);
          else state.setHistorySessions(message.data);
          break;
        case 'historyMessages':
          // 更早一页：前插到已加载的会话，不切换视图、不关抽屉。
          if (message.page?.prepend) {
            state.prependHistoryMessages(message.sessionId, message.data, message.page);
            break;
          }
          state.loadHistorySession(
            message.sessionId,
            message.data,
            message.teamMessages,
            message.permissionMode,
            message.page,
            message.replaceLive,
          );
          state.setSessionHistoryOpen(false);
          if (state.desktopWorkspaceState?.sessionWorktrees) {
            const bound = state.desktopWorkspaceState.sessionWorktrees[message.sessionId];
            state.setCurrentWorktree(
              bound ? { path: bound.path, branch: bound.branch, sessionId: message.sessionId } : null,
            );
          }
          break;
        case 'uiLanguage':
          state.setUiLanguage(message.data.uiLanguage, 'extension');
          break;
        case 'showHistory': {
          if (message.toggle && state.sessionHistoryOpen) {
            state.setSessionHistoryOpen(false);
            break;
          }
          const requestId = state.beginHistoryRefresh();
          state.setSessionHistoryOpen(true);
          postMessage({ type: 'listHistory', offset: 0, limit: HISTORY_PAGE_SIZE, requestId });
          break;
        }
        case 'showEcosystem':
          state.setMgmtOpen(true);
          state.setMgmtTab('mcp');
          fetchEcosystemData(() => useStore.getState());
          break;
        case 'ecosystemData':
          state.setEcosystemData(message.data);
          break;
        case 'cliPlugins:state':
          state.setCliPlugins(message.data);
          break;
        case 'cliPlugins:busy':
          state.setCliPluginBusy(message.data.request);
          break;
        case 'cliPlugins:result':
          state.setCliPluginResult(message.data);
          break;
        case 'pluginRegistry:result': {
          switch (message.action) {
            case 'list':
              state.setRegistryPlugins(message.data as PluginRegistryListResult);
              break;
            case 'detail':
              state.setPluginDetail((message.data as PluginRegistryDetail | null) ?? null);
              break;
            case 'install': {
              const payload = message.data as {
                plugin?: { name?: string };
                installed?: InstalledPlugin[];
              } | null;
              if (payload?.plugin?.name) {
                state.onInstallComplete(payload.plugin.name);
              }
              if (Array.isArray(payload?.installed)) {
                state.setInstalledPlugins(payload.installed);
              }
              break;
            }
            case 'uninstall': {
              const payload = message.data as { installed?: InstalledPlugin[] } | null;
              if (Array.isArray(payload?.installed)) {
                state.setInstalledPlugins(payload.installed);
              }
              break;
            }
            case 'check-updates': {
              const payload = message.data as {
                installed?: InstalledPlugin[];
                updates?: Record<string, string>;
              } | null;
              if (Array.isArray(payload?.installed)) {
                state.setInstalledPlugins(payload.installed);
              }
              if (payload?.updates) {
                state.setAvailableUpdates(payload.updates);
              }
              break;
            }
            case 'configure':
              state.setRegistryError(null);
              break;
          }
          break;
        }
        case 'pluginRegistry:progress':
          state.setDownloadProgress(message.data);
          break;
        case 'pluginRegistry:error':
          state.setRegistryError(message.error);
          break;
        case 'showSettings':
          if (message.toggle && state.mgmtOpen) {
            state.setMgmtOpen(false);
            break;
          }
          state.setMgmtOpen(true);
          state.setMgmtTab(message.tab ?? 'providers');
          break;
        case 'openModelPicker':
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('vcoder:openModelPicker'));
          }
          break;
        case 'generalSettings':
          state.setGeneralSettings(message.data);
          break;
        case 'showAgentTeams':
          state.setTeamsOpen(true);
          break;
        case 'providerCatalog': {
          applyProviderCatalogToStore(state, message.data);
          break;
        }
        case 'error':
          state.failWorkspaceEntriesRequest();
          state.setError({
            code: 'INVALID_REQUEST',
            message: message.data?.message ?? '操作失败',
            recoverable: true,
            action: message.data?.action,
          });
          state.setLoading(false);
          break;
        case 'slashCommandHandled':
          // 宿主在本地执行了 slash 命令（无模型回合）：复位 Composer 的 loading/压缩态。
          // 排队 slash：先撤掉乐观占位（成功时 context_compacted 已整体替换列表，失败时
          // 没有替换，占位会残留）；队列还有后续消息时保持 loading，等下一轮接管。
          if (message.queueItemId) state.removeMessage(`slash-pending-${message.queueItemId}`);
          if (!message.keepLoading) state.setLoading(false);
          state.setCompacting(false);
          break;
        case 'messageAttachments': {
          // 宿主回显的 mention 附件（@terminal/@file 解析结果）：与 webview
          // 自己持有的附件按 name+path 去重合并，供用户消息卡展示。
          const { messageId, attachments } = message.data;
          const target = state.messages.find((m) => m.id === messageId);
          const existing = target?.attachments ?? [];
          const seen = new Set(existing.map((a) => `${a.name ?? ''}|${a.path ?? ''}`));
          const merged = [
            ...existing,
            ...attachments.filter((a) => !seen.has(`${a.name ?? ''}|${a.path ?? ''}`)),
          ];
          state.updateMessage(messageId, { attachments: merged });
          break;
        }
      }
    };

    const unsubscribe = subscribeHostMessages(dispatchMessage);
    // 握手必须在监听器注册之后发：宿主收到后会立刻回包（权限可用性、perf 配置）。
    if (!uiReadySentRef.current) {
      uiReadySentRef.current = true;
      const tti = measureTti();
      postMessage({ type: 'uiReady', runtimeEventEnvelopeVersions: [1, 2] });
      if (tti !== undefined) console.log(`[VCoder UI] ready, TTI: ${tti.toFixed(2)}ms`);
    }
    postMessage({ type: 'listSessions' });
    postMessage({ type: 'refreshContext' });
    postMessage({ type: 'getPerfConfig' });
    // 宿主在 resolveWebviewView/start 阶段推送的 editorContext 与 skillItems 此时可能尚无监听，挂载后主动拉取。
    postMessage({ type: 'getEditorContext' });
    postMessage({ type: 'refreshSkillItems' });
    fetchProviderCatalog(() => useStore.getState());
    // 主线程卡死时定时器不触发，心跳中断，宿主看门狗即可察觉（Perf.log 在卡死后静默）。
    postMessage({ type: 'webviewHeartbeat' });
    const heartbeat = setInterval(() => postMessage({ type: 'webviewHeartbeat' }), HEARTBEAT_INTERVAL_MS);
    return () => {
      clearInterval(heartbeat);
      unsubscribe();
      stopWebviewPerf();
    };
  }, []);
}
