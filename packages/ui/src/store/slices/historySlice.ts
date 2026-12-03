import type { SliceCreator, HistorySlice, ChatMessage, ToolCall, HistoryChatMessage, AppState } from './types';
import type { SubagentRunUpdate } from '@vcoder/shared';
import { normalizeToolName, createId, createSessionState, appendContentBlock, cleanupTextBuffer, cleanupThoughtBuffer, cleanupAllTextBuffers, cleanupAllThoughtBuffers, selectEffectivePermissionMode } from './helpers';
import { postMessage } from '../../bridge';

function mergeHistoryMessages(historyMessages: HistoryChatMessage[]): ChatMessage[] {
    const out: ChatMessage[] = [];
    // 每条合并后的 assistant 消息：tool id → toolCalls 下标。
    // 原先每次 upsert 都 findIndex + 整体复制数组，工具多时是 O(n²)。
    // target 均为本函数新建的对象，toolCalls 可原地修改。
    const toolIndexes = new WeakMap<ChatMessage, Map<string, number>>();

    const upsertToolCall = (target: ChatMessage, toolCall: ToolCall): void => {
        const normalized: ToolCall = {
            ...toolCall,
            name: normalizeToolName(toolCall.name),
        };
        const list = target.toolCalls ?? (target.toolCalls = []);
        let index = toolIndexes.get(target);
        if (!index) {
            index = new Map();
            toolIndexes.set(target, index);
        }
        const idx = index.get(normalized.id);
        if (idx === undefined) {
            // 与 findIndex 一致：重复 id 命中第一个
            index.set(normalized.id, list.length);
            list.push(normalized);
            return;
        }
        list[idx] = { ...list[idx], ...normalized };
    };

    const appendHistoryBlocks = (target: ChatMessage, blocks: NonNullable<HistoryChatMessage['contentBlocks']>): void => {
        for (const block of blocks) {
            if (block.type === 'text') {
                if (!block.content) continue;
                target.content = (target.content || '') + block.content;
                appendContentBlock(target, { type: 'text', content: block.content });
                continue;
            }
            if (block.type === 'thought') {
                if (!block.content) continue;
                target.thought = (target.thought || '') + block.content;
                target.thoughtIsComplete = block.isComplete;
                appendContentBlock(target, { type: 'thought', content: block.content, isComplete: block.isComplete });
                continue;
            }
            if (block.type === 'tools') {
                if (!block.toolCallIds || block.toolCallIds.length === 0) continue;
                appendContentBlock(target, { type: 'tools', toolCallIds: block.toolCallIds });
            }
        }
    };

    for (const msg of historyMessages) {
        if (msg.role === 'user') {
            out.push({
                id: msg.id,
                role: 'user',
                content: msg.content,
                structuredInput: msg.structuredInput,
                attachments: msg.attachments,
                timestamp: msg.timestamp,
                isComplete: true,
            });
            continue;
        }

        // Compaction summary roots replay as system rows (rendered as a
        // .result-line, matching the live context_compacted system message).
        if (msg.role === 'system') {
            out.push({
                id: msg.id,
                role: 'system',
                content: msg.content,
                isComplete: true,
            });
            continue;
        }

        const last = out[out.length - 1];
        const target =
            last && last.role === 'assistant'
                ? last
                : (() => {
                      const created: ChatMessage = {
                          id: msg.id,
                          role: 'assistant',
                          content: '',
                          isComplete: true,
                      };
                      out.push(created);
                      return created;
                  })();

        if (msg.toolCalls) {
            for (const tc of msg.toolCalls) {
                upsertToolCall(target, {
                    id: tc.id,
                    name: tc.name,
                    status: tc.status,
                    input: tc.input,
                    result: tc.result,
                    error: tc.error,
                    ...(tc.parentToolUseId ? { parentToolUseId: tc.parentToolUseId } : {}),
                });
            }
        }

        const blocks =
            msg.contentBlocks ??
            ([
                ...(msg.thought
                    ? [{ type: 'thought' as const, content: msg.thought, isComplete: true }]
                    : []),
                ...(msg.toolCalls && msg.toolCalls.length > 0
                    ? [{ type: 'tools' as const, toolCallIds: msg.toolCalls.map((t) => t.id) }]
                    : []),
                ...(msg.content ? [{ type: 'text' as const, content: msg.content }] : []),
            ] as NonNullable<HistoryChatMessage['contentBlocks']>);

        appendHistoryBlocks(target, blocks);
    }

    return out;
}

/** 宿主随 Agent 工具调用还原的子代理 run（历史预览专用，纯展示）。 */
function collectHistorySubagentRuns(historyMessages: HistoryChatMessage[]): SubagentRunUpdate[] {
    const runs: SubagentRunUpdate[] = [];
    for (const msg of historyMessages) {
        for (const tc of msg.toolCalls ?? []) {
            if (tc.subagentRun) runs.push(tc.subagentRun);
        }
    }
    return runs;
}

/**
 * 「加载更早的消息」只在当前展示的列表恰好从分页游标开始时有效：
 * 会话被编辑 / 回退 / 换成运行中的 live 列表后，游标不再对应列表开头，不能再向前拼接。
 */
export function canLoadEarlierHistory(state: Pick<AppState, 'currentSessionId' | 'sessionStates' | 'messages' | 'viewMode'>): boolean {
    const sessionId = state.currentSessionId;
    if (!sessionId) return false;
    const sessionState = state.sessionStates.get(sessionId);
    if (!sessionState?.historyHasMoreBefore || !sessionState.historyBeforeCursor) return false;
    // 运行中的会话：live 视图的消息随流式更新变化，先不往前拼（结束后恢复；历史预览视图不受影响）。
    if (sessionState.sessionStatus === 'active' && state.viewMode !== 'history') return false;
    return state.messages[0]?.id === sessionState.historyBeforeCursor;
}

export const createHistorySlice: SliceCreator<HistorySlice> = (set, get) => ({
    setHistorySessions: (historySessions) => set({
        historySessions,
        historyRequestId: null,
        historyHasMore: false,
        historyNextOffset: historySessions.length,
        historyLoadingMore: false,
    }),

    beginHistoryRefresh: (scope = 'current') => {
        const requestId = createId();
        set((state) => ({
            historyScope: scope,
            historySessions: scope === state.historyScope ? state.historySessions : [],
            historyRequestId: requestId,
            historyHasMore: false,
            historyNextOffset: 0,
            historyLoadingMore: true,
        }));
        return requestId;
    },

    applyHistoryPage: (sessions, page) => set((state) => {
        // 校验批次必须早于首屏替换及失败处理：旧响应不能改列表、游标或 loading。
        if ((page.requestId ?? null) !== state.historyRequestId) return {};
        // 同一批次内重复或错位的成功/失败响应也不得影响当前页。
        if (page.offset !== 0 && page.offset !== state.historyNextOffset) return {};
        if (page.failed) return { historyHasMore: false, historyLoadingMore: false };
        if (page.offset === 0) {
            return {
                historySessions: sessions,
                historyHasMore: page.hasMore,
                historyNextOffset: page.nextOffset,
                historyLoadingMore: false,
            };
        }
        const known = new Set(state.historySessions.map((s) => s.id));
        return {
            historySessions: [...state.historySessions, ...sessions.filter((s) => !known.has(s.id))],
            historyHasMore: page.hasMore,
            historyNextOffset: page.nextOffset,
            historyLoadingMore: false,
        };
    }),

    setHistoryLoadingMore: (historyLoadingMore) => set({ historyLoadingMore }),

    loadHistorySession: (sessionId, historyMessages, teamMessages, historyPermissionMode, page, replaceLive) => set((state) => {
        if (replaceLive) {
            cleanupTextBuffer(sessionId);
            cleanupThoughtBuffer(sessionId);
        }
        const messages = mergeHistoryMessages(historyMessages);

        const newSessionStates = new Map(state.sessionStates);
        const existingState = newSessionStates.get(sessionId);
        const now = Date.now();
        const historySession = state.historySessions.find(s => s.id === sessionId);
        const parsedHistoryUpdatedAt = historySession ? Date.parse(historySession.updatedAt) : Number.NaN;
        // 历史预览是读取操作，不能用打开时间冒充会话活动时间，否则抽屉会将其提升到首位。
        const historyActivityTime = Number.isFinite(parsedHistoryUpdatedAt)
            ? parsedHistoryUpdatedAt
            : existingState?.lastActivityTime ?? now;
        // A session that is still streaming in the background keeps its live
        // messages in the map — the history payload is display-only for the
        // history view and must not clobber newer live content, UNLESS the host
        // explicitly provides a fresher authoritative snapshot (`replaceLive`).
        const isLiveActive = !replaceLive && existingState?.sessionStatus === 'active';
        // 历史 payload 里的子代理 run 由宿主按 Agent 工具调用还原（toolUseId 绑定），
        // 只用于历史预览视图。运行中会话缓存里的 live run 原样保留，回到 live
        // 模式时恢复；不能把历史还原的 run 与它混用。
        const historyRuns = collectHistorySubagentRuns(historyMessages);
        const cachedSubagentRuns = isLiveActive ? existingState.subagentRuns : historyRuns;
        // 权限模式按会话恢复：已有显式选择（如仍在内存里的 live 会话）优先，否则取 transcript 里的值。
        // 宿主在回退启动该会话时同样从 transcript 取模式（VCoderAgent.resumeSession），两边一致。
        const restoredMode = existingState?.permissionMode ?? historyPermissionMode;
        newSessionStates.set(sessionId, {
            ...(existingState ?? createSessionState(sessionId)),
            ...(restoredMode ? { permissionMode: restoredMode } : {}),
            ...(replaceLive ? { sessionStatus: 'idle' as const } : {}),
            messages: isLiveActive ? existingState.messages : messages,
            subagentRuns: cachedSubagentRuns,
            lastActivityTime: isLiveActive ? existingState.lastActivityTime : historyActivityTime,
            updatedAt: isLiveActive ? existingState.updatedAt : historyActivityTime,
            historyTeamMessages: teamMessages,
            // 分页游标：尾页消息的最早一条；旧宿主不带 page 时视为整段已加载。
            historyHasMoreBefore: page?.hasMore ?? false,
            historyBeforeCursor: page?.before,
            historyLoadingBefore: false,
        });

        return {
            viewMode: 'history',
            previousLiveSessionId: state.viewMode === 'live' ? state.currentSessionId : state.previousLiveSessionId,
            currentSessionId: sessionId,
            sessionStates: newSessionStates,
            messages,
            tasks: [],
            subagentRuns: historyRuns,
            isLoading: false,
            pendingFileChanges: [],
            // 历史预览没有实时用量，清掉原活跃会话的数据
            contextDetail: null,
            // planMode 仍是全局字段，按目标会话的生效模式同步。
            planMode: selectEffectivePermissionMode({
                currentSessionId: sessionId,
                sessionStates: newSessionStates,
                permissionMode: state.permissionMode,
                defaultPermissionMode: state.defaultPermissionMode,
            }) === 'plan',
        };
    }),

    loadEarlierHistory: () => {
        const state = get();
        const sessionId = state.currentSessionId;
        if (!sessionId || !canLoadEarlierHistory(state)) return false;
        const sessionState = state.sessionStates.get(sessionId);
        if (!sessionState || sessionState.historyLoadingBefore) return false;
        const before = sessionState.historyBeforeCursor;
        const sessionStates = new Map(state.sessionStates);
        sessionStates.set(sessionId, { ...sessionState, historyLoadingBefore: true });
        set({ sessionStates });
        postMessage({ type: 'loadHistory', sessionId, before });
        return true;
    },

    prependHistoryMessages: (sessionId, historyMessages, page) => set((state) => {
        const sessionState = state.sessionStates.get(sessionId);
        if (!sessionState) return {};
        // 过期响应：游标已变（重新打开 / 已前插过 / 会话被替换），整条丢弃。
        if ((page.requestBefore ?? null) !== (sessionState.historyBeforeCursor ?? null)) return {};

        const sessionStates = new Map(state.sessionStates);
        if (page.failed) {
            // 读取失败：已加载内容不动，只结束加载状态（保留 hasMore，用户可重试）。
            sessionStates.set(sessionId, { ...sessionState, historyLoadingBefore: false });
            return { sessionStates };
        }

        const isCurrent = state.currentSessionId === sessionId;
        // 与 loadHistorySession 同一规则：正在运行的会话，缓存里的 live 消息不被历史改写。
        const isLiveActive = sessionState.sessionStatus === 'active';
        // 当前在看这个会话的历史预览时，前插到可见列表（运行中的会话也只改预览，不改缓存）。
        const updateVisible = isCurrent && (state.viewMode === 'history' || !isLiveActive)
            && state.messages[0]?.id === page.requestBefore;
        const updateCached = !isLiveActive && sessionState.messages[0]?.id === page.requestBefore;
        if (!updateVisible && !updateCached) {
            sessionStates.set(sessionId, { ...sessionState, historyLoadingBefore: false });
            return { sessionStates };
        }

        // 每页都从用户消息 / 系统行开始，单独合并再拼到前面，等价于整段一起合并。
        const older = mergeHistoryMessages(historyMessages);
        const prepend = (list: ChatMessage[]): ChatMessage[] => {
            const known = new Set(list.map((m) => m.id));
            return [...older.filter((m) => !known.has(m.id)), ...list];
        };
        const cachedMessages = updateCached ? prepend(sessionState.messages) : sessionState.messages;
        // 更早页里的子代理 run 一并并入（按 id 去重）；运行中会话的 live run 不动。
        const olderRuns = collectHistorySubagentRuns(historyMessages);
        const withOlderRuns = (list: SubagentRunUpdate[]): SubagentRunUpdate[] => {
            if (olderRuns.length === 0) return list;
            const known = new Set(list.map((r) => r.id));
            return [...olderRuns.filter((r) => !known.has(r.id)), ...list];
        };
        sessionStates.set(sessionId, {
            ...sessionState,
            messages: cachedMessages,
            ...(updateCached ? { subagentRuns: withOlderRuns(sessionState.subagentRuns) } : {}),
            historyHasMoreBefore: page.hasMore,
            historyBeforeCursor: page.before ?? sessionState.historyBeforeCursor,
            historyLoadingBefore: false,
        });
        if (!updateVisible) return { sessionStates };
        return {
            sessionStates,
            messages: updateCached && state.messages === sessionState.messages ? cachedMessages : prepend(state.messages),
            subagentRuns: withOlderRuns(state.subagentRuns),
        };
    }),

    exitHistoryMode: () => {
        cleanupAllTextBuffers();
        cleanupAllThoughtBuffers();
        set({
            viewMode: 'live',
            previousLiveSessionId: null,
            currentSessionId: null,
            messages: [],
            pendingFileChanges: [],
        });
    },

    returnFromHistoryPreview: () => {
        const state = get();
        const prevId = state.previousLiveSessionId;
        const canRestore = Boolean(
            prevId &&
            prevId !== state.currentSessionId &&
            (state.sessionStates.has(prevId) || state.sessions.some((s) => s.id === prevId)),
        );
        if (canRestore && prevId) {
            set({ previousLiveSessionId: null });
            state.setCurrentSession(prevId);
            postMessage({ type: 'switchSession', sessionId: prevId });
            return;
        }
        state.exitHistoryMode();
    },

    renameHistorySession: (sessionId, title) => {
        const trimmed = title.trim();
        if (!sessionId || !trimmed) return;
        set((state) => ({
            historySessions: state.historySessions.map((s) =>
                s.id === sessionId ? { ...s, title: trimmed } : s,
            ),
            sessions: state.sessions.map((s) =>
                s.id === sessionId ? { ...s, title: trimmed } : s,
            ),
        }));
        postMessage({ type: 'renameSession', sessionId, title: trimmed });
    },

    togglePinSession: (sessionId) => {
        if (!sessionId) return;
        set((state) => {
            const exists = state.pinnedSessionIds.includes(sessionId);
            return {
                pinnedSessionIds: exists
                    ? state.pinnedSessionIds.filter((id) => id !== sessionId)
                    : [sessionId, ...state.pinnedSessionIds],
            };
        });
    },
});
