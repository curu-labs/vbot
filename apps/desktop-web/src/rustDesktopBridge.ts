/**
 * Hybrid Native Rust Desktop + Cloud `agent-cored` Bridge (`vcoder-desktop` host adapter).
 *
 * - Activates ONLY when `window.__VCODER_RUST_DESKTOP__` is injected by `vcoder-desktop`
 *   (stays a 100% no-op inside legacy Electron `preload.ts`).
 * - Routes local IDE operations (Git status/diff/blame/commit/worktrees, confined File & Image
 *   Viewer, File Notes, native OS folder picker, and `portable-pty` interactive terminals via
 *   `window.vcoderDesktop.pty`) directly to `vcoder-desktop`'s Rust loopback API (`/api/desktop/*`).
 * - Routes AI Agent sessions, turns, tool approvals, questions, Cloud Sandbox VMs, and Enterprise
 *   OIDC SSO over WebSocket JSON-RPC 2.0 to Go `agent-cored` (`/ws/client`).
 */
import {
  encodeHostMessageForWire,
  normalizeLineRange,
  stampHostMessage,
  type DesktopLineAttribution,
  type DesktopWorkspaceState,
  type DiffBaseline,
  type FileViewerData,
  type HostBridgeApi,
  type HostToWebviewMessage,
  type MultiBufferDiffItem,
  type WebviewToHostWireMessage,
  type WorkspaceEntriesQuery,
  type WorkspaceEntry,
} from '@vcoder/shared';
import { isRpcRequest, type RpcRequestEnvelope } from '@vcoder/shared/rpc';
import {
  CloudBotBridgeController,
  buildWorkspaceEntriesFromFiles,
  type CloudBotBridgeOptions,
  type CloudBotConfig,
  type CloudBotSnapshot,
} from './cloudBotBridge.ts';
import type { DesktopPtyApi } from './components/inspector/inspectorUtils.ts';

export interface LocalRustBotDaemonStatus {
  runner_id: string;
  workspace_root: string;
  bot_enabled: boolean;
  connected_to_cloud: boolean;
  active_executions: number;
  cloud_ws_url: string;
}

export interface RustDesktopSnapshot {
  cloud: CloudBotSnapshot;
  localBot: LocalRustBotDaemonStatus | null;
}

declare global {
  interface Window {
    __VCODER_RUST_DESKTOP__?: Partial<CloudBotConfig> & { workspaceRoot?: string };
    vcoderDesktop?: {
      pty?: DesktopPtyApi;
    };
  }
}

const THEME_CLASSES = [
  'light',
  'dark',
  'vscode-light',
  'vscode-dark',
  'vscode-high-contrast',
  'vscode-high-contrast-light',
] as const;

function initNativeDesktopTheme(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const apply = (mode: 'light' | 'dark') => {
    const root = document.documentElement;
    if (root) {
      root.style.colorScheme = mode;
      root.classList.remove(...THEME_CLASSES);
      root.classList.add(mode, 'vcoder-desktop');
    }
    if (document.body) {
      document.body.classList.remove(...THEME_CLASSES);
      document.body.classList.add(mode, 'vcoder-desktop');
    }
  };
  const mq = window.matchMedia?.('(prefers-color-scheme: light)');
  apply(mq?.matches ? 'light' : 'dark');
  mq?.addEventListener?.('change', (ev) => apply(ev.matches ? 'light' : 'dark'));
}

export function createRustHttpPtyAdapter(
  localApiBase: string,
  fetchFn: typeof fetch = fetch.bind(globalThis),
  localApiToken = '',
): DesktopPtyApi {
  const base = localApiBase.replace(/\/+$/, '');
  const cursors = new Map<string, number>();
  const dataSubs = new Set<(id: string, data: string) => void>();
  const exitSubs = new Set<(id: string, code: number) => void>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let pollInFlight = false;

  const ensurePolling = () => {
    if (pollTimer !== null || cursors.size === 0) return;
    pollTimer = setInterval(() => {
      if (pollInFlight || cursors.size === 0) {
        if (cursors.size === 0 && pollTimer !== null) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        return;
      }
      pollInFlight = true;
      const cursorObj: Record<string, number> = {};
      for (const [id, off] of cursors) {
        cursorObj[id] = off;
      }
      void fetchFn(`${base}/api/desktop/pty/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-VCoder-Desktop-Token': localApiToken },
        body: JSON.stringify({ cursors: cursorObj }),
      })
        .then(async (res) => {
          if (!res.ok) return;
          const payload = (await res.json()) as {
            items?: Array<{
              id: string;
              data: string;
              next_offset: number;
              exited: boolean;
              exit_code?: number;
            }>;
          };
          for (const item of payload.items ?? []) {
            if (!cursors.has(item.id)) continue;
            cursors.set(item.id, item.next_offset);
            if (item.data) {
              for (const cb of dataSubs) cb(item.id, item.data);
            }
            if (item.exited) {
              cursors.delete(item.id);
              const code = item.exit_code ?? 0;
              for (const cb of exitSubs) cb(item.id, code);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          pollInFlight = false;
        });
    }, 45);
  };

  return {
    async create(shell, args, opts) {
      try {
        const res = await fetchFn(`${base}/api/desktop/pty/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-VCoder-Desktop-Token': localApiToken },
          body: JSON.stringify({
            shell: shell ?? '',
            args: args ?? [],
            cwd: opts?.cwd,
            env: opts?.env ?? {},
          }),
        });
        const data = (await res.json()) as {
          id?: string;
          mode?: 'pty' | 'pipe';
          cwd?: string;
          error?: string;
        };
        if (data.id) {
          cursors.set(data.id, 0);
          ensurePolling();
        }
        return data;
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },
    write(id, data) {
      void fetchFn(`${base}/api/desktop/pty/write`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-VCoder-Desktop-Token': localApiToken },
        body: JSON.stringify({ id, data }),
      }).catch(() => {});
    },
    resize(id, cols, rows) {
      void fetchFn(`${base}/api/desktop/pty/resize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-VCoder-Desktop-Token': localApiToken },
        body: JSON.stringify({ id, cols, rows }),
      }).catch(() => {});
    },
    kill(id) {
      cursors.delete(id);
      void fetchFn(`${base}/api/desktop/pty/kill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-VCoder-Desktop-Token': localApiToken },
        body: JSON.stringify({ id }),
      }).catch(() => {});
    },
    onData(cb) {
      dataSubs.add(cb);
      return () => {
        dataSubs.delete(cb);
      };
    },
    onExit(cb) {
      exitSubs.add(cb);
      return () => {
        exitSubs.delete(cb);
      };
    },
  };
}

class LocalDesktopApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class RustDesktopHostController {
  readonly cloud: CloudBotBridgeController;
  private readonly localApiBase: string;
  private readonly fetchFn: typeof fetch;
  private readonly emitToUi: (wireMessage: unknown) => void;
  private localBot: LocalRustBotDaemonStatus | null = null;
  private cachedSnapshot: RustDesktopSnapshot | null = null;
  private listeners = new Set<() => void>();
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private ssoPollTimer: ReturnType<typeof setInterval> | null = null;
  private ssoWatchUntil = 0;
  private workspaceGeneration = 0;
  private updatingCloudConnection = false;

  constructor(
    localApiBase: string,
    cloudOptions: CloudBotBridgeOptions = {},
  ) {
    this.localApiBase = localApiBase.replace(/\/+$/, '');
    this.fetchFn =
      cloudOptions.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : fetch);
    const rawEmit =
      cloudOptions.emitToUi ??
      ((wireMessage: unknown) => {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new MessageEvent('message', { data: wireMessage }));
        }
      });

    // Intercept cloud `session_complete` & `file_change` wire events so local Git badges refresh automatically!
    this.emitToUi = (wireMessage: unknown) => {
      rawEmit(wireMessage);
      if (typeof wireMessage === 'object' && wireMessage !== null) {
        const rec = wireMessage as {
          type?: string;
          data?: { type?: string; event?: { type?: string } };
        };
        const evtType = rec.data?.type ?? rec.data?.event?.type;
        if (
          rec.type === 'runtimeEvent' &&
          (evtType === 'session_complete' || evtType === 'file_change')
        ) {
          void this.refreshLocalWorkspaceState();
        }
      }
    };

    this.cloud = new CloudBotBridgeController({
      ...cloudOptions,
      emitToUi: this.emitToUi,
      suppressWorkspaceState: true,
      persistConfig: false,
    });
    this.cloud.subscribe(() => this.notify());

    if (cloudOptions.autoConnect !== false) {
      const initialAuth = cloudOptions.initialConfig?.authToken ?? '';
      const resolvedAuth = this.cloud.getSnapshot().config.authToken;
      if (!initialAuth && resolvedAuth) {
        void this.updateCloudConnection({
          serverUrl: this.cloud.getSnapshot().config.serverUrl,
          authToken: resolvedAuth,
        }).catch(() => {});
      }
      void this.pollLocalBotStatus();
      this.statusTimer = setInterval(() => void this.pollLocalBotStatus(), 3_000);
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): RustDesktopSnapshot {
    if (!this.cachedSnapshot) {
      this.cachedSnapshot = {
        cloud: this.cloud.getSnapshot(),
        localBot: this.localBot,
      };
    }
    return this.cachedSnapshot;
  }

  private notify(): void {
    this.cachedSnapshot = null;
    for (const fn of this.listeners) fn();
  }

  dispose(): void {
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.ssoPollTimer) clearInterval(this.ssoPollTimer);
    this.cloud.dispose();
  }

  private sendHostMessage(msg: HostToWebviewMessage): void {
    this.emitToUi(stampHostMessage(encodeHostMessageForWire(msg, 2)));
  }

  private async callLocalJson<T>(path: string, body?: unknown): Promise<T> {
    const res = await this.fetchFn(`${this.localApiBase}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VCoder-Desktop-Token': this.cloud.getSnapshot().config.localDesktopApiToken ?? '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      let message = text || `Local Desktop API ${path} returned ${res.status}`;
      try {
        const body = JSON.parse(text) as { error?: unknown };
        if (typeof body.error === 'string') message = body.error;
      } catch { /* retain plain-text server errors */ }
      throw new LocalDesktopApiError(res.status, message);
    }
    return (await res.json()) as T;
  }

  async pollLocalBotStatus(): Promise<void> {
    const generation = this.workspaceGeneration;
    try {
      const st = await this.callLocalJson<LocalRustBotDaemonStatus>('/api/desktop/status');
      if (generation !== this.workspaceGeneration) return;
      this.localBot = st;
      if (
        !this.updatingCloudConnection &&
        (!this.cloud.getSnapshot().config.authToken || Date.now() < this.ssoWatchUntil)
      ) {
        await this.syncAuthFromDesktopHost();
      }
      this.notify();
    } catch {
      // ignore
    }
  }

  private async syncAuthFromDesktopHost(): Promise<boolean> {
    try {
      const cfg = await this.callLocalJson<{
        serverUrl?: string;
        authToken?: string;
        selectedRunnerId?: string;
      }>('/api/desktop/config');
      const cur = this.cloud.getSnapshot().config;
      if (
        typeof cfg.authToken === 'string' &&
        cfg.authToken.trim() !== '' &&
        (cfg.authToken !== cur.authToken || (cfg.serverUrl && cfg.serverUrl !== cur.serverUrl))
      ) {
        this.ssoWatchUntil = 0;
        if (this.ssoPollTimer) {
          clearInterval(this.ssoPollTimer);
          this.ssoPollTimer = null;
        }
        this.cloud.replaceConnectionConfig({
          serverUrl: cfg.serverUrl || cur.serverUrl,
          authToken: cfg.authToken,
          selectedRunnerId: cfg.selectedRunnerId || cur.selectedRunnerId,
        });
        this.notify();
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  async startDesktopSso(serverUrl?: string): Promise<void> {
    const targetServer = (serverUrl ?? this.cloud.getSnapshot().config.serverUrl).trim();
    const res = await this.callLocalJson<{ loginUrl: string; nonce: string }>(
      '/api/desktop/sso/start',
      { serverUrl: targetServer },
    );
    this.ssoWatchUntil = Date.now() + 180_000;
    if (this.ssoPollTimer) clearInterval(this.ssoPollTimer);
    this.ssoPollTimer = setInterval(() => {
      if (Date.now() >= this.ssoWatchUntil) {
        if (this.ssoPollTimer) {
          clearInterval(this.ssoPollTimer);
          this.ssoPollTimer = null;
        }
        return;
      }
      void this.syncAuthFromDesktopHost();
      void this.pollLocalBotStatus();
    }, 900);
    if (typeof window !== 'undefined' && res.loginUrl) {
      window.location.assign(res.loginUrl);
    }
  }

  async updateCloudConnection(config: Pick<CloudBotConfig, 'serverUrl' | 'authToken'>): Promise<void> {
    if (this.updatingCloudConnection) throw new Error('A cloud connection update is already in progress');
    this.updatingCloudConnection = true;
    try {
      const result = await this.callLocalJson<{
        serverUrl: string;
        authToken: string;
        status: LocalRustBotDaemonStatus;
      }>('/api/desktop/connection', config);
      const previous = this.cloud.getSnapshot();
      const changed = result.serverUrl !== previous.config.serverUrl || result.authToken !== previous.config.authToken;
      this.workspaceGeneration += 1;
      this.localBot = result.status;
      if (changed) {
        this.cloud.replaceConnectionConfig({
          serverUrl: result.serverUrl,
          authToken: result.authToken,
          selectedRunnerId: result.status.runner_id,
        });
      } else if (previous.connectionStatus !== 'connected') {
        this.cloud.connect();
      }
      this.cloud.clearPersistedAuthToken();
      this.notify();
    } finally {
      this.updatingCloudConnection = false;
    }
  }

  async toggleLocalBot(): Promise<void> {
    const target = !(this.localBot?.bot_enabled ?? true);
    const st = await this.callLocalJson<LocalRustBotDaemonStatus>('/api/desktop/toggle-bot', {
      enabled: target,
    });
    this.localBot = st;
    this.notify();
    setTimeout(() => void this.cloud.refreshRunners(), 350);
  }

  async refreshLocalWorkspaceState(): Promise<void> {
    try {
      const state = await this.callLocalJson<DesktopWorkspaceState>('/api/desktop/workspace-state');
      this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
    } catch {
      // ignore
    }
  }

  async fetchLocalWorkspaceEntries(params: WorkspaceEntriesQuery = {}): Promise<WorkspaceEntry[]> {
    try {
      const res = await this.callLocalJson<{ files?: string[]; dirs?: string[] }>('/api/desktop/workspace-files');
      const files = Array.isArray(res.files) ? res.files : [];
      const dirs = Array.isArray(res.dirs) ? res.dirs : [];
      const root = this.localBot?.workspace_root ?? '';
      return buildWorkspaceEntriesFromFiles(files, root, params, dirs);
    } catch {
      return [];
    }
  }

  async refreshLocalWorkspaceEntries(): Promise<WorkspaceEntry[]> {
    const entries = await this.fetchLocalWorkspaceEntries({ recursive: true });
    this.sendHostMessage({ type: 'workspaceEntries', data: entries });
    return entries;
  }

  createHostBridgeApi(): HostBridgeApi {
    const cloudApi = this.cloud.createHostBridgeApi();
    return {
      postMessage: (msg: unknown) => {
        void this.routeOutbound(msg, cloudApi);
      },
      getState: () => cloudApi.getState(),
      setState: (s: unknown) => cloudApi.setState(s),
      getCapabilities: () => ({}),
    };
  }

  private isTargetingLocalDesktopRunner(): boolean {
    const sel = this.cloud.getSnapshot().config.selectedRunnerId;
    if (!sel || !this.localBot) return true;
    return sel === this.localBot.runner_id;
  }

  private async routeOutbound(rawMsg: unknown, cloudApi: HostBridgeApi): Promise<void> {
    const forwardToCloud = () => cloudApi.postMessage(rawMsg as WebviewToHostWireMessage);
    // Intercept local `getWorkspaceEntries` RPC when targeting local Desktop workspace
    if (isRpcRequest(rawMsg)) {
      const req = rawMsg as RpcRequestEnvelope;
      if (req.method === 'getWorkspaceEntries' && this.isTargetingLocalDesktopRunner()) {
        const entries = await this.fetchLocalWorkspaceEntries((req.params ?? {}) as WorkspaceEntriesQuery);
        this.sendHostMessage({ type: 'rpc:res', id: req.id, ok: true, result: entries });
        return;
      }
      if (req.method === 'pickAttachments' && this.isTargetingLocalDesktopRunner()) {
        this.sendHostMessage({ type: 'rpc:res', id: req.id, ok: true, result: { attachments: [], rejected: [] } });
        return;
      }
      forwardToCloud();
      return;
    }

    if (typeof rawMsg !== 'object' || rawMsg === null) return;
    const msg = rawMsg as Record<string, unknown>;
    const type = typeof msg.type === 'string' ? msg.type : '';

    try {
      switch (type) {
        case 'getDesktopWorkspaceState':
        case 'refreshContext':
          await this.refreshLocalWorkspaceState();
          void this.refreshLocalWorkspaceEntries();
          return;

        case 'getWorkspaceEntries':
          if (this.isTargetingLocalDesktopRunner()) {
            const entries = await this.fetchLocalWorkspaceEntries({
              query: typeof msg.query === 'string' ? msg.query : undefined,
              recursive: msg.recursive === true,
            });
            this.sendHostMessage({ type: 'workspaceEntries', data: entries });
            return;
          }
          forwardToCloud();
          return;

        case 'executeCommand':
          if (msg.command === 'desktop.selectWorkspace') {
            const res = await this.callLocalJson<{
              selected?: boolean;
              status?: LocalRustBotDaemonStatus;
              workspaceState?: DesktopWorkspaceState;
            }>('/api/desktop/select-workspace', {});
            if (res.selected && res.workspaceState) {
              this.workspaceGeneration += 1;
              this.cloud.resetActiveSession();
              if (res.status) {
                this.cloud.selectRunner(res.status.runner_id);
                this.localBot = res.status;
              }
              this.notify();
              this.sendHostMessage({ type: 'desktopWorkspaceState', data: res.workspaceState });
              void this.refreshLocalWorkspaceEntries();
            }
            return;
          }
          forwardToCloud();
          return;

        case 'switchWorkspace': {
          const path = typeof msg.path === 'string' ? msg.path : '';
          if (!path) return;
          const res = await this.callLocalJson<{
            status: LocalRustBotDaemonStatus;
            workspaceState: DesktopWorkspaceState;
          }>('/api/desktop/switch-workspace', { workspace_root: path });
          this.workspaceGeneration += 1;
          this.cloud.resetActiveSession();
          this.cloud.selectRunner(res.status.runner_id);
          this.localBot = res.status;
          this.notify();
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: res.workspaceState });
          void this.refreshLocalWorkspaceEntries();
          return;
        }

        case 'removeRecentProject': {
          const path = typeof msg.path === 'string' ? msg.path : '';
          const state = await this.callLocalJson<DesktopWorkspaceState>(
            '/api/desktop/remove-recent-project',
            { path },
          );
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'openProjectThread': {
          const projectPath = typeof msg.projectPath === 'string' ? msg.projectPath : '';
          if (projectPath && projectPath !== this.localBot?.workspace_root) {
            const res = await this.callLocalJson<{
              status: LocalRustBotDaemonStatus;
              workspaceState: DesktopWorkspaceState;
            }>('/api/desktop/switch-workspace', { workspace_root: projectPath });
            this.workspaceGeneration += 1;
            this.cloud.resetActiveSession();
            this.cloud.selectRunner(res.status.runner_id);
            this.localBot = res.status;
            this.notify();
            this.sendHostMessage({ type: 'desktopWorkspaceState', data: res.workspaceState });
          }
          if (msg.createNew) {
            if (typeof msg.worktreeName === 'string' && msg.worktreeName.trim()) {
              await this.routeOutbound(
                { type: 'createWorktreeSession', name: msg.worktreeName },
                cloudApi,
              );
            } else {
              cloudApi.postMessage({ type: 'newSession' });
            }
          } else if (typeof msg.sessionId === 'string' && msg.sessionId) {
            cloudApi.postMessage({ type: 'loadHistory', sessionId: msg.sessionId });
          }
          return;
        }

        case 'openFile':
        case 'readFile': {
          if (!this.isTargetingLocalDesktopRunner()) {
            forwardToCloud();
            return;
          }
          const path = typeof msg.path === 'string' ? msg.path : '';
          const lineRange = normalizeLineRange(msg.lineRange);
          const data = await this.callLocalJson<FileViewerData>('/api/desktop/viewer/file', {
            path,
            line_range: lineRange,
          });
          if (type === 'openFile') {
            this.sendHostMessage({ type: 'fileViewerContent', data });
          } else {
            this.sendHostMessage({
              type: 'fileContent',
              data: {
                path: data.path,
                content: data.content ?? null,
                error: Boolean(data.error),
              },
            });
          }
          return;
        }

        case 'openDiff': {
          if (!this.isTargetingLocalDesktopRunner()) {
            forwardToCloud();
            return;
          }
          const path = typeof msg.path === 'string' ? msg.path : '';
          const data = await this.callLocalJson<FileViewerData>('/api/desktop/viewer/diff', {
            path,
            baseline: msg.baseline,
            diff: msg.diff,
          });
          this.sendHostMessage({ type: 'fileViewerContent', data });
          return;
        }

        case 'getMultiBufferDiffs': {
          const baseline = (typeof msg.baseline === 'string' ? msg.baseline : 'head') as DiffBaseline;
          const res = await this.callLocalJson<{
            baseline: DiffBaseline;
            files: MultiBufferDiffItem[];
          }>('/api/desktop/multi-buffer-diffs', {
            baseline,
            paths: msg.paths,
          });
          this.sendHostMessage({
            type: 'multiBufferDiffs',
            data: res,
            files: res.files,
          });
          return;
        }

        case 'getFileAttribution': {
          const path = typeof msg.path === 'string' ? msg.path : '';
          const res = await this.callLocalJson<{
            path: string;
            attributions: DesktopLineAttribution[];
          }>('/api/desktop/file-attribution', { path });
          this.sendHostMessage({ type: 'fileAttribution', data: res });
          return;
        }

        case 'addFileNote': {
          const path = typeof msg.path === 'string' ? msg.path : '';
          const lr = normalizeLineRange(msg.lineRange) ?? [1, 1];
          const text = typeof msg.text === 'string' ? msg.text : '';
          const state = await this.callLocalJson<DesktopWorkspaceState>('/api/desktop/notes/add', {
            path,
            line_range: lr,
            text,
            kind: msg.kind,
            session_id: msg.sessionId,
          });
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'removeFileNote': {
          const noteId = typeof msg.noteId === 'string' ? msg.noteId : '';
          const state = await this.callLocalJson<DesktopWorkspaceState>(
            '/api/desktop/notes/remove',
            { note_id: noteId },
          );
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'setThreadArchived': {
          const state = await this.callLocalJson<DesktopWorkspaceState>(
            '/api/desktop/thread-archive',
            {
              session_id: msg.sessionId,
              archived: Boolean(msg.archived),
            },
          );
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'commitWorkspaceChanges': {
          const res = await this.callLocalJson<{
            ok: boolean;
            error?: string;
            workspaceState: DesktopWorkspaceState;
          }>('/api/desktop/git/commit', {
            message: msg.message,
            cwd: msg.cwd,
          });
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: res.workspaceState });
          if (!res.ok && res.error) {
            this.sendHostMessage({ type: 'error', data: { message: res.error } });
          }
          return;
        }

        case 'discardThreadChanges': {
          try {
            const state = await this.callLocalJson<DesktopWorkspaceState>('/api/desktop/git/discard', {});
            this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          } catch (error) {
            if (!(error instanceof LocalDesktopApiError) || error.status !== 501) throw error;
            // Workspace action failures must not terminate an unrelated live AI turn.
            const state = await this.callLocalJson<DesktopWorkspaceState>('/api/desktop/workspace-state');
            this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          }
          return;
        }

        case 'createWorktreeSession': {
          const expectedRunnerId = this.cloud.getSnapshot().config.selectedRunnerId;
          const generation = this.workspaceGeneration;
          const isCurrent = () => generation === this.workspaceGeneration
            && expectedRunnerId === this.cloud.getSnapshot().config.selectedRunnerId
            && (!this.localBot || this.localBot.runner_id === expectedRunnerId);
          try {
            const created = await this.cloud.callCloudRpc<{ session_id: string }>('session.create', {
              runner_id: expectedRunnerId,
              model: this.cloud.getSnapshot().config.defaultModel,
            });
            if (!isCurrent()) return;
            const wt = await this.callLocalJson<{
              path: string;
              branch: string;
              workspaceState: DesktopWorkspaceState;
            }>('/api/desktop/worktree/create', {
              name: msg.name,
              session_id: created.session_id,
              expected_runner_id: expectedRunnerId,
            });
            if (!isCurrent()) return;
            this.sendHostMessage({ type: 'desktopWorkspaceState', data: wt.workspaceState });
            this.sendHostMessage({
              type: 'worktreeSessionCreated',
              data: { path: wt.path, branch: wt.branch, sessionId: created.session_id },
            });
            await this.cloud.refreshSessions();
            if (!isCurrent()) return;
            await this.cloud.openSession(created.session_id);
          } catch (error) {
            // A late result belongs to the workspace that initiated this action.
            // In particular, never end the new workspace's turn with a global error.
            if (!isCurrent() || (error instanceof LocalDesktopApiError && error.status === 409)) return;
            throw error;
          }
          return;
        }

        case 'cleanupWorktree': {
          const state = await this.callLocalJson<DesktopWorkspaceState>(
            '/api/desktop/worktree/cleanup',
            {
              path: msg.path,
              force: Boolean(msg.force),
            },
          );
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'syncWorktreeToMain': {
          const state = await this.callLocalJson<DesktopWorkspaceState>(
            '/api/desktop/worktree/sync',
            { branch: msg.branch },
          );
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'attachWorktree': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) ||
            this.cloud.getSnapshot().activeSessionId ||
            '';
          const state = await this.callLocalJson<DesktopWorkspaceState>(
            '/api/desktop/worktree/attach',
            {
              session_id: sid,
              worktree_path: msg.worktreePath,
              branch: msg.branch,
            },
          );
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'detachWorktree': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) ||
            this.cloud.getSnapshot().activeSessionId ||
            '';
          const state = await this.callLocalJson<DesktopWorkspaceState>(
            '/api/desktop/worktree/detach',
            { session_id: sid },
          );
          this.sendHostMessage({ type: 'desktopWorkspaceState', data: state });
          return;
        }

        case 'openFileExternal':
          await this.callLocalJson('/api/desktop/os/open', { path: msg.path, reveal: false });
          return;

        case 'revealInExplorer':
          await this.callLocalJson('/api/desktop/os/open', { path: msg.fsPath, reveal: true });
          return;

        default:
          forwardToCloud();
          return;
      }
    } catch (err) {
      this.sendHostMessage({
        type: 'error',
        data: { message: err instanceof Error ? err.message : String(err) },
      });
    }
  }
}

let activeRustDesktopController: RustDesktopHostController | null = null;

export function getRustDesktopController(): RustDesktopHostController | null {
  return activeRustDesktopController;
}

/**
 * Installs `window.acquireVsCodeApi` and `window.vcoderDesktop.pty` when hosted inside
 * the native Rust `vcoder-desktop` shell (leaving Electron preload untouched when absent).
 */
export function installRustDesktopBridgeIfPresent(): RustDesktopHostController | null {
  if (activeRustDesktopController) return activeRustDesktopController;
  if (typeof window === 'undefined' || !window.__VCODER_RUST_DESKTOP__) {
    return null;
  }

  initNativeDesktopTheme();

  const injected = window.__VCODER_RUST_DESKTOP__;
  const localApiUrl = injected.localDesktopApiUrl || window.location.origin;

  const controller = new RustDesktopHostController(localApiUrl, {
    initialConfig: {
      ...injected,
      desktopMode: true,
      localDesktopApiUrl: localApiUrl,
    },
  });
  activeRustDesktopController = controller;

  const api = controller.createHostBridgeApi();
  (globalThis as unknown as { acquireVsCodeApi: () => HostBridgeApi }).acquireVsCodeApi = () => api;
  window.vcoderDesktop = {
    ...window.vcoderDesktop,
    pty: createRustHttpPtyAdapter(localApiUrl, fetch.bind(globalThis), injected.localDesktopApiToken),
  };

  return controller;
}
