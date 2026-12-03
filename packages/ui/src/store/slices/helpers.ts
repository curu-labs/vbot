import { postMessage } from '../../bridge';
import type { ChatMessage, ContentBlock, SessionState, AppState } from './types';
import {
    normalizeDisplayToolName,
} from '@vcoder/shared';
import { isDebugSessionTraceEnabled, isDebugThinkingEnabled } from '../../utils/hostGlobals';

const debugThinking = isDebugThinkingEnabled();
const debugSessionTrace = isDebugSessionTraceEnabled();
export { debugThinking, debugSessionTrace };

export const DEFAULT_MAX_THINKING_TOKENS = 8000;

type PermissionModeSource = Pick<AppState, 'currentSessionId' | 'sessionStates' | 'permissionMode' | 'defaultPermissionMode'>;

/**
 * 当前生效的权限模式：会话级 > 预会话暂存 > 宿主默认值。
 * 会话级 undefined 表示该会话没有显式选择，跟随后两者。
 */
export function selectEffectivePermissionMode(state: PermissionModeSource): NonNullable<AppState['permissionMode']> {
    const sessionMode = state.currentSessionId
        ? state.sessionStates.get(state.currentSessionId)?.permissionMode
        : undefined;
    return sessionMode ?? state.permissionMode ?? state.defaultPermissionMode;
}

export function createId(): string {
    const anyCrypto = (globalThis as unknown as { crypto?: unknown }).crypto as { randomUUID?: () => string } | undefined;
    if (anyCrypto && typeof anyCrypto.randomUUID === 'function') return anyCrypto.randomUUID();
    return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function normalizeToolName(name: string): string {
    return normalizeDisplayToolName(name);
}

export function getLastUserMessageId(messages: ChatMessage[]): string | null {
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user') return messages[i].id;
    }
    return null;
}

export function getRegenerationTarget(messages: ChatMessage[]): {
    userMessage: ChatMessage;
    assistantMessageId: string;
} | null {
    let assistantMessageId: string | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.role === 'user') {
            return assistantMessageId ? { userMessage: message, assistantMessageId } : null;
        }
        if (message.role === 'assistant' && assistantMessageId === null) {
            assistantMessageId = message.id;
        }
    }
    return null;
}

export function canRegenerateMessage(
    state: Pick<AppState, 'isLoading' | 'isStopping' | 'isCompacting' | 'editSubmitting' | 'editingMessageId' | 'pendingFileChanges'>,
    message: ChatMessage,
): boolean {
    // 附件 / @ 引用 / 结构化输入暂不支持重新生成
    if (message.structuredInput || message.attachments?.length || /(^|\s)@[\w./-]+/.test(message.content)) return false;
    // 对齐服务端 transcriptStore 的文本清理与分类，仅隐藏重生成入口，不改变消息展示或原始输入。
    const attachments = message.content.match(/(\n{1,2}|\s)Attachments:\s*(\n|$)/);
    const content = (attachments?.index !== undefined
        ? message.content.slice(0, attachments.index)
        : message.content).trim();
    if (!content) return false;
    if ([
        'teammate-message',
        'local-command-caveat',
        'command-name',
        'command-message',
        'local-command-stdout',
        'system-reminder',
    ].some((tag) => content.startsWith(`<${tag}`))) return false;
    if (/^\[Request interrupted by user.*\]$/.test(content)
        || /^\[Request cancelled.*\]$/.test(content)
        || content.startsWith('This session is being continued from a previous conversation')
        || content.startsWith('<context_window_compaction>')) return false;
    // 活动历史链及记录元数据仍由服务端权威校验，前端只提前拦截可确定的文本条件。
    if (state.isLoading || state.isStopping || state.isCompacting || state.editSubmitting) return false;
    return !state.pendingFileChanges.length && !state.editingMessageId;
}

export function createSessionState(sessionId: string): SessionState {
    const now = Date.now();
    return {
        id: sessionId,
        messages: [],
        composerDraft: { text: '', attachments: [] },
        tasks: [],
        subagentRuns: [],
        pendingFileChanges: [],
        sessionStatus: 'idle',
        lastActivityTime: now,
        createdAt: now,
        updatedAt: now,
    };
}

/** Minimal state shape needed by mutateMessages — avoids importing the full AppStore type. */
type MessagesMutableState = Pick<AppState, 'messages' | 'sessionStates' | 'currentSessionId'>;

/**
 * Encapsulates the dual-track (pre-session / in-session) mutation logic.
 * Given a mutator that transforms a messages array, applies it to the correct
 * location and returns the state patch including sessionStates sync.
 *
 * The mutator receives a shallow copy of the messages array and may mutate it
 * in place (the copy is created by this function). It must return the array.
 */
export function mutateMessages(
    state: MessagesMutableState,
    sessionId: string | undefined,
    mutator: (messages: ChatMessage[]) => ChatMessage[],
): Partial<MessagesMutableState> {
    const targetSessionId = sessionId ?? state.currentSessionId;
    if (!targetSessionId) {
        return { messages: mutator([...state.messages]) };
    }
    const newSessionStates = new Map(state.sessionStates);
    const sessionState = newSessionStates.get(targetSessionId) ?? createSessionState(targetSessionId);
    const messages = mutator([...sessionState.messages]);
    newSessionStates.set(targetSessionId, { ...sessionState, messages, updatedAt: Date.now() });
    return {
        sessionStates: newSessionStates,
        messages: targetSessionId === state.currentSessionId ? messages : state.messages,
    };
}

/**
 * Returns the last assistant message (if incomplete) or creates a new one.
 * Mutates the `messages` array in-place by setting the target at the correct index.
 * Returns the (shallow-cloned) target message and its index.
 */
export function getOrCreateLastAssistant(messages: ChatMessage[]): { target: ChatMessage; index: number } {
    const lastIndex = messages.length - 1;
    const last = messages[lastIndex];

    if (last && last.role === 'assistant' && !last.isComplete) {
        return { target: { ...last }, index: lastIndex };
    }
    return {
        target: {
            id: createId(),
            role: 'assistant',
            content: '',
            isComplete: false,
        },
        index: messages.length,
    };
}

export function appendContentBlock(target: ChatMessage, block: ContentBlock): void {
    const blocks = target.contentBlocks ? [...target.contentBlocks] : [];
    const lastIndex = blocks.length - 1;
    const last = blocks[lastIndex];

    if (block.type === 'text') {
        if (last?.type === 'text') {
            blocks[lastIndex] = { ...last, content: last.content + block.content };
        } else {
            blocks.push(block);
        }
    } else if (block.type === 'tools') {
        if (last?.type === 'tools') {
            const newToolCallIds = [...last.toolCallIds];
            for (const id of block.toolCallIds) {
                if (!newToolCallIds.includes(id)) {
                    newToolCallIds.push(id);
                }
            }
            blocks[lastIndex] = { ...last, toolCallIds: newToolCallIds };
        } else {
            blocks.push(block);
        }
    } else if (block.type === 'thought') {
        // Find the LAST thought block (there may be multiple thinking phases per message)
        let thoughtIndex = -1;
        for (let i = blocks.length - 1; i >= 0; i--) {
            if (blocks[i].type === 'thought') {
                thoughtIndex = i;
                break;
            }
        }
        if (thoughtIndex >= 0) {
            const existing = blocks[thoughtIndex] as Extract<ContentBlock, { type: 'thought' }>;
            if (existing.isComplete) {
                // Previous thinking phase is done — start a new thought block
                blocks.push(block);
            } else {
                // Still in the same thinking phase — append incremental delta
                blocks[thoughtIndex] = {
                    ...existing,
                    content: existing.content + block.content,
                    isComplete: block.isComplete,
                };
            }
        } else {
            blocks.push(block);
        }
    } else if (block.type === 'session_status') {
        if (last?.type !== 'session_status' || last.status !== block.status) {
            blocks.push(block);
        }
    }

    target.contentBlocks = blocks;
}

// Streaming text update batching with adaptive throttling (per session)
type TextBufferState = {
    buffer: string;
    rafId: number | null;
    timeoutId: ReturnType<typeof setTimeout> | null;
    lastFlushTime: number;
};

const textBuffers = new Map<string, TextBufferState>();
const MIN_FLUSH_INTERVAL = 80;
const MAX_BUFFER_SIZE = 1024;
const STREAM_FLUSH_TIMEOUT = 250;

export function cleanupTextBuffer(sessionId?: string | null): void {
    const sessionKey = sessionId && sessionId.trim().length > 0 ? sessionId : 'default';
    const bufferState = textBuffers.get(sessionKey);
    if (bufferState) {
        if (bufferState.rafId !== null) {
            const anyGlobal = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
            if (typeof anyGlobal.cancelAnimationFrame === 'function') {
                anyGlobal.cancelAnimationFrame(bufferState.rafId);
            }
        }
        if (bufferState.timeoutId !== null) {
            clearTimeout(bufferState.timeoutId);
        }
    }
    textBuffers.delete(sessionKey);
}

export function cleanupAllTextBuffers(): void {
    const anyGlobal = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
    for (const [, bufferState] of textBuffers.entries()) {
        if (bufferState) {
            if (bufferState.rafId !== null && typeof anyGlobal.cancelAnimationFrame === 'function') {
                anyGlobal.cancelAnimationFrame(bufferState.rafId);
            }
            if (bufferState.timeoutId !== null) {
                clearTimeout(bufferState.timeoutId);
            }
        }
    }
    textBuffers.clear();
}

function resolveSessionKey(sessionId?: string | null): string {
    return sessionId && sessionId.trim().length > 0 ? sessionId : 'default';
}

function getTextBufferState(sessionKey: string): TextBufferState {
    const existing = textBuffers.get(sessionKey);
    if (existing) return existing;
    const created: TextBufferState = {
        buffer: '',
        rafId: null,
        timeoutId: null,
        lastFlushTime: 0,
    };
    textBuffers.set(sessionKey, created);
    return created;
}

export function flushTextBuffer(
    store: { appendToLastMessage: (text: string, sessionId?: string) => void },
    sessionId?: string
) {
    const sessionKey = resolveSessionKey(sessionId);
    const bufferState = textBuffers.get(sessionKey);
    if (!bufferState) return;

    if (bufferState.rafId !== null) {
        const anyGlobal = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
        if (typeof anyGlobal.cancelAnimationFrame === 'function') {
            anyGlobal.cancelAnimationFrame(bufferState.rafId);
        }
        bufferState.rafId = null;
    }
    if (bufferState.timeoutId !== null) {
        clearTimeout(bufferState.timeoutId);
        bufferState.timeoutId = null;
    }
    if (bufferState.buffer) {
        store.appendToLastMessage(bufferState.buffer, sessionId);
        bufferState.buffer = '';
        bufferState.lastFlushTime = Date.now();
    }
}

export function queueTextUpdate(
    text: string,
    store: { appendToLastMessage: (text: string, sessionId?: string) => void },
    sessionId?: string
) {
    const anyGlobal = globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number };

    if (typeof anyGlobal.requestAnimationFrame !== 'function') {
        store.appendToLastMessage(text, sessionId);
        return;
    }

    const sessionKey = resolveSessionKey(sessionId);
    const bufferState = getTextBufferState(sessionKey);
    bufferState.buffer += text;

    const now = Date.now();
    const timeSinceLastFlush = now - bufferState.lastFlushTime;

    if (bufferState.buffer.length >= MAX_BUFFER_SIZE || timeSinceLastFlush >= MIN_FLUSH_INTERVAL * 2) {
        if (bufferState.rafId !== null) {
            const caf = anyGlobal as unknown as { cancelAnimationFrame?: (id: number) => void };
            if (typeof caf.cancelAnimationFrame === 'function') {
                caf.cancelAnimationFrame(bufferState.rafId);
            }
            bufferState.rafId = null;
        }
        if (bufferState.timeoutId !== null) {
            clearTimeout(bufferState.timeoutId);
            bufferState.timeoutId = null;
        }
        store.appendToLastMessage(bufferState.buffer, sessionId);
        bufferState.buffer = '';
        bufferState.lastFlushTime = now;
        return;
    }

    if (bufferState.rafId !== null) return;

    const flushAndClear = () => {
        // Cancel the counterpart timer so only one fires
        if (bufferState.rafId !== null) {
            const caf = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
            if (typeof caf.cancelAnimationFrame === 'function') {
                caf.cancelAnimationFrame(bufferState.rafId);
            }
            bufferState.rafId = null;
        }
        if (bufferState.timeoutId !== null) {
            clearTimeout(bufferState.timeoutId);
            bufferState.timeoutId = null;
        }
        if (bufferState.buffer) {
            store.appendToLastMessage(bufferState.buffer, sessionId);
            bufferState.buffer = '';
            bufferState.lastFlushTime = Date.now();
        }
    };

    bufferState.rafId = anyGlobal.requestAnimationFrame(flushAndClear);
    // Fallback: setTimeout ensures flush even when the tab is hidden
    // (rAF does not fire in background tabs)
    bufferState.timeoutId = setTimeout(flushAndClear, STREAM_FLUSH_TIMEOUT);
}

// Streaming thought update batching with adaptive throttling (per session)
// Mirrors the text buffer pattern above for incremental thinking deltas
type ThoughtBufferState = {
    buffer: string;
    rafId: number | null;
    timeoutId: ReturnType<typeof setTimeout> | null;
    lastFlushTime: number;
};

const thoughtBuffers = new Map<string, ThoughtBufferState>();

export function cleanupThoughtBuffer(sessionId?: string | null): void {
    const sessionKey = sessionId && sessionId.trim().length > 0 ? sessionId : 'default';
    const bufferState = thoughtBuffers.get(sessionKey);
    if (bufferState) {
        if (bufferState.rafId !== null) {
            const anyGlobal = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
            if (typeof anyGlobal.cancelAnimationFrame === 'function') {
                anyGlobal.cancelAnimationFrame(bufferState.rafId);
            }
        }
        if (bufferState.timeoutId !== null) {
            clearTimeout(bufferState.timeoutId);
        }
    }
    thoughtBuffers.delete(sessionKey);
}

export function cleanupAllThoughtBuffers(): void {
    const anyGlobal = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
    for (const [, bufferState] of thoughtBuffers.entries()) {
        if (bufferState) {
            if (bufferState.rafId !== null && typeof anyGlobal.cancelAnimationFrame === 'function') {
                anyGlobal.cancelAnimationFrame(bufferState.rafId);
            }
            if (bufferState.timeoutId !== null) {
                clearTimeout(bufferState.timeoutId);
            }
        }
    }
    thoughtBuffers.clear();
}

function getThoughtBufferState(sessionKey: string): ThoughtBufferState {
    const existing = thoughtBuffers.get(sessionKey);
    if (existing) return existing;
    const created: ThoughtBufferState = {
        buffer: '',
        rafId: null,
        timeoutId: null,
        lastFlushTime: 0,
    };
    thoughtBuffers.set(sessionKey, created);
    return created;
}

export function flushThoughtBuffer(
    store: { setThought: (thought: string, isComplete: boolean, sessionId?: string) => void },
    sessionId?: string
) {
    const sessionKey = resolveSessionKey(sessionId);
    const bufferState = thoughtBuffers.get(sessionKey);
    if (!bufferState) return;

    if (bufferState.rafId !== null) {
        const anyGlobal = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
        if (typeof anyGlobal.cancelAnimationFrame === 'function') {
            anyGlobal.cancelAnimationFrame(bufferState.rafId);
        }
        bufferState.rafId = null;
    }
    if (bufferState.timeoutId !== null) {
        clearTimeout(bufferState.timeoutId);
        bufferState.timeoutId = null;
    }
    if (bufferState.buffer) {
        store.setThought(bufferState.buffer, false, sessionId);
        bufferState.buffer = '';
        bufferState.lastFlushTime = Date.now();
    }
}

export function queueThoughtUpdate(
    text: string,
    store: { setThought: (thought: string, isComplete: boolean, sessionId?: string) => void },
    sessionId?: string
) {
    const anyGlobal = globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number };

    if (typeof anyGlobal.requestAnimationFrame !== 'function') {
        store.setThought(text, false, sessionId);
        return;
    }

    const sessionKey = resolveSessionKey(sessionId);
    const bufferState = getThoughtBufferState(sessionKey);
    bufferState.buffer += text;

    const now = Date.now();
    const timeSinceLastFlush = now - bufferState.lastFlushTime;

    if (bufferState.buffer.length >= MAX_BUFFER_SIZE || timeSinceLastFlush >= MIN_FLUSH_INTERVAL * 2) {
        if (bufferState.rafId !== null) {
            const caf = anyGlobal as unknown as { cancelAnimationFrame?: (id: number) => void };
            if (typeof caf.cancelAnimationFrame === 'function') {
                caf.cancelAnimationFrame(bufferState.rafId);
            }
            bufferState.rafId = null;
        }
        if (bufferState.timeoutId !== null) {
            clearTimeout(bufferState.timeoutId);
            bufferState.timeoutId = null;
        }
        store.setThought(bufferState.buffer, false, sessionId);
        bufferState.buffer = '';
        bufferState.lastFlushTime = now;
        return;
    }

    if (bufferState.rafId !== null) return;

    const flushAndClear = () => {
        // Cancel the counterpart timer so only one fires
        if (bufferState.rafId !== null) {
            const caf = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
            if (typeof caf.cancelAnimationFrame === 'function') {
                caf.cancelAnimationFrame(bufferState.rafId);
            }
            bufferState.rafId = null;
        }
        if (bufferState.timeoutId !== null) {
            clearTimeout(bufferState.timeoutId);
            bufferState.timeoutId = null;
        }
        if (bufferState.buffer) {
            store.setThought(bufferState.buffer, false, sessionId);
            bufferState.buffer = '';
            bufferState.lastFlushTime = Date.now();
        }
    };

    bufferState.rafId = anyGlobal.requestAnimationFrame(flushAndClear);
    // Fallback: setTimeout ensures flush even when the tab is hidden
    // (rAF does not fire in background tabs)
    bufferState.timeoutId = setTimeout(flushAndClear, STREAM_FLUSH_TIMEOUT);
}

/**
 * Migrate pre-session state into a target session without overwriting data already owned by it.
 * Messages and drafts have independent guards: an existing transcript must not make an
 * unsent pre-session draft unreachable.
 * 预会话期用户显式选择的权限模式（AppState.permissionMode）同样迁入目标会话，且只在
 * 目标会话自己没有显式选择时迁入；迁入后调用方需把顶层 permissionMode 清回 null。
 * Mutates the passed sessionStates Map in-place (callers are expected to pass a copy).
 */
export function migratePreSessionState(
    prevState: AppState,
    sessionId: string,
    sessionStates: Map<string, SessionState>,
): { messages: boolean; draft: boolean; permissionMode?: boolean } {
    const sessionState = sessionStates.get(sessionId);
    if (!sessionState) return { messages: false, draft: false };

    const hasDraft = prevState.preSessionDraft.text.length > 0
        || prevState.preSessionDraft.attachments.length > 0;
    const targetHasDraft = sessionState.composerDraft.text.length > 0
        || sessionState.composerDraft.attachments.length > 0;
    const migrateMessages = prevState.messages.length > 0 && sessionState.messages.length === 0;
    const migrateDraft = hasDraft && !targetHasDraft;
    const migrateMode = prevState.permissionMode !== null && sessionState.permissionMode === undefined;
    if (!migrateMessages && !migrateDraft && !migrateMode) return { messages: false, draft: false };

    sessionStates.set(sessionId, {
        ...sessionState,
        ...(migrateMessages
            ? {
                messages: prevState.messages,
                tasks: prevState.tasks,
                subagentRuns: prevState.subagentRuns,
                pendingFileChanges: prevState.pendingFileChanges,
                sessionStatus: prevState.sessionStatus,
                sessionCompleteReason: prevState.sessionCompleteReason,
                sessionCompleteMessage: prevState.sessionCompleteMessage,
                lastActivityTime: prevState.lastActivityTime,
            }
            : {}),
        ...(migrateDraft ? { composerDraft: prevState.preSessionDraft } : {}),
        ...(migrateMode ? { permissionMode: prevState.permissionMode! } : {}),
        updatedAt: Date.now(),
    });
    // 宿主会话建立时尚不知道预会话期的选择：迁入后补发会话级消息，使宿主与 UI 一致。
    if (migrateMode) {
        postMessage({ type: 'setPermissionMode', mode: prevState.permissionMode!, sessionId });
    }
    return {
        messages: migrateMessages,
        draft: migrateDraft,
        ...(migrateMode ? { permissionMode: true } : {}),
    };
}
