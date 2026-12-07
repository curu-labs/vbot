/**
 * Cloud Bot Host Bridge (`acquireVsCodeApi` implementation over WebSocket JSON-RPC 2.0)
 *
 * Connects `@vcoder/ui` directly to Go `services/agent-core` (`agent-cored` `/ws/client`),
 * enabling both the Web Bot (browser SPA) and the Rust Desktop Bot Shell (`vcoder-desktop`)
 * to share 100% of `@vcoder/ui` components, Zustand state slices, and diff/approval UX
 * without duplicating message routers.
 */
import {
  encodeHostMessageForWire,
  getDiffLineStats,
  stampHostMessage,
  type ChangeLedgerEntry,
  type ConfirmationType,
  type DesktopWorkspaceState,
  type EcosystemData,
  type FileViewerData,
  type HistoryChatMessage,
  type HistoryContentBlock,
  type HistorySession,
  type HistoryToolCall,
  type HostBridgeApi,
  type HostToWebviewMessage,
  type PermissionMode,
  type ProviderCatalogData,
  type RuntimeEvent,
  type Session,
  type UserQuestion,
  type WorkspaceEntriesQuery,
  type WorkspaceEntry,
} from '@vcoder/shared';
import { isRpcRequest, type RpcErrorCode, type RpcRequestEnvelope } from '@vcoder/shared/rpc';

/**
 * Derives `WorkspaceEntry[]` (folders + files) from a runner's flat relative file list,
 * matching `DesktopRuntime.listWorkspaceEntries` semantics:
 * - Empty query without `recursive: true` returns only root-level entries (folders first, sorted).
 * - Non-empty query or `recursive: true` returns matching folders followed by matching files.
 */
export function buildWorkspaceEntriesFromFiles(
  filePaths: readonly string[],
  rootPath: string,
  params: WorkspaceEntriesQuery = {},
  dirPaths: readonly string[] = [],
): WorkspaceEntry[] {
  const cleanRoot = rootPath.replace(/[\\/]+$/, '');
  const q = params.query?.trim().toLowerCase() ?? '';
  const matches = (rel: string) => !q || rel.toLowerCase().includes(q);
  const makeEntry = (relativePath: string, type: WorkspaceEntry['type']): WorkspaceEntry => ({
    name: relativePath.slice(relativePath.lastIndexOf('/') + 1),
    path: cleanRoot ? `${cleanRoot}/${relativePath}` : relativePath,
    relativePath,
    type,
  });

  const normalizedFiles: string[] = [];
  const seenFiles = new Set<string>();
  const allFolders = new Set<string>();
  for (const rawDir of dirPaths) {
    if (typeof rawDir !== 'string') continue;
    const relDir = rawDir.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!relDir) continue;
    allFolders.add(relDir);
    for (let slash = relDir.indexOf('/'); slash > 0; slash = relDir.indexOf('/', slash + 1)) {
      allFolders.add(relDir.slice(0, slash));
    }
  }
  for (const raw of filePaths) {
    if (typeof raw !== 'string') continue;
    const rel = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!rel || seenFiles.has(rel)) continue;
    seenFiles.add(rel);
    normalizedFiles.push(rel);
    for (let slash = rel.indexOf('/'); slash > 0; slash = rel.indexOf('/', slash + 1)) {
      allFolders.add(rel.slice(0, slash));
    }
  }

  if (!q && !params.recursive) {
    const rootEntries: WorkspaceEntry[] = [];
    for (const dir of allFolders) {
      if (!dir.includes('/')) rootEntries.push(makeEntry(dir, 'folder'));
    }
    for (const rel of normalizedFiles) {
      if (!rel.includes('/')) rootEntries.push(makeEntry(rel, 'file'));
    }
    return rootEntries.sort((a, b) =>
      a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name),
    );
  }

  const folders = Array.from(allFolders)
    .filter(matches)
    .sort((a, b) => a.localeCompare(b))
    .map((dir) => makeEntry(dir, 'folder'));
  const files = normalizedFiles
    .filter(matches)
    .sort((a, b) => a.localeCompare(b))
    .map((rel) => makeEntry(rel, 'file'));
  return [...folders, ...files];
}

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface CloudBotConfig {
  /** Base HTTP(S) or WS(S) URL of `agent-cored`, e.g. `http://127.0.0.1:8787` */
  serverUrl: string;
  /** Enterprise user JWT or `org:user` dev token */
  authToken: string;
  /** Target execution Runner ID (`desktop-...` or `vm-...`) */
  selectedRunnerId: string;
  /** Default LLM model ID */
  defaultModel: string;
  /** True when hosted inside `vcoder-desktop` native shell */
  desktopMode?: boolean;
  /** Local loopback control API exposed by `vcoder-desktop` for Bot daemon controls */
  localDesktopApiUrl?: string;
  /** Ephemeral native-shell capability; never persisted or sent to the cloud. */
  localDesktopApiToken?: string;
}

export interface CloudRunnerSummary {
  runner_id: string;
  mode: 'desktop' | 'desktop_local' | 'vm' | 'cloud_vm';
  hostname: string;
  os: string;
  arch: string;
  workspace_root: string;
  capabilities?: string[];
  last_seen_ms: number;
}

export interface CloudSessionSummary {
  session_id: string;
  title: string;
  runner_id: string;
  model: string;
  permission_mode: string;
  turn_status: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface CloudContentBlock {
  type: 'text' | 'tool_use' | 'tool_result';
  text?: string;
  tool_call_id?: string;
  tool_name?: string;
  input?: Record<string, unknown>;
  content?: string;
  is_error?: boolean;
}

interface CloudStreamedThinkingPart {
  block_index: number;
  text_offset: number;
  text: string;
}

interface CloudTranscriptEntry {
  id: string;
  session_id: string;
  turn_id?: string;
  event_seq?: number;
  parent_id?: string;
  role: 'user' | 'assistant' | 'system';
  subtype?: string;
  blocks: CloudContentBlock[];
  streamed_thinking?: CloudStreamedThinkingPart[];
  created_at_ms: number;
}

interface CloudTodoItem {
  content: string;
  activeForm?: string;
  status: 'pending' | 'in_progress' | 'completed';
}

interface CloudPendingGate {
  gate_id: string;
  gate_kind: string;
  turn_id: string;
  tool_call_id: string;
  tool_name: string;
  reason?: string;
  arguments?: Record<string, unknown>;
  outbound_request?: Record<string, unknown>;
  completed_results?: CloudContentBlock[];
  remaining_calls?: Array<{
    id: string;
    name: string;
    arguments?: Record<string, unknown>;
  }>;
}

interface CloudQueuedMessage {
  id: string;
  prompt: string;
  priority: string;
}

interface CloudChangeLedgerItem {
  path: string;
  change_type: 'created' | 'modified' | 'deleted';
  added: number;
  removed: number;
  timestamp_ms: number;
  updated_at_ms: number;
}

interface CloudChangeCheckpoint {
  turn_id: string;
  files: Record<string, { entry?: CloudChangeLedgerItem; diff?: string }>;
}

interface CloudChangesSnapshot {
  ledger?: CloudChangeLedgerItem[];
  diffs?: Record<string, string>;
  checkpoints?: CloudChangeCheckpoint[];
}

interface CloudSessionHistoryResponse {
  session?: {
    runner_id?: string;
    model?: string;
    permission_mode?: PermissionMode;
    active_turn_id?: string;
    turn_status?: string;
  };
  entries?: CloudTranscriptEntry[];
  todos?: CloudTodoItem[];
  last_seq?: number;
  pending_gate?: CloudPendingGate | null;
  queue?: CloudQueuedMessage[];
  changes?: CloudChangesSnapshot;
  inflight_events?: CloudSessionEvent[];
}

interface CloudSessionEvent {
  session_id: string;
  turn_id: string;
  seq: number;
  timestamp_ms: number;
  kind: string;
  payload: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface CloudSandboxSummary {
  sandbox_id: string;
  org_id: string;
  owner_user_id: string;
  driver: string;
  status: 'provisioning' | 'ready' | 'stopped' | 'terminated';
  persistent?: boolean;
  repo_url?: string;
  git_branch?: string;
  workspace_dir: string;
  created_at_ms: number;
  last_active_ms: number;
  expires_at_ms: number;
}

export interface CloudAuthState {
  ssoEnabled: boolean;
  devLoginEnabled: boolean;
  providerName: string;
  authRequired: boolean;
  sandboxPoolReady: boolean;
  orgId: string | null;
  userId: string | null;
  displayName: string | null;
  email: string | null;
}

export interface CloudBotSnapshot {
  connectionStatus: ConnectionStatus;
  lastError: string | null;
  config: CloudBotConfig;
  auth: CloudAuthState;
  runners: CloudRunnerSummary[];
  sandboxes: CloudSandboxSummary[];
  sessions: CloudSessionSummary[];
  activeSessionId: string | null;
}

export interface CloudBotBridgeOptions {
  initialConfig?: Partial<CloudBotConfig>;
  createSocket?: (wsUrl: string) => SocketLike;
  emitToUi?: (wireMessage: unknown) => void;
  fetchImpl?: typeof fetch;
  autoConnect?: boolean;
  /** Native hosts persist connection credentials outside browser storage. */
  persistConfig?: boolean;
  /** Suppresses synthetic cloud `desktopWorkspaceState` when hosted inside `RustDesktopHostController`. */
  suppressWorkspaceState?: boolean;
}

const STORAGE_KEY = 'vcoder.cloudBot.config.v1';
const WS_OPEN = 1;

declare global {
  interface Window {
    __VCODER_BOT_CONFIG__?: Partial<CloudBotConfig>;
  }
}

export function resolveInitialCloudBotConfig(overrides?: Partial<CloudBotConfig>): CloudBotConfig {
  let persisted: Partial<CloudBotConfig> = {};
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) persisted = JSON.parse(raw) as Partial<CloudBotConfig>;
    } catch {
      // ignore storage read errors
    }
  }

  const injected =
    typeof window !== 'undefined' && window.__VCODER_BOT_CONFIG__
      ? window.__VCODER_BOT_CONFIG__
      : {};

  const queryCfg: Partial<CloudBotConfig> = {};
  if (typeof window !== 'undefined' && window.location?.search) {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('server')) queryCfg.serverUrl = sp.get('server')!;
    if (sp.get('token')) queryCfg.authToken = sp.get('token')!;
    if (sp.get('runner')) queryCfg.selectedRunnerId = sp.get('runner')!;
    if (sp.get('model')) queryCfg.defaultModel = sp.get('model')!;
  }

  // Consume SSO redirect fragment `#vcoder_jwt=...` and strip it from the address bar immediately
  let hashToken: string | undefined;
  if (typeof window !== 'undefined' && window.location?.hash?.startsWith('#')) {
    const hp = new URLSearchParams(window.location.hash.slice(1));
    const jwtFromHash = hp.get('vcoder_jwt');
    if (jwtFromHash) {
      hashToken = jwtFromHash;
      try {
        window.history.replaceState(
          null,
          '',
          window.location.pathname + window.location.search,
        );
      } catch {
        // ignore history API errors in headless test environments
      }
    }
  }

  const defaultOrigin =
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin.startsWith('http') &&
    !window.location.origin.includes(':5175')
      ? window.location.origin
      : 'http://127.0.0.1:8787';

  const firstNonEmpty = (...vals: Array<string | undefined>): string | undefined =>
    vals.find((v) => typeof v === 'string' && v.trim() !== '');

  const resolved: CloudBotConfig = {
    serverUrl:
      firstNonEmpty(
        overrides?.serverUrl,
        queryCfg.serverUrl,
        injected.serverUrl,
        persisted.serverUrl,
      ) ?? defaultOrigin,
    authToken:
      firstNonEmpty(
        hashToken,
        overrides?.authToken,
        queryCfg.authToken,
        injected.authToken,
        persisted.authToken,
      ) ?? '',
    selectedRunnerId:
      firstNonEmpty(
        overrides?.selectedRunnerId,
        queryCfg.selectedRunnerId,
        injected.selectedRunnerId,
        persisted.selectedRunnerId,
      ) ?? '',
    defaultModel:
      firstNonEmpty(
        overrides?.defaultModel,
        queryCfg.defaultModel,
        injected.defaultModel,
        persisted.defaultModel,
      ) ?? 'claude-sonnet-4-6',
    desktopMode: overrides?.desktopMode ?? injected.desktopMode ?? false,
    localDesktopApiUrl: overrides?.localDesktopApiUrl ?? injected.localDesktopApiUrl,
    localDesktopApiToken: overrides?.localDesktopApiToken ?? injected.localDesktopApiToken,
  };

  if (hashToken && !resolved.desktopMode && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          serverUrl: resolved.serverUrl,
          authToken: resolved.authToken,
          selectedRunnerId: resolved.selectedRunnerId,
          defaultModel: resolved.defaultModel,
        }),
      );
    } catch {
      // ignore storage errors
    }
  }

  return resolved;
}

export function buildServerHttpOrigin(serverUrl: string): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, '');
  if (trimmed.startsWith('wss://')) {
    return `https://${trimmed.slice('wss://'.length).replace(/\/ws\/client$/, '')}`;
  }
  if (trimmed.startsWith('ws://')) {
    return `http://${trimmed.slice('ws://'.length).replace(/\/ws\/client$/, '')}`;
  }
  return trimmed;
}

export function buildClientWsUrl(serverUrl: string, authToken: string): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, '');
  let wsBase: string;
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    wsBase = trimmed.endsWith('/ws/client') ? trimmed : `${trimmed}/ws/client`;
  } else if (trimmed.startsWith('https://')) {
    wsBase = `wss://${trimmed.slice('https://'.length)}/ws/client`;
  } else if (trimmed.startsWith('http://')) {
    wsBase = `ws://${trimmed.slice('http://'.length)}/ws/client`;
  } else {
    wsBase = `ws://${trimmed}/ws/client`;
  }
  if (!authToken.trim()) return wsBase;
  const sep = wsBase.includes('?') ? '&' : '?';
  return `${wsBase}${sep}token=${encodeURIComponent(authToken.trim())}`;
}

export function convertCloudEntriesToHistoryMessages(
  entries: CloudTranscriptEntry[],
  options?: { turnStatus?: string; pendingGate?: CloudPendingGate | null },
): HistoryChatMessage[] {
  const resultMap = new Map<string, { content: string; isError: boolean }>();
  for (const entry of entries) {
    if (entry.role !== 'user') continue;
    for (const block of entry.blocks ?? []) {
      if (block.type === 'tool_result' && block.tool_call_id) {
        resultMap.set(block.tool_call_id, {
          content: block.content ?? '',
          isError: Boolean(block.is_error),
        });
      }
    }
  }
  for (const block of options?.pendingGate?.completed_results ?? []) {
    if (block.type === 'tool_result' && block.tool_call_id) {
      resultMap.set(block.tool_call_id, {
        content: block.content ?? '',
        isError: Boolean(block.is_error),
      });
    }
  }

  const isTurnActive =
    options?.turnStatus === 'running' ||
    options?.turnStatus === 'awaiting_approval' ||
    options?.turnStatus === 'awaiting_question';
  let lastAssistantIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].role === 'assistant') {
      lastAssistantIdx = i;
      break;
    }
  }

  const out: HistoryChatMessage[] = [];
  for (const [entryIdx, entry] of entries.entries()) {
    if (entry.subtype === 'compact_boundary') {
      const summary = entry.blocks?.find((b) => b.type === 'text')?.text ?? '';
      out.push({
        id: entry.id,
        role: 'system',
        content: summary,
        timestamp: new Date(entry.created_at_ms || Date.now()).toISOString(),
        systemEvent: { type: 'context_compacted' },
      });
      continue;
    }

    if (entry.role === 'user') {
      const textParts = (entry.blocks ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text!)
        .join('\n')
        .trim();
      // Pure tool_result carrier rows are merged onto their preceding assistant toolCalls
      if (!textParts) continue;
      out.push({
        id: entry.id,
        role: 'user',
        content: textParts,
        timestamp: new Date(entry.created_at_ms || Date.now()).toISOString(),
      });
      continue;
    }

    if (entry.role === 'assistant') {
      const blocks = entry.blocks ?? [];
      const contentBlocks: HistoryContentBlock[] = [];
      const toolCalls: HistoryToolCall[] = [];
      let textAcc = '';
      let thoughtAcc = '';

      const pushContentBlock = (next: HistoryContentBlock) => {
        const last = contentBlocks.at(-1);
        if (next.type === 'text' && last?.type === 'text') {
          last.content += next.content;
          return;
        }
        if (next.type === 'tools' && last?.type === 'tools') {
          last.toolCallIds.push(...next.toolCallIds);
          return;
        }
        contentBlocks.push(next);
      };

      const pushThinking = (thinkingText: string) => {
        if (!thinkingText) return;
        thoughtAcc += thinkingText;
        pushContentBlock({ type: 'thought', content: thinkingText, isComplete: true });
      };

      const thinkingByBlock = new Map<number, Array<{ textOffset: number; text: string }>>();
      for (const part of entry.streamed_thinking ?? []) {
        if (
          typeof part.block_index !== 'number' ||
          typeof part.text_offset !== 'number' ||
          !Number.isInteger(part.block_index) ||
          !Number.isInteger(part.text_offset) ||
          part.block_index < 0 ||
          part.block_index > blocks.length ||
          part.text_offset < 0 ||
          typeof part.text !== 'string' ||
          !part.text
        ) {
          continue;
        }
        const list = thinkingByBlock.get(part.block_index) ?? [];
        list.push({ textOffset: part.text_offset, text: part.text });
        thinkingByBlock.set(part.block_index, list);
      }

      for (const [index, block] of blocks.entries()) {
        const displayParts = thinkingByBlock.get(index) ?? [];
        if (block.type === 'text') {
          const text = block.text ?? '';
          if (text) {
            textAcc += (textAcc ? '\n' : '') + text;
          }
          let offset = 0;
          for (const part of displayParts) {
            if (part.textOffset < offset || part.textOffset > text.length) continue;
            if (part.textOffset > offset) {
              pushContentBlock({ type: 'text', content: text.slice(offset, part.textOffset) });
            }
            pushThinking(part.text);
            offset = part.textOffset;
          }
          if (offset < text.length) {
            pushContentBlock({ type: 'text', content: text.slice(offset) });
          }
          continue;
        }

        for (const part of displayParts) {
          if (part.textOffset === 0) {
            pushThinking(part.text);
          }
        }
        if (block.type === 'tool_use' && block.tool_call_id) {
          const matched = resultMap.get(block.tool_call_id);
          if (!matched && isTurnActive && entryIdx === lastAssistantIdx) {
            // Unresolved tool calls in the active turn are re-emitted as live
            // `tool_use` / `confirmation_request` runtime events after snapshot load.
            continue;
          }
          toolCalls.push({
            id: block.tool_call_id,
            name: block.tool_name ?? 'Tool',
            input: block.input ?? {},
            result: matched?.content,
            error: matched?.isError ? matched.content : undefined,
            status: matched?.isError ? 'failed' : 'completed',
          });
          pushContentBlock({ type: 'tools', toolCallIds: [block.tool_call_id] });
        }
      }

      for (const part of thinkingByBlock.get(blocks.length) ?? []) {
        if (part.textOffset === 0) {
          pushThinking(part.text);
        }
      }

      if (!textAcc && !thoughtAcc && toolCalls.length === 0) {
        continue;
      }

      out.push({
        id: entry.id,
        role: 'assistant',
        content: textAcc,
        thought: thoughtAcc || undefined,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        contentBlocks: contentBlocks.length > 0 ? contentBlocks : undefined,
        timestamp: new Date(entry.created_at_ms || Date.now()).toISOString(),
      });
    }
  }
  return out;
}

function inferConfirmationType(toolName: string): ConfirmationType {
  switch (toolName) {
    case 'Bash':
    case 'bash.exec':
      return 'bash';
    case 'Write':
    case 'Edit':
    case 'fs.write':
    case 'fs.edit':
      return 'file_write';
    case 'ExitPlanMode':
      return 'plan';
    case 'AskUserQuestion':
      return 'user_question';
    default:
      return toolName.startsWith('mcp__') ? 'mcp' : 'dangerous';
  }
}

function extractDiffTargetPath(unifiedDiff: string, fallbackPath?: string): string {
  const plusMatch = unifiedDiff.match(/^\+\+\+\s+(?:b\/)?(.+)$/m);
  if (plusMatch && plusMatch[1] && plusMatch[1].trim() !== '/dev/null') {
    return plusMatch[1].trim();
  }
  const minusMatch = unifiedDiff.match(/^---\s+(?:a\/)?(.+)$/m);
  if (minusMatch && minusMatch[1] && minusMatch[1].trim() !== '/dev/null') {
    return minusMatch[1].trim();
  }
  return fallbackPath ? fallbackPath.replace(/^(?:\.\/)+/, '') : 'workspace-change';
}

function scopedToolKey(sessionId: string, toolCallId: string): string {
  return `${sessionId}\u0000${toolCallId}`;
}

interface ChangeCheckpoint {
  turnId: string;
  files: Map<string, { entry?: ChangeLedgerEntry; diff?: string }>;
}

export class CloudBotBridgeController {
  private config: CloudBotConfig;
  private socket: SocketLike | null = null;
  private connectionStatus: ConnectionStatus = 'disconnected';
  private lastError: string | null = null;
  private runners: CloudRunnerSummary[] = [];
  private sandboxes: CloudSandboxSummary[] = [];
  private sessions: CloudSessionSummary[] = [];
  private activeSessionId: string | null = null;
  private sessionSelectionGeneration = 0;
  private connectionGeneration = 0;
  private permissionMode: PermissionMode = 'default';
  private persistedUiState: unknown = undefined;
  private auth: CloudAuthState = {
    ssoEnabled: false,
    devLoginEnabled: false,
    providerName: 'Enterprise SSO',
    authRequired: false,
    sandboxPoolReady: false,
    orgId: null,
    userId: null,
    displayName: null,
    email: null,
  };
  private cachedSnapshot: CloudBotSnapshot | null = null;

  private rpcSeq = 0;
  private pendingRpc = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private subscribedSeqBySession = new Map<string, number>();
  private subscribedSessions = new Set<string>();
  private gappedSessions = new Set<string>();
  private pendingHistoryBuffers = new Map<
    string,
    { generation: number; events: CloudSessionEvent[] }
  >();
  private approvalGateByToolCall = new Map<string, string>();
  private questionGateByToolCall = new Map<string, string>();
  private streamOutputByToolCall = new Map<string, string>();
  private toolInputByCallId = new Map<string, Record<string, unknown>>();
  private latestDiffBySession = new Map<string, Map<string, string>>();
  private changeLedgerBySession = new Map<string, Map<string, ChangeLedgerEntry>>();
  private changeCheckpointsBySession = new Map<string, ChangeCheckpoint[]>();
  private entriesBySession = new Map<string, CloudTranscriptEntry[]>();
  private knownMessageIdsBySession = new Map<string, Set<string>>();
  private localSubmittedPromptsBySession = new Map<string, string[]>();
  private queueItemsBySession = new Map<string, Array<{ id: string; text: string; priority: 'now' | 'next' }>>();
  private queueRevision = 0;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private disposed = false;
  private listeners = new Set<() => void>();

  private readonly createSocket: (wsUrl: string) => SocketLike;
  private readonly emitToUi: (wireMessage: unknown) => void;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly suppressWorkspaceState: boolean;
  private readonly persistConfig: boolean;

  constructor(options: CloudBotBridgeOptions = {}) {
    this.config = resolveInitialCloudBotConfig(options.initialConfig);
    this.suppressWorkspaceState = Boolean(options.suppressWorkspaceState);
    this.persistConfig = options.persistConfig !== false;
    this.createSocket =
      options.createSocket ??
      ((wsUrl: string) => new WebSocket(wsUrl) as unknown as SocketLike);
    this.emitToUi =
      options.emitToUi ??
      ((wireMessage: unknown) => {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new MessageEvent('message', { data: wireMessage }));
        }
      });
    this.fetchImpl =
      options.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);

    if (options.autoConnect !== false && this.config.serverUrl.trim()) {
      void this.fetchServerAuthConfig();
      this.connect();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): CloudBotSnapshot {
    if (!this.cachedSnapshot) {
      this.cachedSnapshot = {
        connectionStatus: this.connectionStatus,
        lastError: this.lastError,
        config: this.config,
        auth: this.auth,
        runners: this.runners,
        sandboxes: this.sandboxes,
        sessions: this.sessions,
        activeSessionId: this.activeSessionId,
      };
    }
    return this.cachedSnapshot;
  }

  private notifyListeners(): void {
    this.cachedSnapshot = null;
    for (const fn of this.listeners) {
      fn();
    }
  }

  createHostBridgeApi(): HostBridgeApi {
    return {
      postMessage: (msg: unknown) => {
        void this.handleOutboundFromWebview(msg);
      },
      getState: () => this.persistedUiState,
      setState: (state: unknown) => {
        this.persistedUiState = state;
      },
      getCapabilities: () => ({}),
    };
  }

  updateConfig(patch: Partial<CloudBotConfig>): void {
    const reconnectNeeded =
      (patch.serverUrl !== undefined && patch.serverUrl !== this.config.serverUrl) ||
      (patch.authToken !== undefined && patch.authToken !== this.config.authToken);

    this.config = { ...this.config, ...patch };
    if (this.persistConfig && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            serverUrl: this.config.serverUrl,
            authToken: this.config.authToken,
            selectedRunnerId: this.config.selectedRunnerId,
            defaultModel: this.config.defaultModel,
          }),
        );
      } catch {
        // ignore quota errors
      }
    }
    this.notifyListeners();
    if (reconnectNeeded) {
      this.subscribedSessions.clear();
      this.connect();
    } else if (patch.selectedRunnerId !== undefined) {
      void this.refreshWorkspaceContext();
    }
  }

  /** Switch server/account only after the host has accepted the configuration. */
  replaceConnectionConfig(config: Pick<CloudBotConfig, 'serverUrl' | 'authToken' | 'selectedRunnerId'>): void {
    this.connectionGeneration += 1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const previous = this.socket;
    this.socket = null;
    if (previous) {
      previous.onopen = null;
      previous.onclose = null;
      previous.onerror = null;
      previous.onmessage = null;
      try { previous.close(); } catch { /* already closed */ }
    }
    this.rejectAllPendingRpc(new Error('Cloud connection changed'));
    this.clearConnectionState();
    this.auth = {
      ssoEnabled: false, devLoginEnabled: false, providerName: 'Enterprise SSO',
      authRequired: false, sandboxPoolReady: false,
      orgId: null, userId: null, displayName: null, email: null,
    };
    this.permissionMode = 'default';
    this.connectionStatus = 'disconnected';
    this.lastError = null;
    this.reconnectAttempts = 0;
    this.updateConfig(config);
    void this.fetchServerAuthConfig();
  }

  /** Remove the legacy browser credential only after native persistence succeeds. */
  clearPersistedAuthToken(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const persisted = JSON.parse(raw) as Record<string, unknown>;
      delete persisted.authToken;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
    } catch { /* unavailable browser storage */ }
  }

  selectRunner(runnerId: string): void {
    if (this.activeSessionId) {
      const boundRunner =
        this.sessions.find((s) => s.session_id === this.activeSessionId)?.runner_id ??
        this.config.selectedRunnerId;
      if (boundRunner !== runnerId) {
        this.resetActiveSession();
      }
    }
    this.updateConfig({ selectedRunnerId: runnerId });
  }

  async fetchServerAuthConfig(): Promise<void> {
    if (!this.fetchImpl || !this.config.serverUrl.trim()) return;
    const generation = this.connectionGeneration;
    const base = buildServerHttpOrigin(this.config.serverUrl);
    try {
      const res = await this.fetchImpl(`${base}/auth/config`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        sso_enabled?: boolean;
        dev_login_enabled?: boolean;
        provider_name?: string;
        auth_required?: boolean;
        sandbox_pool_ready?: boolean;
      };
      if (generation !== this.connectionGeneration || this.disposed) return;
      this.auth = {
        ...this.auth,
        ssoEnabled: Boolean(data.sso_enabled),
        devLoginEnabled: Boolean(data.dev_login_enabled),
        providerName: data.provider_name || 'Enterprise SSO',
        authRequired: Boolean(data.auth_required),
        sandboxPoolReady: Boolean(data.sandbox_pool_ready),
      };
      if (this.auth.authRequired && !this.config.authToken.trim()) {
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (this.socket) {
          const prev = this.socket;
          this.socket = null;
          prev.onclose = null;
          prev.onerror = null;
          prev.onmessage = null;
          try {
            prev.close();
          } catch {
            // ignore
          }
        }
        this.connectionStatus = 'disconnected';
        this.lastError =
          this.auth.ssoEnabled || this.auth.devLoginEnabled
            ? '控制面已启用鉴权，请点击下方一键登录连接。'
            : '控制面已启用鉴权，请填写有效访问令牌后连接。';
      }
      this.notifyListeners();
    } catch {
      // ignore offline discovery errors
    }
  }

  loginWithSso(): void {
    const base = buildServerHttpOrigin(this.config.serverUrl);
    const origin =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}${window.location.pathname}`
        : '/';
    const target = `${base}/auth/login?origin=${encodeURIComponent(origin)}`;
    if (typeof window !== 'undefined') {
      window.location.assign(target);
    }
  }

  logout(): void {
    this.clearConnectionState();
    this.updateConfig({ authToken: '', selectedRunnerId: '' });
  }

  private clearConnectionState(): void {
    this.resetActiveSession();
    this.auth = {
      ...this.auth,
      orgId: null,
      userId: null,
      displayName: null,
      email: null,
    };
    this.runners = [];
    this.sessions = [];
    this.sandboxes = [];
    this.subscribedSeqBySession.clear();
    this.subscribedSessions.clear();
    this.gappedSessions.clear();
    this.pendingHistoryBuffers.clear();
    this.approvalGateByToolCall.clear();
    this.questionGateByToolCall.clear();
    this.streamOutputByToolCall.clear();
    this.toolInputByCallId.clear();
    this.latestDiffBySession.clear();
    this.changeLedgerBySession.clear();
    this.changeCheckpointsBySession.clear();
    this.entriesBySession.clear();
    this.knownMessageIdsBySession.clear();
    this.localSubmittedPromptsBySession.clear();
    this.queueItemsBySession.clear();
    this.sendHostMessage({ type: 'sessions', data: [] });
    this.sendHostMessage({ type: 'historySessions', data: [] });
  }

  async refreshIdentityAndSandboxes(): Promise<void> {
    if (!this.socket || this.socket.readyState !== WS_OPEN) return;
    const generation = this.connectionGeneration;
    try {
      const who = await this.callCloudRpc<{
        org_id?: string;
        user_id?: string;
        name?: string;
        email?: string;
        sandbox_pool_ready?: boolean;
      }>('auth.whoami', {});
      if (generation !== this.connectionGeneration || this.disposed) return;
      this.auth = {
        ...this.auth,
        orgId: who.org_id ?? null,
        userId: who.user_id ?? null,
        displayName: who.name ?? null,
        email: who.email ?? null,
        sandboxPoolReady: Boolean(who.sandbox_pool_ready ?? this.auth.sandboxPoolReady),
      };
      this.notifyListeners();
    } catch {
      // ignore if older server
    }

    if (generation !== this.connectionGeneration || this.disposed) return;
    try {
      const sbRes = await this.callCloudRpc<{ sandboxes?: CloudSandboxSummary[] }>(
        'sandbox.list',
        {},
      );
      if (generation !== this.connectionGeneration || this.disposed) return;
      this.sandboxes = Array.isArray(sbRes?.sandboxes) ? sbRes.sandboxes : [];
      this.notifyListeners();
    } catch {
      // ignore
    }
  }

  async provisionCloudSandbox(
    options: { repoUrl?: string; gitBranch?: string; forceNew?: boolean } = {},
  ): Promise<CloudSandboxSummary> {
    const inst = await this.callCloudRpc<CloudSandboxSummary>('sandbox.provision', {
      repo_url: options.repoUrl?.trim() || undefined,
      git_branch: options.gitBranch?.trim() || undefined,
      force_new: Boolean(options.forceNew),
    });
    await this.refreshIdentityAndSandboxes();
    await this.refreshRunners();
    this.selectRunner(inst.sandbox_id);
    return inst;
  }

  async releaseCloudSandbox(sandboxId: string): Promise<void> {
    await this.callCloudRpc('sandbox.release', { sandbox_id: sandboxId });
    await this.refreshIdentityAndSandboxes();
    await this.refreshRunners();
    if (this.config.selectedRunnerId === sandboxId) {
      this.updateConfig({ selectedRunnerId: this.runners[0]?.runner_id ?? '' });
    }
  }

  connect(): void {
    if (this.disposed) return;
    if (!this.config.serverUrl.trim()) {
      this.connectionStatus = 'disconnected';
      this.notifyListeners();
      return;
    }
    if (this.auth.authRequired && !this.config.authToken.trim()) {
      this.connectionStatus = 'disconnected';
      this.lastError =
        this.auth.ssoEnabled || this.auth.devLoginEnabled
          ? '控制面已启用鉴权，请点击下方一键登录连接。'
          : '控制面已启用鉴权，请填写有效访问令牌后连接。';
      this.notifyListeners();
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      const prev = this.socket;
      this.socket = null;
      prev.onclose = null;
      prev.onerror = null;
      prev.onmessage = null;
      try {
        prev.close();
      } catch {
        // ignore
      }
    }

    this.connectionStatus = this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting';
    this.notifyListeners();

    const wsUrl = buildClientWsUrl(this.config.serverUrl, this.config.authToken);
    let ws: SocketLike;
    try {
      ws = this.createSocket(wsUrl);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.scheduleReconnect();
      return;
    }

    this.socket = ws;
    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.connectionStatus = 'connected';
      this.lastError = null;
      this.reconnectAttempts = 0;
      this.subscribedSessions.clear();
      this.notifyListeners();

      void this.refreshIdentityAndSandboxes();
      void this.refreshRunners();
      void this.refreshSessions();
      if (this.activeSessionId) {
        void this.ensureSubscribed(this.activeSessionId);
      }
    };

    ws.onmessage = (ev) => {
      if (this.socket !== ws || typeof ev.data !== 'string') return;
      this.handleInboundWsFrame(ev.data);
    };

    ws.onerror = () => {
      if (this.socket !== ws) return;
      this.lastError = `无法连接到云端控制面 (${this.config.serverUrl})`;
      this.notifyListeners();
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      for (const sid of this.subscribedSeqBySession.keys()) {
        this.gappedSessions.add(sid);
      }
      this.rejectAllPendingRpc(new Error('WebSocket connection closed'));
      this.scheduleReconnect();
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.rejectAllPendingRpc(new Error('Bridge disposed'));
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.close();
      this.socket = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    this.connectionStatus = 'reconnecting';
    this.notifyListeners();
    const delay = Math.min(5_000, 400 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private rejectAllPendingRpc(err: Error): void {
    for (const [, entry] of this.pendingRpc) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pendingRpc.clear();
  }

  async callCloudRpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 20_000,
  ): Promise<T> {
    if (!this.socket || this.socket.readyState !== WS_OPEN) {
      throw new Error('尚未连接到 agent-cored 云端控制面');
    }
    const generation = this.connectionGeneration;
    this.rpcSeq += 1;
    const id = `c_${this.rpcSeq}`;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params,
    });

    const result = await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`RPC ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pendingRpc.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });
      this.socket!.send(payload);
    });
    if (generation !== this.connectionGeneration) throw new Error('Cloud connection changed');
    return result;
  }

  private handleInboundWsFrame(raw: string): void {
    let frame: JsonRpcResponse;
    try {
      frame = JSON.parse(raw) as JsonRpcResponse;
    } catch {
      return;
    }

    if (frame.id !== undefined && frame.method === undefined) {
      const key = String(frame.id);
      const pending = this.pendingRpc.get(key);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingRpc.delete(key);
      if (frame.error) {
        pending.reject(new Error(`[${frame.error.code}] ${frame.error.message}`));
      } else {
        pending.resolve(frame.result);
      }
      return;
    }

    if (frame.method === 'session.event' && frame.params) {
      const evt = frame.params as CloudSessionEvent;
      const pendingBuf = this.pendingHistoryBuffers.get(evt.session_id);
      if (pendingBuf) {
        pendingBuf.events.push(evt);
        return;
      }
      const prevSeq = this.subscribedSeqBySession.get(evt.session_id) ?? 0;
      // Replay may include the last acknowledged event; applying it twice would
      // duplicate text and inflate the change ledger's cumulative line counts.
      if (evt.seq <= prevSeq) return;
      this.subscribedSeqBySession.set(evt.session_id, evt.seq);
      this.translateCloudSessionEvent(evt);
    }
  }

  private sendHostMessage(msg: HostToWebviewMessage): void {
    const wire = stampHostMessage(encodeHostMessageForWire(msg, 2));
    this.emitToUi(wire);
  }

  private sendRuntimeEvent(event: RuntimeEvent): void {
    this.sendHostMessage({ type: 'runtimeEvent', data: event });
  }

  async refreshRunners(): Promise<CloudRunnerSummary[]> {
    if (!this.socket || this.socket.readyState !== WS_OPEN) return this.runners;
    const generation = this.connectionGeneration;
    try {
      const res = await this.callCloudRpc<{ runners?: CloudRunnerSummary[] }>('runner.list', {});
      if (generation !== this.connectionGeneration || this.disposed) return this.runners;
      this.runners = Array.isArray(res?.runners) ? res.runners : [];
      if (
        !this.config.selectedRunnerId &&
        this.runners.length > 0
      ) {
        // Prefer local desktop runner when running inside Desktop Shell, else first online runner
        const preferred =
          (this.config.desktopMode
            ? this.runners.find((r) => r.mode === 'desktop' || r.mode === 'desktop_local')
            : undefined) ?? this.runners[0];
        this.config = { ...this.config, selectedRunnerId: preferred.runner_id };
      }
      this.notifyListeners();
      void this.refreshWorkspaceContext();
    } catch {
      // ignore transient errors
    }
    return this.runners;
  }

  async refreshSessions(): Promise<CloudSessionSummary[]> {
    if (!this.socket || this.socket.readyState !== WS_OPEN) return this.sessions;
    const generation = this.connectionGeneration;
    try {
      const res = await this.callCloudRpc<{ sessions?: CloudSessionSummary[] }>('session.list', {
        limit: 100,
      });
      if (generation !== this.connectionGeneration || this.disposed) return this.sessions;
      this.sessions = Array.isArray(res?.sessions) ? res.sessions : [];
      this.notifyListeners();

      const uiSessions: Session[] = this.sessions.map((s) => ({
        id: s.session_id,
        title: s.title || 'New Chat',
        createdAt: new Date(s.created_at_ms).toISOString(),
        updatedAt: new Date(s.updated_at_ms || s.created_at_ms).toISOString(),
      }));
      const histSessions: HistorySession[] = this.sessions.map((s) => ({
        id: s.session_id,
        title: s.title || 'New Chat',
        createdAt: new Date(s.created_at_ms).toISOString(),
        updatedAt: new Date(s.updated_at_ms || s.created_at_ms).toISOString(),
        projectKey: s.runner_id || 'cloud',
      }));

      this.sendHostMessage({ type: 'sessions', data: uiSessions });
      if (!this.activeSessionId && uiSessions.length > 0) {
        this.sendHostMessage({ type: 'currentSession', data: { sessionId: null } });
      }
      this.sendHostMessage({ type: 'historySessions', data: histSessions });
    } catch {
      // ignore
    }
    return this.sessions;
  }

  private async refreshWorkspaceContext(): Promise<void> {
    if (this.suppressWorkspaceState) return;
    const runner = this.runners.find((r) => r.runner_id === this.config.selectedRunnerId);
    const root = runner?.workspace_root || (this.config.selectedRunnerId ? `runner://${this.config.selectedRunnerId}` : 'cloud://unassigned');
    const name = root.split(/[\\/]/).filter(Boolean).pop() || 'VCoder Cloud';

    let gitBranch: string | null = null;
    if (runner && this.socket?.readyState === WS_OPEN) {
      try {
        const snap = await this.callCloudRpc<{
          workspace_root?: string;
          git_branch?: string;
          files?: string[];
        }>('workspace.files', { runner_id: runner.runner_id, max_files: 250 });
        gitBranch = snap.git_branch ?? null;
        if (Array.isArray(snap.files)) {
          this.sendHostMessage({
            type: 'workspaceEntries',
            data: buildWorkspaceEntriesFromFiles(snap.files, snap.workspace_root || root, {
              recursive: true,
            }),
          });
        }
      } catch {
        // runner may be busy or offline
      }
    }

    const wsState: DesktopWorkspaceState = {
      workspaceRoot: root,
      workspaceName: name,
      gitBranch,
      isGitRepo: Boolean(gitBranch),
      recentProjects: this.runners.map((r) => ({
        path: r.workspace_root || r.runner_id,
        name: `${r.runner_id} (${r.mode === 'desktop' || r.mode === 'desktop_local' ? 'Local Bot' : 'Cloud VM'})`,
        gitBranch: null,
        lastOpenedAt: r.last_seen_ms,
      })),
      worktrees: [],
      gitChanges: [],
    };
    this.sendHostMessage({ type: 'desktopWorkspaceState', data: wsState });
  }

  private async ensureSubscribed(sessionId: string): Promise<void> {
    if (!sessionId || this.subscribedSessions.has(sessionId)) return;
    if (!this.socket || this.socket.readyState !== WS_OPEN) return;
    const generation = this.connectionGeneration;
    const afterSeq = this.subscribedSeqBySession.get(sessionId) ?? 0;
    const subRes = await this.callCloudRpc<{ last_seq?: number }>('session.subscribe', {
      session_id: sessionId,
      after_seq: afterSeq,
    });
    if (generation !== this.connectionGeneration || this.disposed) return;
    this.subscribedSessions.add(sessionId);
    if (typeof subRes?.last_seq === 'number' && subRes.last_seq > afterSeq) {
      this.subscribedSeqBySession.set(sessionId, Math.max(this.subscribedSeqBySession.get(sessionId) ?? 0, subRes.last_seq));
    }
  }

  resetActiveSession(): void {
    this.sessionSelectionGeneration += 1;
    this.activeSessionId = null;
    this.notifyListeners();
    this.sendHostMessage({ type: 'currentSession', data: { sessionId: null } });
  }

  private hydrateChangesSnapshot(sessionId: string, changes: CloudChangesSnapshot): void {
    const ledger = new Map<string, ChangeLedgerEntry>();
    for (const item of changes.ledger ?? []) {
      ledger.set(item.path, {
        sessionId,
        path: item.path,
        changeType: item.change_type,
        status: 'applied',
        added: item.added,
        removed: item.removed,
        timestamp: item.timestamp_ms,
        updatedAt: item.updated_at_ms,
        canRevert: false,
      });
    }
    this.changeLedgerBySession.set(sessionId, ledger);

    const diffs = new Map<string, string>();
    if (changes.diffs && typeof changes.diffs === 'object') {
      for (const [path, diff] of Object.entries(changes.diffs)) {
        if (typeof diff === 'string') {
          diffs.set(path, diff);
        }
      }
    }
    this.latestDiffBySession.set(sessionId, diffs);

    const checkpoints: ChangeCheckpoint[] = [];
    for (const cp of changes.checkpoints ?? []) {
      const files = new Map<string, { entry?: ChangeLedgerEntry; diff?: string }>();
      for (const [path, state] of Object.entries(cp.files ?? {})) {
        files.set(path, {
          entry: state.entry
            ? {
                sessionId,
                path: state.entry.path,
                changeType: state.entry.change_type,
                status: 'applied',
                added: state.entry.added,
                removed: state.entry.removed,
                timestamp: state.entry.timestamp_ms,
                updatedAt: state.entry.updated_at_ms,
                canRevert: false,
              }
            : undefined,
          diff: state.diff,
        });
      }
      checkpoints.push({ turnId: cp.turn_id, files });
    }
    this.changeCheckpointsBySession.set(sessionId, checkpoints);
    this.emitChangeLedger(sessionId);
  }

  private clearSessionGates(sessionId: string, keepToolCallId?: string): void {
    const prefix = `${sessionId}\u0000`;
    for (const key of Array.from(this.approvalGateByToolCall.keys())) {
      if (!key.startsWith(prefix)) continue;
      const callId = key.slice(prefix.length);
      this.approvalGateByToolCall.delete(key);
      if (callId && callId !== keepToolCallId) {
        this.sendRuntimeEvent({
          type: 'permission_resolved',
          sessionId,
          timestamp: Date.now(),
          request: { id: callId },
        });
      }
    }
    for (const key of Array.from(this.questionGateByToolCall.keys())) {
      if (!key.startsWith(prefix)) continue;
      const callId = key.slice(prefix.length);
      this.questionGateByToolCall.delete(key);
      if (callId && callId !== keepToolCallId) {
        this.sendRuntimeEvent({
          type: 'permission_resolved',
          sessionId,
          timestamp: Date.now(),
          request: { id: callId },
        });
      }
    }
  }

  private emitPendingGate(sessionId: string, gate: CloudPendingGate, ts: number): void {
    const tKey = scopedToolKey(sessionId, gate.tool_call_id);
    if (gate.gate_kind === 'question') {
      if (this.questionGateByToolCall.get(tKey) === gate.gate_id) return;
      this.translateCloudSessionEvent({
        session_id: sessionId,
        turn_id: gate.turn_id,
        seq: 0,
        timestamp_ms: ts,
        kind: 'question_requested',
        payload: {
          question_id: gate.gate_id,
          tool_call_id: gate.tool_call_id,
          arguments: gate.arguments ?? {},
        },
      });
      return;
    }
    if (this.approvalGateByToolCall.get(tKey) === gate.gate_id) return;
    this.translateCloudSessionEvent({
      session_id: sessionId,
      turn_id: gate.turn_id,
      seq: 0,
      timestamp_ms: ts,
      kind: 'approval_requested',
      payload: {
        approval_id: gate.gate_id,
        tool_call_id: gate.tool_call_id,
        tool_name: gate.tool_name,
        reason: gate.reason || `Approve ${gate.tool_name}`,
        arguments: gate.arguments ?? {},
        ...(gate.outbound_request ? { outbound_request: gate.outbound_request } : {}),
      },
    });
  }

  async openSession(sessionId: string): Promise<void> {
    const connectionGeneration = this.connectionGeneration;
    const selectionGeneration = ++this.sessionSelectionGeneration;
    this.activeSessionId = sessionId;
    this.notifyListeners();

    const baseSeq = this.subscribedSeqBySession.get(sessionId) ?? 0;
    const hasCleanLivePrefix = baseSeq > 0 && !this.gappedSessions.has(sessionId);
    const bufferEntry = { generation: selectionGeneration, events: [] as CloudSessionEvent[] };
    this.pendingHistoryBuffers.set(sessionId, bufferEntry);

    const drainBufferedEvents = () => {
      if (connectionGeneration !== this.connectionGeneration) return;
      if (this.pendingHistoryBuffers.get(sessionId) === bufferEntry) {
        this.pendingHistoryBuffers.delete(sessionId);
      }
      if (bufferEntry.events.length === 0) return;
      const sorted = [...bufferEntry.events].sort((a, b) => a.seq - b.seq);
      for (const evt of sorted) {
        const prevSeq = this.subscribedSeqBySession.get(sessionId) ?? 0;
        if (evt.seq <= prevSeq) continue;
        this.subscribedSeqBySession.set(sessionId, evt.seq);
        this.translateCloudSessionEvent(evt);
      }
    };

    try {
      const hist = await this.callCloudRpc<CloudSessionHistoryResponse>('session.history', {
        session_id: sessionId,
      });
      if (selectionGeneration !== this.sessionSelectionGeneration) {
        drainBufferedEvents();
        return;
      }

      if (hist.session?.runner_id) {
        this.config = { ...this.config, selectedRunnerId: hist.session.runner_id };
        this.notifyListeners();
      }
      if (hist.session?.permission_mode) {
        this.permissionMode = hist.session.permission_mode;
      }

      const entries = hist.entries ?? [];
      this.entriesBySession.set(sessionId, entries);
      const knownIds = this.knownMessageIdsBySession.get(sessionId) ?? new Set<string>();
      for (const entry of entries) {
        if (entry.id) knownIds.add(entry.id);
      }
      this.knownMessageIdsBySession.set(sessionId, knownIds);

      const hasSnapshotCursor = typeof hist.last_seq === 'number';
      const snapSeq = hasSnapshotCursor ? hist.last_seq! : undefined;

      if (hasSnapshotCursor && hasCleanLivePrefix && baseSeq >= snapSeq!) {
        // Local live stream already processed every event up to `baseSeq >= snapSeq`
        // without any disconnect gap. Re-applying `historyMessages` or `inflight_events`
        // would duplicate streamed text or overwrite a completed turn back to running.
        if (hist.changes && !this.changeLedgerBySession.has(sessionId)) {
          this.hydrateChangesSnapshot(sessionId, hist.changes);
        } else {
          this.emitChangeLedger(sessionId);
        }
        if (Array.isArray(hist.queue) && !this.queueItemsBySession.has(sessionId)) {
          const restoredQueue = hist.queue.map((item) => ({
            id: item.id,
            text: item.prompt,
            priority: (item.priority === 'now' ? 'now' : 'next') as 'now' | 'next',
          }));
          restoredQueue.sort((a, b) => Number(a.priority !== 'now') - Number(b.priority !== 'now'));
          this.queueItemsBySession.set(sessionId, restoredQueue);
        }
        this.sendHostMessage({ type: 'currentSession', data: { sessionId } });
        if (this.queueItemsBySession.has(sessionId)) {
          this.emitQueueSnapshot(sessionId);
        }
        drainBufferedEvents();
      } else {
        this.gappedSessions.delete(sessionId);

        if (hist.changes) {
          this.hydrateChangesSnapshot(sessionId, hist.changes);
        } else {
          this.emitChangeLedger(sessionId);
        }

        if (Array.isArray(hist.queue)) {
          const restoredQueue = hist.queue.map((item) => ({
            id: item.id,
            text: item.prompt,
            priority: (item.priority === 'now' ? 'now' : 'next') as 'now' | 'next',
          }));
          restoredQueue.sort((a, b) => Number(a.priority !== 'now') - Number(b.priority !== 'now'));
          this.queueItemsBySession.set(sessionId, restoredQueue);
        }

        const activeGate = hist.pending_gate ?? null;
        this.clearSessionGates(sessionId, activeGate?.tool_call_id);

        const turnStatus = hist.session?.turn_status;
        const messages = convertCloudEntriesToHistoryMessages(entries, {
          turnStatus,
          pendingGate: activeGate,
        });
        this.sendHostMessage({ type: 'currentSession', data: { sessionId } });
        this.sendHostMessage({
          type: 'historyMessages',
          sessionId,
          data: messages,
          permissionMode: hist.session?.permission_mode ?? 'default',
          ...(hasSnapshotCursor ? { replaceLive: true } : {}),
        });
        if (Array.isArray(hist.queue)) {
          this.emitQueueSnapshot(sessionId);
        }

        if (Array.isArray(hist.todos)) {
          this.sendRuntimeEvent({
            type: 'task_list',
            sessionId,
            timestamp: Date.now(),
            tasks: hist.todos.map((t, idx) => ({
              id: `todo_${idx}`,
              title: t.content,
              status: t.status,
            })),
          });
        }

        const isTurnActive =
          turnStatus === 'running' ||
          turnStatus === 'awaiting_approval' ||
          turnStatus === 'awaiting_question';
        if (isTurnActive) {
          this.sendHostMessage({ type: 'currentSession', data: { sessionId } });
          this.sendRuntimeEvent({
            type: 'state_change',
            sessionId,
            timestamp: Date.now(),
            state: 'thinking',
          });
          const seenInflightSeqs = new Set<number>();
          for (const evt of hist.inflight_events ?? []) {
            if (snapSeq !== undefined && evt.seq > snapSeq) continue;
            if (evt.seq > 0) {
              if (seenInflightSeqs.has(evt.seq)) continue;
              seenInflightSeqs.add(evt.seq);
            }
            this.translateCloudSessionEvent(evt);
          }
          if (activeGate) {
            this.emitPendingGate(sessionId, activeGate, Date.now());
          }
        }

        if (hasSnapshotCursor) {
          this.subscribedSeqBySession.set(sessionId, snapSeq!);
        } else if (!this.subscribedSeqBySession.has(sessionId)) {
          this.subscribedSeqBySession.set(sessionId, 0);
        }

        if (!isTurnActive && bufferEntry.events.length > 0) {
          this.sendHostMessage({ type: 'currentSession', data: { sessionId } });
        }
        drainBufferedEvents();
      }

      const afterSeq = hasSnapshotCursor
        ? (this.subscribedSeqBySession.get(sessionId) ?? snapSeq!)
        : Number.MAX_SAFE_INTEGER;

      if (!this.subscribedSessions.has(sessionId)) {
        const subRes = await this.callCloudRpc<{ last_seq?: number }>('session.subscribe', {
          session_id: sessionId,
          after_seq: afterSeq,
        });
        if (selectionGeneration !== this.sessionSelectionGeneration) return;
        this.subscribedSessions.add(sessionId);
        if (typeof subRes?.last_seq === 'number') {
          this.subscribedSeqBySession.set(
            sessionId,
            Math.max(this.subscribedSeqBySession.get(sessionId) ?? 0, subRes.last_seq),
          );
        }
      }
    } catch (error) {
      drainBufferedEvents();
      // A rejected history load from the previous workspace must not clear the
      // active view's running state through the global host error handler.
      if (selectionGeneration === this.sessionSelectionGeneration) throw error;
    }
  }

  private buildProviderCatalog(): ProviderCatalogData {
    return {
      activeProvider: 'vbot-cloud',
      activeModel: this.config.defaultModel,
      planProvider: 'vbot-cloud',
      planModel: 'claude-opus-4-6',
      providers: [
        {
          id: 'vbot-cloud',
          name: 'VBot Cloud Gateway',
          models: [
            'claude-sonnet-4-6',
            'claude-opus-4-6',
            'claude-haiku-4-5',
            'gpt-4.1',
            'gpt-4.1-mini',
            'deepseek-v3',
          ],
          defaultModel: 'claude-sonnet-4-6',
          smallFastModel: 'claude-haiku-4-5',
          planModel: 'claude-opus-4-6',
          supportsVision: true,
          credentialEnvName: 'VBOT_API_KEY',
          credentialSource: 'env',
        },
      ],
    };
  }

  private async handleRpcRequestFromWebview(req: RpcRequestEnvelope): Promise<void> {
    const replyOk = (result: unknown) => {
      this.sendHostMessage({ type: 'rpc:res', id: req.id, ok: true, result });
    };
    const replyErr = (code: RpcErrorCode, message: string) => {
      this.sendHostMessage({ type: 'rpc:res', id: req.id, ok: false, error: { code, message } });
    };

    try {
      switch (req.method) {
        case 'getProviderCatalog':
          replyOk(this.buildProviderCatalog());
          return;
        case 'getEcosystemData': {
          const eco: EcosystemData = {
            mcp: [],
            skills: [],
            hooks: [],
            plugins: [],
          };
          replyOk(eco);
          return;
        }
        case 'getWorkspaceEntries': {
          if (!this.config.selectedRunnerId || this.socket?.readyState !== WS_OPEN) {
            replyOk([]);
            return;
          }
          const queryParams = (req.params ?? {}) as WorkspaceEntriesQuery;
          const runner = this.runners.find((r) => r.runner_id === this.config.selectedRunnerId);
          const snap = await this.callCloudRpc<{ workspace_root?: string; files?: string[] }>(
            'workspace.files',
            {
              runner_id: this.config.selectedRunnerId,
              max_files: 400,
            },
          );
          const files = Array.isArray(snap?.files) ? snap.files : [];
          const root = snap?.workspace_root || runner?.workspace_root || '';
          replyOk(buildWorkspaceEntriesFromFiles(files, root, queryParams));
          return;
        }
        case 'pickAttachments':
          replyOk({ attachments: [], rejected: [] });
          return;
        case 'getAuditStats':
          replyOk({
            totalEvents: this.subscribedSeqBySession.get(this.activeSessionId ?? '') ?? 0,
            sessionCount: this.sessions.length,
            errorCount: 0,
            fileSize: 0,
          });
          return;
        case 'rewindPreview': {
          const p = (req.params ?? {}) as { sessionId?: string; targetMessageId?: string };
          const sid = p.sessionId || this.activeSessionId || '';
          let entries = this.entriesBySession.get(sid);
          let runnerId = this.sessions.find((s) => s.session_id === sid)?.runner_id ?? this.config.selectedRunnerId;
          if (sid && this.socket?.readyState === WS_OPEN) {
            try {
              const hist = await this.callCloudRpc<CloudSessionHistoryResponse>('session.history', {
                session_id: sid,
              });
              entries = hist.entries ?? [];
              this.entriesBySession.set(sid, entries);
              if (hist.session?.runner_id !== undefined) runnerId = hist.session.runner_id;
              if (hist.changes && !this.changeCheckpointsBySession.has(sid)) {
                this.hydrateChangesSnapshot(sid, hist.changes);
              }
            } catch {
              // fall back to local cache
            }
          }
          const targetIdx =
            p.targetMessageId && entries
              ? entries.findIndex((e) => e.id === p.targetMessageId)
              : -1;
          const turnIds = new Set<string>();
          if (entries && targetIdx >= 0) {
            for (const entry of entries.slice(targetIdx)) {
              if (entry.turn_id) turnIds.add(entry.turn_id);
            }
          }
          const checkpoints = this.changeCheckpointsBySession.get(sid) ?? [];
          const ledger = this.changeLedgerBySession.get(sid);
          const matchingCheckpoints =
            turnIds.size > 0
              ? checkpoints.filter((cp) => turnIds.has(cp.turnId))
              : checkpoints.slice(-1);
          const touchedPaths = new Set<string>();
          let insertions = 0;
          let deletions = 0;
          for (const cp of matchingCheckpoints) {
            for (const path of cp.files.keys()) {
              if (!touchedPaths.has(path)) {
                touchedPaths.add(path);
                const cur = ledger?.get(path);
                const before = cp.files.get(path)?.entry;
                insertions += Math.max(0, (cur?.added ?? 0) - (before?.added ?? 0));
                deletions += Math.max(0, (cur?.removed ?? 0) - (before?.removed ?? 0));
              }
            }
          }
          replyOk({
            canRestore: Boolean(runnerId) && (targetIdx >= 0 || !p.targetMessageId),
            filesChanged: Array.from(touchedPaths),
            insertions,
            deletions,
          });
          return;
        }
        case 'editHistoryMessage': {
          const p = req.params as {
            requestId: string;
            sessionId: string;
            targetMessageId: string;
            content: string;
            operation?: 'edit' | 'retry';
            rewindMode?: 'both' | 'conversation' | 'code';
          };
          const hist = await this.callCloudRpc<CloudSessionHistoryResponse>(
            'session.history',
            { session_id: p.sessionId },
          );
          if (hist.changes && !this.changeCheckpointsBySession.has(p.sessionId)) {
            this.hydrateChangesSnapshot(p.sessionId, hist.changes);
          }
          const entries = hist.entries ?? [];
          const targetIdx = entries.findIndex((e) => e.id === p.targetMessageId);
          if (targetIdx < 0) {
            replyErr('invalid_params', `Target message ${p.targetMessageId} not found in session history`);
            return;
          }
          const parentEntryId = targetIdx > 0 ? entries[targetIdx - 1].id : '';
          const turnIds: string[] = [];
          const seenTurns = new Set<string>();
          for (const entry of entries.slice(targetIdx)) {
            if (entry.turn_id && !seenTurns.has(entry.turn_id)) {
              seenTurns.add(entry.turn_id);
              turnIds.push(entry.turn_id);
            }
          }
          const mode = p.rewindMode ?? 'conversation';
          const rewindCode = mode === 'code' || mode === 'both';
          const rewindConversation = mode === 'conversation' || mode === 'both';

          const rewindRes = await this.callCloudRpc<{
            restored_files?: string[];
            deleted_new_files?: string[];
          }>('session.rewind', {
            session_id: p.sessionId,
            to_entry_id: parentEntryId,
            from_turn_id: turnIds[0] ?? '',
            turn_ids: turnIds,
            rewind_code: rewindCode,
            rewind_conversation: rewindConversation,
          });
          replyOk({ accepted: true });

          const replacementId = `msg_${crypto.randomUUID()}`;
          this.sendRuntimeEvent({
            type: 'conversation_edited',
            sessionId: p.sessionId,
            timestamp: Date.now(),
            edit: {
              requestId: p.requestId,
              operation: p.operation,
              targetMessageId: p.targetMessageId,
              replacementMessageId: replacementId,
              content: p.content,
              removedCount: entries.length - targetIdx - 1,
              filesRewound: Boolean(rewindRes?.restored_files?.length || rewindRes?.deleted_new_files?.length),
              mode,
              rewoundFiles: [
                ...(rewindRes?.restored_files ?? []),
                ...(rewindRes?.deleted_new_files ?? []),
              ],
            },
          });
          if (mode === 'code') {
            return;
          }
          await this.ensureSubscribed(p.sessionId);
          this.recordKnownMessageId(p.sessionId, replacementId);
          this.recordLocalPrompt(p.sessionId, p.content);
          try {
            await this.callCloudRpc('turn.submit', {
              session_id: p.sessionId,
              message_id: replacementId,
              prompt: p.content,
            });
          } catch (submitErr) {
            this.sendRuntimeEvent({
              type: 'conversation_edit_generation_failed',
              sessionId: p.sessionId,
              timestamp: Date.now(),
              edit: {
                requestId: p.requestId,
                replacementMessageId: replacementId,
                error: submitErr instanceof Error ? submitErr.message : String(submitErr),
              },
            });
          }
          return;
        }
        default:
          replyErr('unknown_method', `Unsupported RPC method: ${req.method}`);
      }
    } catch (err) {
      replyErr('internal', err instanceof Error ? err.message : String(err));
    }
  }

  private async handleOutboundFromWebview(rawMsg: unknown): Promise<void> {
    if (isRpcRequest(rawMsg)) {
      await this.handleRpcRequestFromWebview(rawMsg);
      return;
    }
    if (typeof rawMsg !== 'object' || rawMsg === null) return;
    const msg = rawMsg as Record<string, unknown>;
    const type = typeof msg.type === 'string' ? msg.type : '';
    let requestSelectionGeneration: number | undefined;

    try {
      switch (type) {
        case 'uiReady':
          this.sendHostMessage({
            type: 'settingsChanged',
            data: {
              bypassPermissionsAvailable: true,
              defaultPermissionMode: this.permissionMode,
              permissionMode: this.permissionMode,
              model: this.config.defaultModel,
            },
          });
          this.sendHostMessage({ type: 'perfConfig', data: { enabled: false } });
          this.sendHostMessage({ type: 'providerCatalog', data: this.buildProviderCatalog() });
          void this.refreshRunners();
          void this.refreshSessions();
          break;

        case 'getPerfConfig':
          this.sendHostMessage({ type: 'perfConfig', data: { enabled: false } });
          break;

        case 'getProviderCatalog':
          this.sendHostMessage({ type: 'providerCatalog', data: this.buildProviderCatalog() });
          break;

        case 'getDesktopWorkspaceState':
        case 'refreshContext':
          void this.refreshWorkspaceContext();
          break;

        case 'listSessions':
        case 'listHistory':
          await this.refreshSessions();
          break;

        case 'newSession': {
          const selectionGeneration = ++this.sessionSelectionGeneration;
          requestSelectionGeneration = selectionGeneration;
          const targetRunner =
            this.config.selectedRunnerId || (this.auth.sandboxPoolReady ? 'auto:vm' : '');
          const created = await this.callCloudRpc<{ session_id: string }>('session.create', {
            runner_id: targetRunner,
            model: this.config.defaultModel,
            permission_mode: this.permissionMode,
          });
          if (selectionGeneration !== this.sessionSelectionGeneration) return;
          this.activeSessionId = created.session_id;
          this.notifyListeners();
          await this.ensureSubscribed(created.session_id);
          if (selectionGeneration !== this.sessionSelectionGeneration) return;
          void this.refreshIdentityAndSandboxes();
          await this.refreshSessions();
          if (selectionGeneration !== this.sessionSelectionGeneration) return;
          this.sendHostMessage({
            type: 'currentSession',
            data: { sessionId: created.session_id },
          });
          break;
        }

        case 'switchSession':
        case 'loadHistory':
        case 'resumeHistory': {
          const sid = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          if (sid) await this.openSession(sid);
          break;
        }

        case 'deleteSession':
        case 'deleteHistory': {
          const sid = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          if (sid) {
            await this.callCloudRpc('session.delete', { session_id: sid });
            this.latestDiffBySession.delete(sid);
            this.changeLedgerBySession.delete(sid);
            this.changeCheckpointsBySession.delete(sid);
            this.entriesBySession.delete(sid);
            this.knownMessageIdsBySession.delete(sid);
            this.localSubmittedPromptsBySession.delete(sid);
            this.queueItemsBySession.delete(sid);
            this.subscribedSeqBySession.delete(sid);
            this.subscribedSessions.delete(sid);
            this.gappedSessions.delete(sid);
            this.pendingHistoryBuffers.delete(sid);
            this.clearSessionGates(sid);
            if (this.activeSessionId === sid) {
              this.activeSessionId = null;
              this.sendHostMessage({ type: 'currentSession', data: { sessionId: null } });
            }
            await this.refreshSessions();
          }
          break;
        }

        case 'forkSession':
        case 'forkThread': {
          const srcId =
            typeof msg.sourceSessionId === 'string' ? msg.sourceSessionId : this.activeSessionId;
          if (srcId) {
            const forked = await this.callCloudRpc<{ session_id: string }>('session.fork', {
              source_session_id: srcId,
            });
            await this.refreshSessions();
            await this.openSession(forked.session_id);
          }
          break;
        }

        case 'send': {
          const selectionGeneration = this.sessionSelectionGeneration;
          requestSelectionGeneration = selectionGeneration;
          const rawContent = typeof msg.content === 'string' ? msg.content : '';
          const attachments = Array.isArray(msg.attachments)
            ? (msg.attachments as Array<{ name?: string; path?: string; content?: string }>)
            : [];
          const formattedPrompt = formatPromptWithAttachments(rawContent, attachments);
          if (!formattedPrompt.trim()) break;

          let sessionId =
            (typeof msg.resumeSessionId === 'string' && msg.resumeSessionId) ||
            this.activeSessionId;
          if (!sessionId) {
            const targetRunner =
              this.config.selectedRunnerId || (this.auth.sandboxPoolReady ? 'auto:vm' : '');
            const created = await this.callCloudRpc<{ session_id: string }>('session.create', {
              runner_id: targetRunner,
              model: this.config.defaultModel,
              permission_mode: this.permissionMode,
            });
            if (selectionGeneration !== this.sessionSelectionGeneration) return;
            sessionId = created.session_id;
            this.activeSessionId = sessionId;
            this.notifyListeners();
            // Emit `session_bound` first so `@vcoder/ui` migrates optimistic pre-session messages!
            this.sendRuntimeEvent({
              type: 'session_bound',
              sessionId,
              runtimeSessionId: sessionId,
              timestamp: Date.now(),
            });
            await this.ensureSubscribed(sessionId);
            if (selectionGeneration !== this.sessionSelectionGeneration) return;
            void this.refreshIdentityAndSandboxes();
            await this.refreshSessions();
            if (selectionGeneration !== this.sessionSelectionGeneration) return;
            this.sendHostMessage({ type: 'currentSession', data: { sessionId } });
          } else {
            await this.ensureSubscribed(sessionId);
          }

          if (selectionGeneration !== this.sessionSelectionGeneration) return;
          const clientMessageId =
            typeof msg.messageId === 'string' && msg.messageId ? msg.messageId : undefined;
          if (clientMessageId) {
            this.recordKnownMessageId(sessionId, clientMessageId);
          }
          this.recordLocalPrompt(sessionId, formattedPrompt);
          await this.callCloudRpc('turn.submit', {
            session_id: sessionId,
            ...(clientMessageId ? { message_id: clientMessageId } : {}),
            prompt: formattedPrompt,
            priority: 'later',
          });
          void this.refreshSessions();
          break;
        }

        case 'queueEnqueue': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId;
          const text = typeof msg.content === 'string' ? msg.content : '';
          const itemId = typeof msg.id === 'string' ? msg.id : crypto.randomUUID();
          const priority = msg.priority === 'now' ? 'now' : 'next';
          if (!sid || !text.trim()) break;

          const q = this.queueItemsBySession.get(sid) ?? [];
          if (!q.some((existing) => existing.id === itemId)) {
            q.push({ id: itemId, text, priority });
            // Match the server's priority order while retaining FIFO within each priority.
            q.sort((a, b) => Number(a.priority !== 'now') - Number(b.priority !== 'now'));
            this.queueItemsBySession.set(sid, q);
            this.emitQueueSnapshot(sid);
          }

          try {
            await this.callCloudRpc('turn.submit', {
              session_id: sid,
              prompt: text,
              priority,
              message_id: itemId,
            });
          } catch (enqueueErr) {
            const cur = this.queueItemsBySession.get(sid);
            if (cur) {
              this.queueItemsBySession.set(
                sid,
                cur.filter((item) => item.id !== itemId),
              );
              this.emitQueueSnapshot(sid);
            }
            throw enqueueErr;
          }
          break;
        }

        case 'cancel': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId;
          if (sid) {
            await this.callCloudRpc('turn.cancel', { session_id: sid });
          }
          break;
        }

        case 'queueRemove': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId;
          const id = typeof msg.id === 'string' ? msg.id : '';
          if (!sid || !id) break;
          const cur = this.queueItemsBySession.get(sid);
          if (cur) {
            this.queueItemsBySession.set(
              sid,
              cur.filter((item) => item.id !== id),
            );
            this.emitQueueSnapshot(sid);
          }
          await this.callCloudRpc('queue.remove', { session_id: sid, message_id: id });
          break;
        }

        case 'queueClear': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId;
          if (!sid) break;
          if (this.queueItemsBySession.has(sid)) {
            this.queueItemsBySession.set(sid, []);
            this.emitQueueSnapshot(sid);
          }
          await this.callCloudRpc('queue.clear', { session_id: sid });
          break;
        }

        case 'queueSteer': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId;
          const id = typeof msg.id === 'string' ? msg.id : '';
          if (!sid || !id) break;
          const cur = this.queueItemsBySession.get(sid);
          if (cur) {
            const next = cur.map((item) =>
              item.id === id ? { ...item, priority: 'now' as const } : item,
            );
            next.sort((a, b) => Number(a.priority !== 'now') - Number(b.priority !== 'now'));
            this.queueItemsBySession.set(sid, next);
            this.emitQueueSnapshot(sid);
          }
          await this.callCloudRpc('queue.steer', { session_id: sid, message_id: id });
          break;
        }

        case 'queueUpdate': {
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId;
          const id = typeof msg.id === 'string' ? msg.id : '';
          const content = typeof msg.content === 'string' ? msg.content : '';
          if (!sid || !id || !content.trim()) break;
          const cur = this.queueItemsBySession.get(sid);
          if (cur) {
            this.queueItemsBySession.set(
              sid,
              cur.map((item) => (item.id === id ? { ...item, text: content } : item)),
            );
            this.emitQueueSnapshot(sid);
          }
          await this.callCloudRpc('queue.update', {
            session_id: sid,
            message_id: id,
            prompt: content,
          });
          break;
        }

        case 'confirmTool': {
          const toolCallId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
          const confirmed = Boolean(msg.confirmed);
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId || '';
          const options = (msg.options ?? {}) as {
            remember?: string;
            trustAlways?: boolean;
            trust?: { duration?: string };
          };
          const gateKey = scopedToolKey(sid, toolCallId);
          const approvalId =
            this.approvalGateByToolCall.get(gateKey) ??
            (typeof msg.confirmationId === 'string' ? msg.confirmationId : '');
          if (!approvalId) break;

          const allowSession =
            confirmed &&
            (options.remember === 'session' ||
              options.remember === 'global' ||
              Boolean(options.trustAlways) ||
              options.trust?.duration === 'session' ||
              options.trust?.duration === 'persist');

          await this.callCloudRpc('approval.respond', {
            session_id: sid,
            approval_id: approvalId,
            decision: !confirmed ? 'deny' : allowSession ? 'allow_session' : 'allow_once',
          });
          this.approvalGateByToolCall.delete(gateKey);
          break;
        }

        case 'answerQuestion': {
          const toolCallId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
          const rawAnswer = typeof msg.answer === 'string' ? msg.answer : '';
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId || '';
          const gateKey = scopedToolKey(sid, toolCallId);
          const approvalIdForFeedback =
            this.approvalGateByToolCall.get(gateKey) ??
            (typeof msg.confirmationId === 'string' && msg.confirmationId.startsWith('appr_')
              ? msg.confirmationId
              : '');
          if (approvalIdForFeedback) {
            await this.callCloudRpc('approval.respond', {
              session_id: sid,
              approval_id: approvalIdForFeedback,
              decision: 'allow_once',
              ...(rawAnswer ? { feedback: rawAnswer } : {}),
            });
            this.approvalGateByToolCall.delete(gateKey);
            break;
          }

          const questionId =
            this.questionGateByToolCall.get(gateKey) ??
            (typeof msg.confirmationId === 'string' ? msg.confirmationId : '');
          if (!questionId) break;

          let answers: Record<string, string> = { response: rawAnswer };
          try {
            const parsed = JSON.parse(rawAnswer) as unknown;
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
              answers = Object.fromEntries(
                Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [
                  k,
                  Array.isArray(v) ? v.join(', ') : String(v ?? ''),
                ]),
              );
            }
          } catch {
            // plain-text answer
          }

          await this.callCloudRpc('question.respond', {
            session_id: sid,
            question_id: questionId,
            answers,
          });
          this.questionGateByToolCall.delete(gateKey);
          break;
        }

        case 'setPermissionMode': {
          const mode = msg.mode as PermissionMode | undefined;
          if (!mode) break;
          this.permissionMode = mode;
          const sid =
            (typeof msg.sessionId === 'string' && msg.sessionId) || this.activeSessionId;
          if (sid && this.socket?.readyState === WS_OPEN) {
            await this.callCloudRpc('session.set_mode', {
              session_id: sid,
              permission_mode: mode,
            });
          }
          this.sendHostMessage({
            type: 'settingsChanged',
            sessionId: sid ?? undefined,
            data: { permissionMode: mode },
          });
          break;
        }

        case 'setPlanMode': {
          const enabled = Boolean(msg.enabled);
          const nextMode: PermissionMode = enabled ? 'plan' : 'default';
          this.permissionMode = nextMode;
          if (this.activeSessionId && this.socket?.readyState === WS_OPEN) {
            await this.callCloudRpc('session.set_mode', {
              session_id: this.activeSessionId,
              permission_mode: nextMode,
            });
          }
          this.sendHostMessage({
            type: 'settingsChanged',
            sessionId: this.activeSessionId ?? undefined,
            data: { permissionMode: nextMode, planMode: enabled },
          });
          break;
        }

        case 'setModel': {
          const model = typeof msg.model === 'string' && msg.model ? msg.model : null;
          if (!model) break;
          this.updateConfig({ defaultModel: model });
          if (this.activeSessionId && this.socket?.readyState === WS_OPEN) {
            await this.callCloudRpc('session.set_model', {
              session_id: this.activeSessionId,
              model,
            });
          }
          this.sendHostMessage({
            type: 'settingsChanged',
            sessionId: this.activeSessionId ?? undefined,
            data: { model },
          });
          break;
        }

        case 'openFile':
        case 'readFile': {
          const path = typeof msg.path === 'string' ? msg.path : '';
          if (!path || !this.config.selectedRunnerId) break;
          const res = await this.callCloudRpc<{ path: string; content: string }>(
            'workspace.read_file',
            {
              runner_id: this.config.selectedRunnerId,
              path,
            },
          );
          if (type === 'openFile') {
            const viewerData: FileViewerData = {
              mode: 'file',
              path: res.path,
              content: res.content,
            };
            this.sendHostMessage({ type: 'fileViewerContent', data: viewerData });
          } else {
            this.sendHostMessage({
              type: 'fileContent',
              data: { path: res.path, content: res.content },
            });
          }
          break;
        }

        case 'getWorkspaceEntries': {
          if (!this.config.selectedRunnerId || this.socket?.readyState !== WS_OPEN) {
            this.sendHostMessage({ type: 'workspaceEntries', data: [] });
            break;
          }
          const runner = this.runners.find((r) => r.runner_id === this.config.selectedRunnerId);
          const snap = await this.callCloudRpc<{ workspace_root?: string; files?: string[] }>(
            'workspace.files',
            {
              runner_id: this.config.selectedRunnerId,
              max_files: 400,
            },
          );
          const files = Array.isArray(snap?.files) ? snap.files : [];
          const root = snap?.workspace_root || runner?.workspace_root || '';
          this.sendHostMessage({
            type: 'workspaceEntries',
            data: buildWorkspaceEntriesFromFiles(files, root, {
              query: typeof msg.query === 'string' ? msg.query : undefined,
              recursive: msg.recursive === true,
            }),
          });
          break;
        }

        case 'getChangeLedger': {
          const sid = typeof msg.sessionId === 'string' ? msg.sessionId : this.activeSessionId;
          this.emitChangeLedger(sid);
          break;
        }

        case 'openDiff': {
          const path = typeof msg.path === 'string' ? msg.path : '';
          const sid = typeof msg.sessionId === 'string' ? msg.sessionId : this.activeSessionId;
          const diff =
            (typeof msg.diff === 'string' && msg.diff) ||
            this.latestDiffBySession.get(sid ?? '')?.get(path) ||
            '';
          this.sendHostMessage({
            type: 'fileViewerContent',
            data: {
              mode: 'diff',
              path,
              diff,
              diffSource: 'provided',
            },
          });
          break;
        }

        case 'openExternal': {
          const url = typeof msg.url === 'string' ? msg.url : '';
          if (url && typeof window !== 'undefined') {
            window.open(url, '_blank', 'noopener,noreferrer');
          }
          break;
        }

        case 'loginWithSso':
          this.loginWithSso();
          break;

        case 'logoutSso':
          this.logout();
          break;

        default:
          // Heartbeats (`webviewHeartbeat`) and non-critical host notifications are safe no-ops
          break;
      }
    } catch (err) {
      if (requestSelectionGeneration !== undefined && requestSelectionGeneration !== this.sessionSelectionGeneration) return;
      this.sendHostMessage({
        type: 'error',
        data: {
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private emitQueueSnapshot(sessionId: string): void {
    const q = this.queueItemsBySession.get(sessionId) ?? [];
    this.queueRevision += 1;
    this.sendRuntimeEvent({
      type: 'queue_changed',
      sessionId,
      timestamp: Date.now(),
      revision: this.queueRevision,
      items: q.map((item) => ({
        id: item.id,
        text: item.text,
        mode: 'prompt',
        priority: item.priority,
        editable: true,
      })),
    });
  }

  private emitChangeLedger(sessionId: string | null): void {
    this.sendHostMessage({
      type: 'changeLedger',
      data: {
        sessionId,
        entries: Array.from(this.changeLedgerBySession.get(sessionId ?? '')?.values() ?? []),
      },
    });
  }

  private checkpointChange(sessionId: string, turnId: string, path: string): void {
    const checkpoints = this.changeCheckpointsBySession.get(sessionId) ?? [];
    let checkpoint = checkpoints.find((entry) => entry.turnId === turnId);
    if (!checkpoint) {
      checkpoint = { turnId, files: new Map() };
      checkpoints.push(checkpoint);
      this.changeCheckpointsBySession.set(sessionId, checkpoints);
    }
    if (!checkpoint.files.has(path)) {
      checkpoint.files.set(path, {
        entry: this.changeLedgerBySession.get(sessionId)?.get(path),
        diff: this.latestDiffBySession.get(sessionId)?.get(path),
      });
    }
  }

  private recordKnownMessageId(sessionId: string, messageId: string): void {
    if (!sessionId || !messageId) return;
    const set = this.knownMessageIdsBySession.get(sessionId) ?? new Set<string>();
    set.add(messageId);
    this.knownMessageIdsBySession.set(sessionId, set);
  }

  private hasKnownMessageId(sessionId: string, messageId: string | undefined): boolean {
    if (!sessionId || !messageId) return false;
    return this.knownMessageIdsBySession.get(sessionId)?.has(messageId) ?? false;
  }

  private recordLocalPrompt(sessionId: string, prompt: string): void {
    if (!sessionId || !prompt) return;
    const list = this.localSubmittedPromptsBySession.get(sessionId) ?? [];
    list.push(prompt);
    this.localSubmittedPromptsBySession.set(sessionId, list);
  }

  private consumeLocalPrompt(sessionId: string, prompt: unknown): boolean {
    if (typeof prompt !== 'string' || !prompt) return false;
    const list = this.localSubmittedPromptsBySession.get(sessionId);
    if (!list || list.length === 0) return false;
    const idx = list.indexOf(prompt);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  private applyRewoundChanges(sessionId: string, payload: Record<string, unknown>): void {
    if (payload.rewind_code === false) {
      return;
    }
    const restoredPaths = [payload.restored_files, payload.deleted_new_files]
      .flatMap((value) => Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string') : []);
    const ledger = this.changeLedgerBySession.get(sessionId);
    const diffs = this.latestDiffBySession.get(sessionId);
    const checkpoints = this.changeCheckpointsBySession.get(sessionId) ?? [];
    const turnIds = Array.isArray(payload.turn_ids)
      ? payload.turn_ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    const fromTurn = typeof payload.from_turn_id === 'string' ? payload.from_turn_id : '';
    const start =
      turnIds.length > 0
        ? checkpoints.findIndex((entry) => turnIds.includes(entry.turnId))
        : fromTurn
          ? checkpoints.findIndex((entry) => entry.turnId === fromTurn)
          : checkpoints.length - 1;
    // The runner consumes every snapshot in the rewound range, including
    // failed paths. Keep their applied ledger state, but do not retry a stale
    // checkpoint when a later request rewinds the preceding turn.
    const rewoundCheckpoints = start >= 0 ? checkpoints.splice(start) : [];
    const recoveredPaths = new Set<string>();
    // The persisted session_rewound event is authoritative. Processing its RPC
    // response as well would undo the previous turn a second time.
    if (rewoundCheckpoints.length > 0) {
      for (let index = rewoundCheckpoints.length - 1; index >= 0; index -= 1) {
        const checkpoint = rewoundCheckpoints[index];
        for (const path of restoredPaths) {
          const before = checkpoint.files.get(path);
          if (!before) continue;
          if (before.entry) ledger?.set(path, before.entry);
          else ledger?.delete(path);
          if (before.diff !== undefined) diffs?.set(path, before.diff);
          else diffs?.delete(path);
          recoveredPaths.add(path);
        }
      }
    }
    // A rewind from another client may precede our local checkpoints. Never
    // keep a known-stale diff when no pre-turn review state is available.
    for (const path of restoredPaths) {
      if (!recoveredPaths.has(path)) {
        ledger?.delete(path);
        diffs?.delete(path);
      }
    }
    this.changeCheckpointsBySession.set(sessionId, checkpoints);
    if (restoredPaths.length > 0) this.emitChangeLedger(sessionId);
  }

  private consumeQueuedMessage(
    sessionId: string,
    prompt: unknown,
    priority?: unknown,
    messageId?: unknown,
  ) {
    const q = this.queueItemsBySession.get(sessionId);
    if (!q || q.length === 0) return undefined;
    let index = -1;
    if (typeof messageId === 'string' && messageId) {
      index = q.findIndex((item) => item.id === messageId);
    }
    if (index < 0) {
      index = q.findIndex(
        (item) =>
          item.text === prompt && (priority === undefined || item.priority === priority),
      );
    }
    if (index < 0) return undefined;
    const [item] = q.splice(index, 1);
    this.emitQueueSnapshot(sessionId);
    return item;
  }

  private translateCloudSessionEvent(evt: CloudSessionEvent): void {
    const sessionId = evt.session_id;
    const ts = evt.timestamp_ms || Date.now();
    const p = evt.payload ?? {};

    switch (evt.kind) {
      case 'message_queued': {
        const id =
          (typeof p.message_id === 'string' && p.message_id) ||
          (typeof p.uuid === 'string' && p.uuid) ||
          '';
        const text = typeof p.prompt === 'string' ? p.prompt : '';
        const priority: 'now' | 'next' = p.priority === 'now' ? 'now' : 'next';
        if (!id || !text) break;
        const q = this.queueItemsBySession.get(sessionId) ?? [];
        if (!q.some((item) => item.id === id)) {
          q.push({ id, text, priority });
          q.sort((a, b) => Number(a.priority !== 'now') - Number(b.priority !== 'now'));
          this.queueItemsBySession.set(sessionId, q);
          this.emitQueueSnapshot(sessionId);
        }
        break;
      }

      case 'messages_cancelled': {
        const cancelledIds = new Set(Array.isArray(p.message_ids)
          ? p.message_ids.filter((id): id is string => typeof id === 'string') : []);
        if (cancelledIds.size === 0) break;
        const queue = this.queueItemsBySession.get(sessionId) ?? [];
        this.queueItemsBySession.set(sessionId, queue.filter((item) => !cancelledIds.has(item.id)));
        this.emitQueueSnapshot(sessionId);
        break;
      }

      case 'queue_updated': {
        const id = typeof p.message_id === 'string' ? p.message_id : '';
        if (!id) break;
        const queue = this.queueItemsBySession.get(sessionId);
        if (!queue) break;
        const next: Array<{ id: string; text: string; priority: 'now' | 'next' }> = queue.map(
          (item) => ({
            ...item,
            ...(item.id === id && typeof p.prompt === 'string' ? { text: p.prompt } : {}),
            ...(item.id === id && (p.priority === 'now' || p.priority === 'next')
              ? { priority: p.priority === 'now' ? 'now' : 'next' }
              : {}),
          }),
        );
        next.sort((a, b) => Number(a.priority !== 'now') - Number(b.priority !== 'now'));
        this.queueItemsBySession.set(sessionId, next);
        this.emitQueueSnapshot(sessionId);
        break;
      }

      case 'session_rewound': {
        this.applyRewoundChanges(sessionId, p);
        break;
      }

      case 'turn_started': {
        const msgId =
          (typeof p.entry_id === 'string' && p.entry_id) ||
          (typeof p.message_id === 'string' && p.message_id) ||
          undefined;
        const shifted = this.consumeQueuedMessage(sessionId, p.prompt, undefined, msgId);
        const wasLocalSend = this.consumeLocalPrompt(sessionId, p.prompt);
        const alreadyKnown = this.hasKnownMessageId(sessionId, msgId);
        if (msgId) this.recordKnownMessageId(sessionId, msgId);

        if (shifted) {
          this.sendRuntimeEvent({
            type: 'queued_message_delivered',
            sessionId,
            timestamp: ts,
            origin: 'user',
            text: shifted.text,
            queueItemId: shifted.id,
          });
        } else if (!wasLocalSend && !alreadyKnown && typeof p.prompt === 'string' && p.prompt.trim()) {
          this.sendRuntimeEvent({
            type: 'queued_message_delivered',
            sessionId,
            timestamp: ts,
            origin: 'user',
            text: p.prompt,
            queueItemId: msgId,
          });
        }
        this.sendRuntimeEvent({
          type: 'state_change',
          sessionId,
          timestamp: ts,
          state: 'thinking',
        });
        break;
      }

      case 'steering_injected': {
        const promptText = typeof p.prompt === 'string' ? p.prompt : '';
        const msgId =
          (typeof p.entry_id === 'string' && p.entry_id) ||
          (typeof p.message_id === 'string' && p.message_id) ||
          (typeof p.uuid === 'string' && p.uuid) ||
          undefined;
        const shifted = this.consumeQueuedMessage(sessionId, promptText, p.priority, msgId);
        if (msgId) this.recordKnownMessageId(sessionId, msgId);
        this.sendRuntimeEvent({
          type: 'queued_message_delivered',
          sessionId,
          timestamp: ts,
          origin: 'user',
          text: promptText,
          queueItemId: shifted?.id ?? msgId,
        });
        break;
      }

      case 'text_delta': {
        const delta = typeof p.delta === 'string' ? p.delta : '';
        if (delta) {
          this.sendRuntimeEvent({
            type: 'text_delta',
            sessionId,
            timestamp: ts,
            text: delta,
          });
        }
        break;
      }

      case 'thinking_delta': {
        const delta = typeof p.delta === 'string' ? p.delta : '';
        if (delta) {
          this.sendRuntimeEvent({
            type: 'thinking_delta',
            sessionId,
            timestamp: ts,
            text: delta,
          });
        }
        break;
      }

      case 'tool_started': {
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : '';
        const toolName = typeof p.tool_name === 'string' ? p.tool_name : 'Tool';
        const input =
          typeof p.arguments === 'object' && p.arguments !== null
            ? (p.arguments as Record<string, unknown>)
            : {};
        const tKey = scopedToolKey(sessionId, callId);
        this.streamOutputByToolCall.set(tKey, '');
        this.toolInputByCallId.set(tKey, input);
        this.sendRuntimeEvent({
          type: 'tool_use',
          sessionId,
          timestamp: ts,
          toolCall: {
            id: callId,
            name: toolName,
            input,
            status: 'running',
          },
        });
        break;
      }

      case 'tool_stream': {
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : '';
        const chunk = typeof p.chunk === 'string' ? p.chunk : '';
        if (callId && chunk) {
          const tKey = scopedToolKey(sessionId, callId);
          const next = (this.streamOutputByToolCall.get(tKey) ?? '') + chunk;
          this.streamOutputByToolCall.set(tKey, next);
        }
        break;
      }

      case 'tool_finished': {
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : '';
        const tKey = scopedToolKey(sessionId, callId);
        const status = typeof p.status === 'string' ? p.status : 'ok';
        const isError = status !== 'ok';
        const output =
          typeof p.output === 'string' && p.output.length > 0
            ? p.output
            : typeof p.error === 'string'
              ? p.error
              : this.streamOutputByToolCall.get(tKey) ?? `Completed (${status})`;
        this.streamOutputByToolCall.delete(tKey);

        this.sendRuntimeEvent({
          type: 'tool_result',
          sessionId,
          timestamp: ts,
          toolResult: {
            id: callId,
            content: output,
            isError,
          },
        });

        const unifiedDiff = typeof p.unified_diff === 'string' ? p.unified_diff : '';
        const cachedInput = this.toolInputByCallId.get(tKey) ?? {};
        const rawPath =
          (typeof p.file_path === 'string' && p.file_path) ||
          (typeof cachedInput.file_path === 'string' && cachedInput.file_path) ||
          (typeof cachedInput.path === 'string' && cachedInput.path) ||
          undefined;
        if (!unifiedDiff && !isError) {
          const toolName = typeof p.tool_name === 'string' ? p.tool_name : '';
          const isWrite = toolName === 'fs.write' || toolName === 'Write';
          const isEdit = toolName === 'fs.edit' || toolName === 'Edit';
          if (isWrite || isEdit) {
            // These runner tools snapshot before writing even when content is
            // unchanged. Their output reports the canonical relative path;
            // the input can instead be absolute or contain a leading "./".
            const reportedPath = isWrite
              ? /^Wrote ([\s\S]+)$/.exec(output)?.[1]
              : /^Updated ([\s\S]+) \(\d+ replacements?\)$/.exec(output)?.[1];
            const filePath = reportedPath || rawPath?.replace(/^(?:\.\/)+/, '');
            if (filePath) this.checkpointChange(sessionId, evt.turn_id, filePath);
          }
        }
        if (unifiedDiff && !isError) {
          const filePath = extractDiffTargetPath(unifiedDiff, rawPath);
          this.checkpointChange(sessionId, evt.turn_id, filePath);
          const diffs = this.latestDiffBySession.get(sessionId) ?? new Map<string, string>();
          diffs.set(filePath, unifiedDiff);
          this.latestDiffBySession.set(sessionId, diffs);
          const changeType = unifiedDiff.includes('--- /dev/null') ? 'created'
            : unifiedDiff.includes('+++ /dev/null') ? 'deleted' : 'modified';
          const ledger = this.changeLedgerBySession.get(sessionId) ?? new Map<string, ChangeLedgerEntry>();
          const previous = ledger.get(filePath);
          const stats = getDiffLineStats(unifiedDiff);
          ledger.set(filePath, {
            sessionId,
            path: filePath,
            changeType: previous?.changeType === 'created' && changeType === 'modified' ? 'created' : changeType,
            status: 'applied',
            added: (previous?.added ?? 0) + stats.added,
            removed: (previous?.removed ?? 0) + stats.removed,
            timestamp: previous?.timestamp ?? ts,
            updatedAt: ts,
            // The runner has already written the file; this bridge exposes no file-revert RPC.
            canRevert: false,
          });
          this.changeLedgerBySession.set(sessionId, ledger);
          this.sendRuntimeEvent({
            type: 'file_change',
            sessionId,
            timestamp: ts,
            change: {
              changeType,
              path: filePath,
              diff: unifiedDiff,
              proposed: false,
            },
          });
          this.emitChangeLedger(sessionId);
        }
        break;
      }

      case 'todos_updated': {
        const todos = Array.isArray(p.todos) ? (p.todos as CloudTodoItem[]) : [];
        this.sendRuntimeEvent({
          type: 'task_list',
          sessionId,
          timestamp: ts,
          tasks: todos.map((t, i) => ({
            id: `todo_${i}`,
            title: t.content,
            status: t.status,
          })),
        });
        break;
      }

      case 'approval_requested': {
        const approvalId = typeof p.approval_id === 'string' ? p.approval_id : '';
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : approvalId;
        const toolName = typeof p.tool_name === 'string' ? p.tool_name : 'Tool';
        const reason = typeof p.reason === 'string' ? p.reason : `Approve ${toolName}`;
        const args =
          typeof p.arguments === 'object' && p.arguments !== null
            ? (p.arguments as Record<string, unknown>)
            : {};

        const tKey = scopedToolKey(sessionId, callId);
        this.approvalGateByToolCall.set(tKey, approvalId);
        this.toolInputByCallId.set(tKey, args);

        this.sendRuntimeEvent({
          type: 'tool_use',
          sessionId,
          timestamp: ts,
          toolCall: {
            id: callId,
            name: toolName,
            input: args,
            status: 'pending',
          },
        });

        const cmd = typeof args.command === 'string' ? args.command : undefined;
        const filePath =
          (typeof args.file_path === 'string' && args.file_path) ||
          (typeof args.path === 'string' && args.path) ||
          undefined;
        const planSummary = typeof args.plan === 'string' ? args.plan : undefined;
        const rawOutbound =
          typeof p.outbound_request === 'object' && p.outbound_request !== null
            ? (p.outbound_request as {
                destination?: string;
                query?: string;
                allowed_domains?: string[];
                blocked_domains?: string[];
                max_results?: number;
              })
            : undefined;
        const outboundRequest =
          rawOutbound?.destination && rawOutbound?.query
            ? {
                destination: rawOutbound.destination,
                query: rawOutbound.query,
                ...(Array.isArray(rawOutbound.allowed_domains)
                  ? { allowedDomains: rawOutbound.allowed_domains }
                  : {}),
                ...(Array.isArray(rawOutbound.blocked_domains)
                  ? { blockedDomains: rawOutbound.blocked_domains }
                  : {}),
                maxResults:
                  typeof rawOutbound.max_results === 'number' ? rawOutbound.max_results : 8,
              }
            : undefined;

        this.sendRuntimeEvent({
          type: 'confirmation_request',
          sessionId,
          timestamp: ts,
          request: {
            id: approvalId,
            confirmationId: approvalId,
            confirmationType: inferConfirmationType(toolName),
            toolCallId: callId,
            summary: reason,
            details: {
              command: cmd,
              filePath,
              planSummary,
              ...(outboundRequest ? { outboundRequest } : {}),
              riskLevel: cmd ? 'medium' : 'low',
            },
          },
        });
        break;
      }

      case 'approval_resolved': {
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : '';
        if (callId) {
          this.approvalGateByToolCall.delete(scopedToolKey(sessionId, callId));
          this.sendRuntimeEvent({
            type: 'permission_resolved',
            sessionId,
            timestamp: ts,
            request: { id: callId },
          });
        }
        break;
      }

      case 'question_requested': {
        const questionId = typeof p.question_id === 'string' ? p.question_id : '';
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : questionId;
        const args =
          typeof p.arguments === 'object' && p.arguments !== null
            ? (p.arguments as Record<string, unknown>)
            : {};
        this.questionGateByToolCall.set(scopedToolKey(sessionId, callId), questionId);

        this.sendRuntimeEvent({
          type: 'tool_use',
          sessionId,
          timestamp: ts,
          toolCall: {
            id: callId,
            name: 'AskUserQuestion',
            input: args,
            status: 'pending',
          },
        });

        const rawQuestions = Array.isArray(args.questions)
          ? (args.questions as UserQuestion[])
          : undefined;
        const firstQuestion = rawQuestions?.[0]?.question ?? '请确认以下问题以继续执行';

        this.sendRuntimeEvent({
          type: 'confirmation_request',
          sessionId,
          timestamp: ts,
          request: {
            id: questionId,
            confirmationId: questionId,
            confirmationType: 'user_question',
            toolCallId: callId,
            summary: firstQuestion,
            details: {
              question: firstQuestion,
              questionOptions: rawQuestions?.[0]?.options,
              questions: rawQuestions,
            },
          },
        });
        break;
      }

      case 'question_answered': {
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : '';
        if (callId) {
          this.questionGateByToolCall.delete(scopedToolKey(sessionId, callId));
          this.sendRuntimeEvent({
            type: 'permission_resolved',
            sessionId,
            timestamp: ts,
            request: { id: callId },
          });
        }
        break;
      }

      case 'subagent_started': {
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : '';
        const subId = typeof p.subagent_session === 'string' ? p.subagent_session : callId;
        const subType = typeof p.subagent_type === 'string' ? p.subagent_type : 'Explore';
        const desc = typeof p.description === 'string' ? p.description : subType;
        this.sendRuntimeEvent({
          type: 'subagent_run',
          sessionId,
          timestamp: ts,
          run: {
            id: subId,
            title: desc,
            subagentType: subType,
            status: 'running',
            toolUseId: callId,
            startedAt: ts,
          },
        });
        break;
      }

      case 'subagent_completed': {
        const callId = typeof p.tool_call_id === 'string' ? p.tool_call_id : '';
        const subId = typeof p.subagent_session === 'string' ? p.subagent_session : callId;
        const subType = typeof p.subagent_type === 'string' ? p.subagent_type : 'Explore';
        this.sendRuntimeEvent({
          type: 'subagent_run',
          sessionId,
          timestamp: ts,
          run: {
            id: subId,
            title: subType,
            subagentType: subType,
            status: 'completed',
            toolUseId: callId,
            completedAt: ts,
          },
        });
        break;
      }

      case 'permission_mode_changed': {
        const mode = p.mode as PermissionMode | undefined;
        if (mode) {
          this.permissionMode = mode;
          this.sendHostMessage({
            type: 'settingsChanged',
            sessionId,
            data: { permissionMode: mode, planMode: mode === 'plan' },
          });
        }
        break;
      }

      case 'session_compacted': {
        this.sendRuntimeEvent({
          type: 'context_compacted',
          sessionId,
          timestamp: ts,
          messagesRemoved: 0,
          reason: 'auto',
        });
        break;
      }

      case 'turn_completed': {
        const usageRaw =
          typeof p.usage === 'object' && p.usage !== null
            ? (p.usage as { input_tokens?: number; output_tokens?: number })
            : undefined;
        const usage = {
          inputTokens: usageRaw?.input_tokens ?? 0,
          outputTokens: usageRaw?.output_tokens ?? 0,
        };
        if (usage.inputTokens > 0 || usage.outputTokens > 0) {
          this.sendRuntimeEvent({
            type: 'token_usage',
            sessionId,
            timestamp: ts,
            usage,
          });
        }
        this.sendRuntimeEvent({
          type: 'session_complete',
          sessionId,
          timestamp: ts,
          reason: 'completed',
          usage,
        });
        void this.refreshSessions();
        break;
      }

      case 'turn_cancelled': {
        this.clearSessionGates(sessionId);
        this.sendRuntimeEvent({
          type: 'session_complete',
          sessionId,
          timestamp: ts,
          reason: 'cancelled',
        });
        break;
      }

      case 'turn_failed': {
        this.clearSessionGates(sessionId);
        const errMsg = typeof p.error === 'string' ? p.error : 'Agent turn failed';
        this.sendRuntimeEvent({
          type: 'error',
          sessionId,
          timestamp: ts,
          error: {
            code: 'MODEL_ERROR',
            message: errMsg,
            recoverable: false,
          },
        });
        this.sendRuntimeEvent({
          type: 'session_complete',
          sessionId,
          timestamp: ts,
          reason: 'error',
          error: {
            code: 'MODEL_ERROR',
            message: errMsg,
          },
        });
        break;
      }

      default:
        break;
    }
  }
}

function formatPromptWithAttachments(
  content: string,
  attachments: Array<{ name?: string; path?: string; content?: string }>,
): string {
  if (attachments.length === 0) return content;
  const blocks = attachments.map((att) => {
    const label = att.path || att.name || 'attachment';
    if (att.content) {
      return `<attachment path="${label}">\n${att.content}\n</attachment>`;
    }
    return `[Attached file: ${label}]`;
  });
  return `${blocks.join('\n\n')}\n\n${content}`.trim();
}

let singletonController: CloudBotBridgeController | null = null;

/**
 * Installs `globalThis.acquireVsCodeApi` before `@vcoder/ui` modules evaluate.
 */
export function installGlobalCloudBotBridge(
  options?: CloudBotBridgeOptions,
): CloudBotBridgeController {
  if (!singletonController) {
    singletonController = new CloudBotBridgeController(options);
    const api = singletonController.createHostBridgeApi();
    (globalThis as unknown as { acquireVsCodeApi: () => HostBridgeApi }).acquireVsCodeApi = () =>
      api;
  }
  return singletonController;
}

export function getCloudBotBridge(): CloudBotBridgeController {
  return installGlobalCloudBotBridge();
}
