import type { SliceCreator, SessionsSlice, AppState, SessionState, PersistentSessionInfo, BackgroundCompletion } from './types';
import type { ChatMessage } from '../../types';
import {
    createSessionState,
    migratePreSessionState,
    flushTextBuffer,
    cleanupTextBuffer,
    flushThoughtBuffer,
    cleanupThoughtBuffer,
    debugSessionTrace,
    getLastUserMessageId,
    canRegenerateMessage,
    selectEffectivePermissionMode,
} from './helpers';
import { rpc } from '../../bridge';
import { RpcError } from '@vcoder/shared/rpc';
import { getQueueItems } from './queueSlice';

export const createSessionsSlice: SliceCreator<SessionsSlice> = (set, get) => ({
    setSessions: (sessions) =>
        set((state) => {
            // Detect stale currentSessionId: if the server's session list does not
            // include our current session, it means the server restarted or the
            // session was cleaned up. Clear it so that subsequent addMessage calls
            // go to pre-session state and setCurrentSession can migrate them properly.
            const currentIsStale = state.currentSessionId
                && !sessions.some(s => s.id === state.currentSessionId);

            if (currentIsStale) {
                if (debugSessionTrace) console.log(
                    `[MSG-TRACE] setSessions STALE csid=${state.currentSessionId?.slice(0, 8)}`,
                    `count=${sessions.length}`,
                    `msgs=${state.messages.length}`,
                );
                return {
                    sessions,
                    currentSessionId: null,
                    messages: [],
                    pendingFileChanges: [],
                    // The session backing the visible turn is gone (agent
                    // restart / cleanup), so no completion event will ever
                    // arrive to clear these. Leaving them set showed an empty
                    // panel with a spinner and a Stop button.
                    isLoading: false,
                    isCompacting: false,
                    isStopping: false,
                    // 当前会话已失效，清掉其用量，避免桌面端继续显示
                    contextDetail: null,
                };
            }

            const nextCsid = state.currentSessionId
                ?? (state.messages.length === 0 ? (sessions[0]?.id ?? null) : null);
            let sessionStates = state.sessionStates;
            let preSessionDraft = state.preSessionDraft;
            let permissionMode = state.permissionMode;
            const hasPreSessionDraft = preSessionDraft.text.length > 0
                || preSessionDraft.attachments.length > 0;
            if (!state.currentSessionId && nextCsid && (state.messages.length > 0 || hasPreSessionDraft || state.permissionMode !== null)) {
                sessionStates = new Map(state.sessionStates);
                if (!sessionStates.has(nextCsid)) {
                    sessionStates.set(nextCsid, createSessionState(nextCsid));
                }
                const migration = migratePreSessionState(state, nextCsid, sessionStates);
                if (migration.draft) {
                    preSessionDraft = { text: '', attachments: [] };
                }
                if (migration.permissionMode) permissionMode = null;
            }
            if (debugSessionTrace) console.log(
                `[MSG-TRACE] setSessions count=${sessions.length}`,
                `csid=${state.currentSessionId?.slice(0, 8) ?? 'null'}`,
                `msgs=${state.messages.length}`,
                `nextCsid=${nextCsid?.slice(0, 8) ?? 'null'}`,
                `s0=${sessions[0]?.id?.slice(0, 8) ?? 'none'}`,
            );
            return {
                sessions,
                currentSessionId: nextCsid,
                sessionStates,
                preSessionDraft,
                permissionMode,
                pendingFileChanges: state.currentSessionId ? state.pendingFileChanges : [],
            };
        }),

    setCurrentSession: (sessionId) => {
        // Flush the outgoing session's buffered stream text BEFORE the set()
        // below. Flushing inside the updater would nest a set() (via
        // appendToLastMessage) whose sessionStates map then gets overwritten
        // by the stale map captured in the outer updater — losing the text.
        const preSwitch = get();
        if (preSwitch.currentSessionId && preSwitch.currentSessionId !== sessionId) {
            flushTextBuffer({ appendToLastMessage: preSwitch.appendToLastMessage }, preSwitch.currentSessionId);
            cleanupTextBuffer(preSwitch.currentSessionId);
        }

        set((prevState) => {
            const newSessionStates = new Map(prevState.sessionStates);

            let sessionState = sessionId ? newSessionStates.get(sessionId) : undefined;
            if (!sessionState && sessionId) {
                sessionState = createSessionState(sessionId);
                newSessionStates.set(sessionId, sessionState);
            }

            // Migrate ONLY genuine pre-session messages: an in-flight query
            // whose user/assistant messages were added before the host had
            // assigned a session id (currentSessionId still null).
            //
            // Messages rendered in history view must never migrate: they belong
            // to the previewed session and already live in sessionStates under
            // its own id. Cloning them into a different id made "New Chat"
            // (clicked while previewing a history conversation) open a session
            // that already showed a full conversation the user never typed.
            const shouldMigrate = !!sessionId
                && sessionId !== prevState.currentSessionId
                && !prevState.currentSessionId
                && prevState.viewMode !== 'history';

            if (debugSessionTrace) console.log(
                `[MSG-TRACE] setCurrentSession id=${sessionId?.slice(0, 8) ?? 'null'}`,
                `prevCsid=${prevState.currentSessionId?.slice(0, 8) ?? 'null'}`,
                `shouldMigrate=${!!shouldMigrate}`,
                `prevMsgs=${prevState.messages.length}`,
                `sessMsgs=${sessionState?.messages.length ?? -1}`,
            );

            // Whether pre-session messages were moved into the target session
            // (an in-flight pre-session query continuing into this session).
            let migratedMessages = false;
            let migratedDraft = false;
            let migratedMode = false;
            if (shouldMigrate) {
                const migration = migratePreSessionState(prevState, sessionId!, newSessionStates);
                migratedMessages = migration.messages;
                migratedDraft = migration.draft;
                migratedMode = migration.permissionMode === true;
                if (migratedMessages || migratedDraft || migratedMode) {
                    sessionState = newSessionStates.get(sessionId!);
                }
            }

            // A brand-new session created via "New Chat" has no prior session
            // state and (when nothing was migrated) nothing running in it. It
            // must NOT inherit the previous session's loading flag: otherwise
            // creating a new chat while the previous turn is mid-flight (or its
            // complete event hasn't been processed yet) leaves isLoading=true —
            // the composer shows a Stop button and the working indicator spins
            // although the new empty session has no activity. Preserve
            // prevState.isLoading only for the migration case (a running
            // pre-session query that continues into this session).
            const switchingToFreshSession = !!sessionId
                && sessionId !== prevState.currentSessionId
                && !migratedMessages
                // An "existing" state that holds no messages is not a real prior
                // session: the host emits `session_bound` for a just-created
                // session BEFORE the `currentSession` message, which seeds an
                // empty state in the map. Treat it as fresh so New Chat can
                // never open in a running state.
                && (prevState.sessionStates.get(sessionId)?.messages.length ?? 0) === 0;

            const currentSessionData = sessionState || {
                messages: [],
                tasks: [],
                subagentRuns: [],
                pendingFileChanges: [],
                sessionStatus: 'idle' as const,
                lastActivityTime: Date.now(),
            };

            // Mark background completion as seen when switching to a session
            const newBackgroundCompletions = sessionId && prevState.backgroundCompletions.has(sessionId)
                ? new Map(prevState.backgroundCompletions)
                : prevState.backgroundCompletions;
            if (sessionId && newBackgroundCompletions !== prevState.backgroundCompletions) {
                const existing = newBackgroundCompletions.get(sessionId);
                if (existing && !existing.seen) {
                    newBackgroundCompletions.set(sessionId, { ...existing, seen: true });
                }
            }

            return {
                currentSessionId: sessionId,
                // Each session keeps its own host queue: show the one of the target.
                queuedMessages: sessionId !== prevState.currentSessionId
                    ? (sessionId ? getQueueItems(sessionId) : [])
                    : prevState.queuedMessages,
                sessionStates: newSessionStates,
                preSessionDraft: migratedDraft ? { text: '', attachments: [] } : prevState.preSessionDraft,
                // 预会话期的显式选择已迁入该会话，顶层暂存清回 null。
                permissionMode: migratedMode ? null : prevState.permissionMode,
                // planMode 仍是全局字段（ModelPicker/Composer 在用），切换会话时按目标会话的生效模式同步。
                planMode: selectEffectivePermissionMode({
                    currentSessionId: sessionId,
                    sessionStates: newSessionStates,
                    permissionMode: migratedMode ? null : prevState.permissionMode,
                    defaultPermissionMode: prevState.defaultPermissionMode,
                }) === 'plan',
                viewMode: 'live',
                messages: currentSessionData.messages,
                tasks: currentSessionData.tasks,
                subagentRuns: currentSessionData.subagentRuns,
                sessionStatus: currentSessionData.sessionStatus,
                sessionCompleteReason: sessionState?.sessionCompleteReason,
                sessionCompleteMessage: sessionState?.sessionCompleteMessage,
                pendingFileChanges: currentSessionData.pendingFileChanges,
                backgroundCompletions: newBackgroundCompletions,
                // 会话真正切换时清空上一个会话的用量；同 id 重复调用保留，避免圆环闪烁
                ...(sessionId !== prevState.currentSessionId ? { contextDetail: null } : {}),
                error: null,
                // Only a real session switch cancels a local draft. A host-side
                // silent resume of the same history session must preserve it.
                editingMessageId: sessionId !== prevState.currentSessionId ? null : prevState.editingMessageId,
                editingSessionId: sessionId !== prevState.currentSessionId ? null : prevState.editingSessionId,
                editRequestId: sessionId !== prevState.currentSessionId ? null : prevState.editRequestId,
                editDraft: sessionId !== prevState.currentSessionId ? null : prevState.editDraft,
                editSubmitting: sessionId !== prevState.currentSessionId ? false : prevState.editSubmitting,
                // isLoading resolution order:
                //  1. An unbound workspace or brand-new / empty target is never loading —
                //     reset instead of inheriting the previous session's flag
                //     (New Chat clicked mid-turn) or trusting a status seeded by
                //     `session_bound` (New Chat on a clean panel).
                //  2. Switching to a session that already holds messages: derive
                //     from that session, so a background turn keeps its spinner
                //     and a completed one does not leave the flag stuck.
                //  3. Otherwise keep the current flag (pre-session migration:
                //     an in-flight query continuing into this session).
                isLoading: !sessionId || switchingToFreshSession
                    ? false
                    : sessionId
                        && sessionId !== prevState.currentSessionId
                        && prevState.sessionStates.has(sessionId)
                            ? sessionState?.sessionStatus === 'active'
                            : prevState.isLoading,
                // `isStopping` is a UI-local "cancel in flight" marker for the
                // session on screen. It is only cleared by the cancelled
                // `complete` of the session that owns it, so leaving another
                // session with it set (Stop → New Chat) permanently disabled the
                // Stop button here (`stop()` early-returns while it is true).
                isCompacting: !sessionId || sessionId !== prevState.currentSessionId
                    ? false
                    : prevState.isCompacting,
                isStopping: !sessionId || sessionId !== prevState.currentSessionId
                    ? false
                    : prevState.isStopping,
            };
        });
    },

    setTasks: (tasks, sessionId) => {
        const state = get();
        const targetSessionId = sessionId ?? state.currentSessionId;
        if (!targetSessionId) {
            set((prevState) => ({ tasks: [...tasks], sessionStatus: prevState.sessionStatus }));
            return;
        }

        set((prevState) => {
            const newSessionStates = new Map(prevState.sessionStates);
            const sessionState = newSessionStates.get(targetSessionId) ?? createSessionState(targetSessionId);
            const nextSessionState = { ...sessionState, tasks, updatedAt: Date.now() };
            newSessionStates.set(targetSessionId, nextSessionState);

            return {
                sessionStates: newSessionStates,
                tasks: targetSessionId === prevState.currentSessionId ? nextSessionState.tasks : prevState.tasks,
            };
        });
    },

    setSubagentRuns: (subagentRuns, sessionId) =>
        set((state) => {
            const targetSessionId = sessionId ?? state.currentSessionId;
            if (!targetSessionId) {
                return { subagentRuns: [...subagentRuns] };
            }

            const newSessionStates = new Map(state.sessionStates);
            const sessionState = newSessionStates.get(targetSessionId) ?? createSessionState(targetSessionId);
            newSessionStates.set(targetSessionId, { ...sessionState, subagentRuns, updatedAt: Date.now() });

            return {
                sessionStates: newSessionStates,
                subagentRuns: targetSessionId === state.currentSessionId ? subagentRuns : state.subagentRuns,
            };
        }),

    clearPendingFileChanges: () =>
        set((state) => {
            const currentSessionId = state.currentSessionId;
            if (!currentSessionId) {
                return { pendingFileChanges: [] };
            }

            const newSessionStates = new Map(state.sessionStates);
            const sessionState = newSessionStates.get(currentSessionId) ?? createSessionState(currentSessionId);
            newSessionStates.set(currentSessionId, {
                ...sessionState,
                pendingFileChanges: [],
                updatedAt: Date.now(),
            });

            return { pendingFileChanges: [], sessionStates: newSessionStates };
        }),

    setSessionStatus: (sessionStatus, sessionId) =>
        set((state) => {
            const targetSessionId = sessionId ?? state.currentSessionId;
            if (!targetSessionId) return {};

            const newSessionStates = new Map(state.sessionStates);
            const sessionState = newSessionStates.get(targetSessionId) ?? createSessionState(targetSessionId);
            newSessionStates.set(targetSessionId, { ...sessionState, sessionStatus, updatedAt: Date.now() });

            return {
                sessionStates: newSessionStates,
                sessionStatus: targetSessionId === state.currentSessionId ? sessionStatus : state.sessionStatus,
            };
        }),

    handleSessionComplete: (reason, message, error, sessionId) => {
        const state = get();
        const targetSessionId = sessionId ?? state.currentSessionId;
        if (!targetSessionId) return;

        let status: 'completed' | 'cancelled' | 'timeout' | 'error';
        switch (reason) {
            case 'completed': status = 'completed'; break;
            case 'cancelled': status = 'cancelled'; break;
            case 'timeout': status = 'timeout'; break;
            default: status = 'error'; break;
        }

        set((prevState) => {
            const newSessionStates = new Map(prevState.sessionStates);
            const sessionState = newSessionStates.get(targetSessionId) ?? createSessionState(targetSessionId);
            newSessionStates.set(targetSessionId, {
                ...sessionState,
                sessionStatus: status,
                sessionCompleteReason: reason,
                sessionCompleteMessage: message,
                updatedAt: Date.now(),
            });

            return {
                sessionStates: newSessionStates,
                sessionStatus: targetSessionId === prevState.currentSessionId ? status : prevState.sessionStatus,
                sessionCompleteReason: targetSessionId === prevState.currentSessionId ? reason : prevState.sessionCompleteReason,
                sessionCompleteMessage: targetSessionId === prevState.currentSessionId ? message : prevState.sessionCompleteMessage,
                isLoading: targetSessionId === prevState.currentSessionId ? false : prevState.isLoading,
                isCompacting: targetSessionId === prevState.currentSessionId ? false : prevState.isCompacting,
                isStopping: targetSessionId === prevState.currentSessionId ? false : prevState.isStopping,
            };
        });

        flushTextBuffer(get(), targetSessionId);
        // Flush any buffered thought delta and mark the thought complete so the
        // "思考中..." indicator doesn't persist after the session ends.
        flushThoughtBuffer(get(), targetSessionId);
        get().setThoughtComplete(targetSessionId);

        set((state) => {
            const newSessionStates = new Map(state.sessionStates);
            const sessionState = newSessionStates.get(targetSessionId);
            if (!sessionState) return {};

            const now = Date.now();

            // Mark the last assistant message as complete.
            const messages = [...sessionState.messages];
            if (messages.length > 0) {
                const lastIndex = messages.length - 1;
                const last = messages[lastIndex];
                if (last.role === 'assistant' && !last.isComplete) {
                    messages[lastIndex] = { ...last, isComplete: true };
                }
            }

            if (reason === 'error' && error) {
                const lastIndex = messages.length - 1;
                const last = messages[lastIndex];
                if (last?.role === 'assistant') {
                    messages[lastIndex] = { ...last, error, isComplete: true };
                } else {
                    messages.push({
                        id: `error-${now}`,
                        role: 'assistant',
                        content: '',
                        error,
                        isComplete: true,
                    });
                }
            }

            if (reason === 'cancelled') {
                const lastIndex = messages.length - 1;
                const last = messages[lastIndex];
                if (last?.role === 'assistant') {
                    const hasInterruptedMarker = last.contentBlocks?.some(
                        (block) => block.type === 'session_status' && block.status === 'interrupted',
                    );
                    if (!hasInterruptedMarker) {
                        messages[lastIndex] = {
                            ...last,
                            contentBlocks: [...(last.contentBlocks ?? []), { type: 'session_status', status: 'interrupted' }],
                            isComplete: true,
                        };
                    }
                } else {
                    messages.push({
                        id: `interrupted-${now}`,
                        role: 'assistant',
                        content: '',
                        contentBlocks: [{ type: 'session_status', status: 'interrupted' }],
                        isComplete: true,
                    });
                }
            }

            // On non-normal termination, finalize all in-flight tool calls and agent runs.
            // runs so the UI doesn't keep showing spinners or stale approval prompts.
            if (reason !== 'completed') {
                for (let i = 0; i < messages.length; i++) {
                    const msg = messages[i];
                    if (!msg.toolCalls) continue;
                    let changed = false;
                    const toolCalls = msg.toolCalls.map((tc) => {
                        if (
                            tc.status === 'running' ||
                            tc.status === 'pending' ||
                            tc.status === 'awaiting_confirmation'
                        ) {
                            changed = true;
                            return { ...tc, status: 'failed' as const };
                        }
                        return tc;
                    });
                    if (changed) messages[i] = { ...msg, toolCalls };
                }
            }

            // Mark any still-running agent runs as failed so their timers stop.
            const subagentRuns = reason !== 'completed'
                ? sessionState.subagentRuns.map((run) =>
                    run.status === 'running'
                        ? { ...run, status: 'failed' as const, completedAt: now }
                        : run
                )
                : sessionState.subagentRuns;

            newSessionStates.set(targetSessionId, { ...sessionState, messages, subagentRuns, updatedAt: now });
            return {
                sessionStates: newSessionStates,
                messages: targetSessionId === state.currentSessionId ? messages : state.messages,
                subagentRuns: targetSessionId === state.currentSessionId ? subagentRuns : state.subagentRuns,
            };
        });

        if (targetSessionId === state.currentSessionId) {
            get().setError(reason === 'error' && error ? null : error ?? null);
        }
    },

    updateActivity: (sessionId, markRunning = true) =>
        set((state) => {
            const targetSessionId = sessionId ?? state.currentSessionId;
            if (!targetSessionId) return {};

            const now = Date.now();
            const newSessionStates = new Map(state.sessionStates);
            const sessionState = newSessionStates.get(targetSessionId) ?? createSessionState(targetSessionId);
            // Only a real in-flight turn flips the status to 'active'. Lifecycle
            // and metadata events just refresh the idle timer, otherwise a
            // freshly created (or merely polled) session would look like it is
            // running. Never downgrade a terminal status here either.
            const sessionStatus = markRunning ? 'active' : sessionState.sessionStatus;
            newSessionStates.set(targetSessionId, {
                ...sessionState,
                lastActivityTime: now,
                sessionStatus,
                updatedAt: now,
            });

            return {
                sessionStates: newSessionStates,
                lastActivityTime: targetSessionId === state.currentSessionId ? now : state.lastActivityTime,
                sessionStatus: targetSessionId === state.currentSessionId ? sessionStatus : state.sessionStatus,
            };
        }),

    getCurrentSessionState: (): SessionState | null => {
        const state = get();
        const { currentSessionId } = state;
        if (!currentSessionId) return null;
        return state.sessionStates.get(currentSessionId) || null;
    },

    getOrCreateSessionState: (sessionId: string): SessionState => {
        const state = get();
        let sessionState = state.sessionStates.get(sessionId);
        if (!sessionState) {
            sessionState = createSessionState(sessionId);
            set((prevState: AppState) => {
                const newSessionStates = new Map(prevState.sessionStates);
                newSessionStates.set(sessionId, sessionState!);
                return { sessionStates: newSessionStates };
            });
        }
        return sessionState;
    },

    updateCurrentSessionState: (updates: Partial<SessionState>): void => {
        const state = get();
        const { currentSessionId } = state;
        if (!currentSessionId) return;

        set((prevState: AppState) => {
            const newSessionStates = new Map(prevState.sessionStates);
            const currentSessionState = newSessionStates.get(currentSessionId) ?? createSessionState(currentSessionId);
            newSessionStates.set(currentSessionId, { ...currentSessionState, ...updates });
            return { sessionStates: newSessionStates };
        });
    },

    updateComposerDraft: (sessionId, updates) => {
        set((state) => {
            if (!sessionId) {
                return { preSessionDraft: { ...state.preSessionDraft, ...updates } };
            }

            const existing = state.sessionStates.get(sessionId);
            // An async attachment may finish after its session was deleted.
            if (!existing && state.currentSessionId !== sessionId) return {};

            const sessionStates = new Map(state.sessionStates);
            const sessionState = existing ?? createSessionState(sessionId);
            sessionStates.set(sessionId, {
                ...sessionState,
                composerDraft: {
                    ...(sessionState.composerDraft ?? { text: '', attachments: [] }),
                    ...updates,
                },
            });
            return { sessionStates };
        });
    },

    clearComposerDraft: (sessionId) => {
        get().updateComposerDraft(sessionId, { text: '', attachments: [] });
    },

    addComposerAttachments: (sessionId, items) => {
        const state = get();
        const draft = sessionId ? state.sessionStates.get(sessionId)?.composerDraft : state.preSessionDraft;
        const previous = draft?.attachments ?? [];
        const merged = [...previous];
        let changed = false;
        for (const a of items) {
            const idx = a.id ? merged.findIndex((p) => p.id === a.id) : -1;
            if (idx < 0) {
                merged.push(a);
                changed = true;
            } else if (a.type === 'selection' && merged[idx].content !== a.content) {
                // 同文件同行范围但内容变化：新的覆盖旧的
                merged[idx] = a;
                changed = true;
            }
        }
        if (!changed) return;
        state.updateComposerDraft(sessionId, { attachments: merged });
    },

    removeComposerAttachment: (sessionId, attachmentId) => {
        const state = get();
        const draft = sessionId ? state.sessionStates.get(sessionId)?.composerDraft : state.preSessionDraft;
        const previous = draft?.attachments ?? [];
        const next = previous.filter((a) => a.id !== attachmentId);
        if (next.length === previous.length) return;
        state.updateComposerDraft(sessionId, { attachments: next });
    },

    updatePersistentSession: (info: PersistentSessionInfo) => {
        set((state) => {
            const persistentSessions = new Map(state.persistentSessions);
            persistentSessions.set(info.sessionId, info);
            return { persistentSessions };
        });
    },

    startIdleCountdown: (remainingMs: number) => {
        // Clear any existing countdown interval
        const existing = get()._idleCountdownInterval;
        if (existing) clearInterval(existing);

        const interval = setInterval(() => {
            const current = get().idleRemainingMs;
            if (current === null || current <= 0) {
                clearInterval(interval);
                set({ idleRemainingMs: 0, _idleCountdownInterval: null });
                return;
            }
            const next = current - 1000;
            if (next <= 0) {
                clearInterval(interval);
                set({ idleRemainingMs: 0, _idleCountdownInterval: null });
            } else {
                set({ idleRemainingMs: next });
            }
        }, 1000);

        set({ idleRemainingMs: remainingMs, _idleCountdownInterval: interval });
    },

    resetIdleCountdown: () => {
        const existing = get()._idleCountdownInterval;
        if (existing) clearInterval(existing);
        set({ idleRemainingMs: null, _idleCountdownInterval: null });
    },

    switchPersistentSession: (sessionId: string) => {
        get().setCurrentSession(sessionId);
    },

    addBackgroundCompletion: (completion: BackgroundCompletion) => {
        set((state) => {
            const backgroundCompletions = new Map(state.backgroundCompletions);
            backgroundCompletions.set(completion.sessionId, completion);
            return { backgroundCompletions };
        });
    },

    markBackgroundCompletionSeen: (sessionId: string) => {
        set((state) => {
            const existing = state.backgroundCompletions.get(sessionId);
            if (!existing || existing.seen) return {};
            const backgroundCompletions = new Map(state.backgroundCompletions);
            backgroundCompletions.set(sessionId, { ...existing, seen: true });
            return { backgroundCompletions };
        });
    },

    clearBackgroundCompletion: (sessionId: string) => {
        set((state) => {
            if (!state.backgroundCompletions.has(sessionId)) return {};
            const backgroundCompletions = new Map(state.backgroundCompletions);
            backgroundCompletions.delete(sessionId);
            return { backgroundCompletions };
        });
    },

    removeSessionState: (sessionId: string) => {
        set((state) => {
            const hasState = state.sessionStates.has(sessionId);
            const hasCompletion = state.backgroundCompletions.has(sessionId);
            const nextApprovals = state.pendingApprovals.filter((a) => a.sessionId !== sessionId);
            if (!hasState && !hasCompletion && nextApprovals.length === state.pendingApprovals.length) {
                return {};
            }

            const sessionStates = new Map(state.sessionStates);
            sessionStates.delete(sessionId);
            const backgroundCompletions = new Map(state.backgroundCompletions);
            backgroundCompletions.delete(sessionId);

            cleanupTextBuffer(sessionId);
            cleanupThoughtBuffer(sessionId);

            const resetCurrent = state.currentSessionId === sessionId;
            return {
                sessionStates,
                backgroundCompletions,
                pendingApprovals: nextApprovals,
                ...(resetCurrent
                    ? {
                          currentSessionId: null,
                          viewMode: 'live',
                          messages: [],
                          pendingFileChanges: [],
                          isLoading: false,
                          // 删除的是当前会话，一并清掉其用量
                          contextDetail: null,
                      }
                    : {}),
            };
        });
    },

    setSlashCommands: (commands) => set({ slashCommands: commands }),

    setSkillItems: (items) => set({ skillItems: items }),

    setCurrentWorktree: (wt) => set({ currentWorktree: wt }),

    setCostDetail: (costDetail) => set({ costDetail }),

    // ── Inline message editing ────────────────────────────────────────────

    beginEditMessage: (sessionId, messageId, initialContent) => {
        const state = get();
        const sessionState = state.sessionStates.get(sessionId);
        const hasPendingDiff = sessionId === state.currentSessionId
            ? state.pendingFileChanges.length > 0
            : (sessionState?.pendingFileChanges.length ?? 0) > 0;
        if (
            sessionId !== state.currentSessionId
            || state.isLoading
            || state.isStopping
            || state.editSubmitting
            || hasPendingDiff
        ) return;
        set({
            editingSessionId: sessionId,
            editingMessageId: messageId,
            editRequestId: null,
            editDraft: initialContent,
            editSubmitting: false,
        });
    },

    updateEditDraft: (draft) => set({ editDraft: draft }),

    cancelEditMessage: () =>
        set({
            editingSessionId: null,
            editingMessageId: null,
            editRequestId: null,
            editDraft: null,
            editSubmitting: false,
        }),

    setEditSubmitting: (submitting) => set({ editSubmitting: submitting }),

    beginEditSubmission: (sessionId, requestId) => {
        const state = get();
        if (state.editSubmitting || state.editingSessionId !== sessionId) return false;
        set({ editSubmitting: true, editRequestId: requestId });
        return true;
    },

    rejectEditSubmission: (sessionId, requestId, error) => {
        const state = get();
        if (state.editingSessionId !== sessionId || state.editRequestId !== requestId) return;
        set({ editSubmitting: false, editRequestId: null });
        state.setError({ code: 'INVALID_REQUEST', message: error, recoverable: true });
        if (!state.editingMessageId) {
            set({ editingSessionId: null });
        }
    },

    getRemovedCountForEdit: (sessionId, targetMessageId) => {
        const sessionState = get().sessionStates.get(sessionId);
        if (!sessionState) return 0;
        const idx = sessionState.messages.findIndex((m) => m.id === targetMessageId);
        if (idx < 0) return 0;
        return sessionState.messages.length - idx - 1;
    },

    applyConversationEdited: (event) => {
        const { sessionId, edit } = event;
        if (edit.mode === 'code') {
            // 仅代码回退：对话不变、不重跑模型；只标记目标消息并释放编辑态。
            set((prevState) => {
                const newSessionStates = new Map(prevState.sessionStates);
                const sessionState = newSessionStates.get(sessionId);
                const mark = (m: ChatMessage): ChatMessage => (m.id === edit.targetMessageId
                    ? { ...m, editStatus: 'files_rewound', filesRewound: edit.filesRewound }
                    : m);
                const isCurrent = sessionId === prevState.currentSessionId;
                if (sessionState) {
                    newSessionStates.set(sessionId, {
                        ...sessionState,
                        messages: sessionState.messages.map(mark),
                        updatedAt: Date.now(),
                    });
                }
                const ownsSubmission = prevState.editingSessionId === sessionId
                    && prevState.editRequestId === edit.requestId;
                return {
                    sessionStates: newSessionStates,
                    messages: isCurrent ? prevState.messages.map(mark) : prevState.messages,
                    editingSessionId: ownsSubmission ? null : prevState.editingSessionId,
                    editingMessageId: ownsSubmission ? null : prevState.editingMessageId,
                    editRequestId: ownsSubmission ? null : prevState.editRequestId,
                    editDraft: ownsSubmission ? null : prevState.editDraft,
                    editSubmitting: ownsSubmission ? false : prevState.editSubmitting,
                    rewindPreview: null,
                };
            });
            return;
        }
        if (edit.operation === 'retry') {
            cleanupTextBuffer(sessionId);
            cleanupThoughtBuffer(sessionId);
        }
        set((prevState) => {
            const newSessionStates = new Map(prevState.sessionStates);
            const sessionState = newSessionStates.get(sessionId) ?? createSessionState(sessionId);
            const messages = [...sessionState.messages];
            const targetIdx = messages.findIndex((m) => m.id === edit.targetMessageId);
            if (targetIdx < 0) return {};

            const before = messages.slice(0, targetIdx);
            const replacement: ChatMessage = edit.operation === 'retry' ? {
                ...messages[targetIdx],
                id: edit.replacementMessageId,
                content: edit.content,
                isComplete: true,
            } : {
                id: edit.replacementMessageId,
                role: 'user',
                content: edit.content,
                timestamp: new Date(event.timestamp).toISOString(),
                isComplete: true,
                editStatus: 'committed',
                filesRewound: edit.filesRewound,
            };
            const streamingPlaceholder: ChatMessage = {
                id: `assistant-${crypto.randomUUID()}`,
                role: 'assistant',
                content: '',
                isComplete: false,
            };
            const nextMessages = [...before, replacement, streamingPlaceholder];

            newSessionStates.set(sessionId, {
                ...sessionState,
                messages: nextMessages,
                tasks: [],
                subagentRuns: [],
                // A conversation branch never decides or discards file-review
                // state. The host normally blocks this path while diffs are
                // pending; preserving it here keeps late/out-of-order events
                // fail-closed instead of silently dropping user work.
                pendingFileChanges: sessionState.pendingFileChanges,
                updatedAt: Date.now(),
                ...(edit.operation === 'retry' ? { sessionStatus: 'active' as const } : {}),
            });

            const isCurrent = sessionId === prevState.currentSessionId;
            const ownsSubmission = prevState.editingSessionId === sessionId
                && prevState.editRequestId === edit.requestId;
            return {
                sessionStates: newSessionStates,
                messages: isCurrent ? nextMessages : prevState.messages,
                tasks: isCurrent ? [] : prevState.tasks,
                subagentRuns: isCurrent ? [] : prevState.subagentRuns,
                pendingFileChanges: prevState.pendingFileChanges,
                viewMode: isCurrent ? 'live' : prevState.viewMode,
                isLoading: isCurrent ? true : prevState.isLoading,
                editingSessionId: ownsSubmission ? null : prevState.editingSessionId,
                editingMessageId: ownsSubmission ? null : prevState.editingMessageId,
                editRequestId: ownsSubmission ? null : prevState.editRequestId,
                editDraft: ownsSubmission ? null : prevState.editDraft,
                editSubmitting: ownsSubmission ? false : prevState.editSubmitting,
                rewindPreview: null,
                lastEditedTurn: isCurrent ? {
                    requestId: edit.requestId,
                    ...(edit.operation ? { operation: edit.operation } : {}),
                    sessionId,
                    targetMessageId: edit.targetMessageId,
                    replacementMessageId: edit.replacementMessageId,
                    content: edit.content,
                    removedCount: edit.removedCount,
                } : prevState.lastEditedTurn,
            };
        });
    },

    markEditGenerationFailed: (event) => {
        const { sessionId, edit } = event;
        set((state) => {
            const turn = state.lastEditedTurn;
            if (!turn
                || turn.sessionId !== sessionId
                || turn.requestId !== edit.requestId
                || turn.replacementMessageId !== edit.replacementMessageId) {
                return {};
            }
            return {
                isLoading: sessionId === state.currentSessionId ? false : state.isLoading,
                lastEditedTurn: {
                    ...turn,
                    generationFailed: true,
                    generationError: edit.error,
                },
            };
        });
    },

    submitEdit: (sessionId, targetMessageId, content, rewindMode, operation) => {
        const requestId = crypto.randomUUID();
        if (!get().beginEditSubmission(sessionId, requestId)) return false;
        rpc.request('editHistoryMessage', {
            requestId,
            sessionId,
            targetMessageId,
            content,
            ...(rewindMode ? { rewindMode } : {}),
            ...(operation ? { operation } : {}),
        }).catch((err: unknown) => {
            const message = err instanceof RpcError && err.code === 'timeout'
                ? '宿主未响应编辑请求，请重试。'
                : err instanceof Error ? err.message : String(err);
            get().rejectEditSubmission(sessionId, requestId, message);
        });
        return true;
    },

    regenerateMessage: (sessionId, messageId) => {
        const state = get();
        if (sessionId !== state.currentSessionId || getLastUserMessageId(state.messages) !== messageId) return false;
        const message = state.messages.find((m) => m.id === messageId && m.role === 'user');
        if (!message || !canRegenerateMessage(state, message)) return false;
        set({ editingSessionId: sessionId });
        return get().submitEdit(sessionId, messageId, message.content, 'conversation', 'retry');
    },

    requestRewindPreview: async (sessionId, targetMessageId, signal) => {
        set({ rewindPreview: null });
        try {
            const preview = await rpc.request('rewindPreview', { sessionId, targetMessageId }, { signal });
            set({ rewindPreview: { sessionId, targetMessageId, ...preview } });
        } catch (err) {
            if (err instanceof RpcError && err.code === 'aborted') return;
            // 预览失败只意味着“不可回退代码”，不阻断仅对话的编辑。
            set({ rewindPreview: { sessionId, targetMessageId, canRestore: false, filesChanged: [], insertions: 0, deletions: 0 } });
        }
    },

    setRewindPreview: (preview) => set({ rewindPreview: preview }),

    retryLastEdit: () => {
        const state = get();
        const turn = state.lastEditedTurn;
        if (!turn || state.editSubmitting || state.isLoading) return;
        set({
            editingSessionId: turn.sessionId,
            editingMessageId: turn.replacementMessageId,
            editDraft: turn.content,
        });
        get().submitEdit(turn.sessionId, turn.replacementMessageId, turn.content);
    },
});
