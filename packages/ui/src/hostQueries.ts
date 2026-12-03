/**
 * Typed RPC queries for Host → Webview state hydration (`@vcoder/shared/rpc`).
 *
 * Uses `bridge.rpc.request(...)` as the primary request/response channel and
 * falls back to `bridge.postMessage(...)` only when `bridge.rpc` is omitted by
 * partial unit-test mocks of `@vcoder/ui/bridge`.
 */
import type { AuditStatsData, EcosystemData, ProviderCatalogData, WorkspaceEntriesQuery, WorkspaceEntry } from '@vcoder/shared';
import * as bridge from './bridge';
import type { AppStore } from './store/slices/types';

function getRpcClient(): typeof bridge.rpc | undefined {
  try {
    return typeof bridge.rpc?.request === 'function' ? bridge.rpc : undefined;
  } catch {
    return undefined;
  }
}

export function applyProviderCatalogToStore(
  state: Pick<AppStore, 'setProviderCatalog' | 'setMgmtOpen' | 'setMgmtTab'>,
  data: ProviderCatalogData,
): void {
  state.setProviderCatalog(data);
  const activeCatalogEntry = data.providers.find(
    (entry) => entry.id === data.activeProvider,
  );
  if (
    data.openSettings ||
    !activeCatalogEntry ||
    activeCatalogEntry.credentialSource === null
  ) {
    state.setMgmtOpen(true);
    state.setMgmtTab('providers');
  }
}

export function fetchProviderCatalog(
  getStore: () => Pick<AppStore, 'setProviderCatalog' | 'setMgmtOpen' | 'setMgmtTab'>,
): void {
  const rpc = getRpcClient();
  if (rpc) {
    const pending = rpc.request('getProviderCatalog', {});
    if (pending && typeof pending.then === 'function') {
      void pending
        .then((catalog: ProviderCatalogData | undefined) => {
          if (catalog) applyProviderCatalogToStore(getStore(), catalog);
        })
        .catch(() => {});
    }
    return;
  }
  bridge.postMessage({ type: 'getProviderCatalog' });
}

export function fetchEcosystemData(
  getStore: () => Pick<AppStore, 'setEcosystemData'>,
): void {
  const rpc = getRpcClient();
  if (rpc) {
    const pending = rpc.request('getEcosystemData', {});
    if (pending && typeof pending.then === 'function') {
      void pending
        .then((data: EcosystemData | undefined) => {
          if (data) getStore().setEcosystemData(data);
        })
        .catch(() => {});
    }
    return;
  }
  bridge.postMessage({ type: 'getEcosystemData' });
}

/** 填充文件树/全局搜索共用的完整工作区列表；提及菜单使用独立的 searchWorkspaceEntries。 */
export function fetchWorkspaceEntries(
  getStore: () => Pick<AppStore, 'setWorkspaceEntries' | 'failWorkspaceEntriesRequest'>,
  params: WorkspaceEntriesQuery = { recursive: true },
): void {
  const rpc = getRpcClient();
  if (rpc) {
    const pending = rpc.request('getWorkspaceEntries', params);
    if (pending && typeof pending.then === 'function') {
      void pending
        .then((entries: WorkspaceEntry[] | undefined) => {
          if (Array.isArray(entries)) getStore().setWorkspaceEntries(entries);
        })
        .catch(() => {
          getStore().failWorkspaceEntriesRequest();
        });
    }
    return;
  }
  bridge.postMessage({ type: 'getWorkspaceEntries', ...params });
}

/** @ 提及动态检索：按 query 向宿主查询工作区条目；无 RPC 通道或失败时返回空列表。 */
export async function searchWorkspaceEntries(query: string): Promise<WorkspaceEntry[]> {
  const rpc = getRpcClient();
  if (!rpc) return [];
  try {
    const entries = await rpc.request('getWorkspaceEntries', { query });
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

export function fetchAuditStats(
  getStore: () => Pick<AppStore, 'setAuditStats'>,
): void {
  const rpc = getRpcClient();
  if (rpc) {
    const pending = rpc.request('getAuditStats', {});
    if (pending && typeof pending.then === 'function') {
      void pending
        .then((stats: AuditStatsData | null | undefined) => {
          if (stats) getStore().setAuditStats(stats);
        })
        .catch(() => {});
    }
    return;
  }
  bridge.postMessage({ type: 'getAuditStats' });
}
