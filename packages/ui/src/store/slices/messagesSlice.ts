import type { SliceCreator, MessagesSlice, ContentBlock, ToolCall, PendingApproval } from './types';
import { normalizeToolName, appendContentBlock, debugThinking, debugSessionTrace, mutateMessages, getOrCreateLastAssistant } from './helpers';
import { postMessage } from '../../bridge';

/**
 * Pending approval for a tool call. Tool call ids are unique only within a
 * session, so match the session too; an approval without a session (legacy
 * events) matches any.
 */
function findApproval(
    approvals: PendingApproval[],
    toolCallId: string,
    sessionId: string | undefined,
): PendingApproval | undefined {
    return approvals.find((a) =>
        a.toolCallId === toolCallId && (!sessionId || !a.sessionId || a.sessionId === sessionId));
}

export const createMessagesSlice: SliceCreator<MessagesSlice> = (set, get) => ({
    addMessage: (message, sessionId) => {
        const state = get();
        const targetSessionId = sessionId ?? state.currentSessionId;
        const nextMessage = message.role === 'user' && !message.timestamp
            ? { ...message, timestamp: new Date().toISOString() }
            : message;
        if (debugSessionTrace) console.log(
            `[MSG-TRACE] addMessage role=${message.role}`,
            `csid=${state.currentSessionId?.slice(0, 8) ?? 'null'}`,
            `target=${targetSessionId?.slice(0, 8) ?? 'null'}`,
            `pre-session=${!targetSessionId}`,
            `msgs=${state.messages.length}`,
        );

        set((prevState) => mutateMessages(prevState, sessionId, (messages) => [...messages, nextMessage]));
    },

    updateMessage: (id, updates, sessionId) =>
        set((state) =>
            mutateMessages(state, sessionId, (messages) =>
                messages.map((m) => (m.id === id ? { ...m, ...updates } : m)),
            ),
        ),

    removeMessage: (id, sessionId) =>
        set((state) =>
            mutateMessages(state, sessionId, (messages) => messages.filter((m) => m.id !== id)),
        ),

    appendToLastMessage: (text, sessionId) =>
        set((state) => {
            const targetSessionId = sessionId ?? state.currentSessionId;
            if (debugSessionTrace) {
                const sessState = targetSessionId ? state.sessionStates.get(targetSessionId) : null;
                const msgArr = sessState?.messages ?? state.messages;
                console.log(
                    `[MSG-TRACE] appendToLastMessage`,
                    `target=${targetSessionId?.slice(0, 8) ?? 'null'}`,
                    `msgs=${msgArr.length}`,
                    `roles=${msgArr.map(m => m.role[0]).join('')}`,
                    `textLen=${text.length}`,
                );
            }

            return mutateMessages(state, sessionId, (messages) => {
                const { target, index } = getOrCreateLastAssistant(messages);
                target.content = (target.content || '') + text;
                appendContentBlock(target, { type: 'text', content: text });
                messages[index] = target;
                return messages;
            });
        }),

    setThought: (thought, isComplete, sessionId) =>
        set((state) => {
            if (debugThinking) {
                console.debug('[VCoder UI][thinking] setThought', {
                    length: thought.length,
                    isComplete,
                });
            }

            return mutateMessages(state, sessionId, (messages) => {
                const { target, index } = getOrCreateLastAssistant(messages);
                // Server sends incremental deltas, so append
                target.thought = (target.thought || '') + thought;
                target.thoughtIsComplete = isComplete;
                appendContentBlock(target, { type: 'thought', content: thought, isComplete });
                messages[index] = target;
                return messages;
            });
        }),

    setThoughtComplete: (sessionId) =>
        set((state) =>
            mutateMessages(state, sessionId, (messages) => {
                const lastIndex = messages.length - 1;
                const last = messages[lastIndex];
                if (!(last && last.role === 'assistant' && !last.isComplete)) return messages;

                const target = { ...last };
                target.thoughtIsComplete = true;
                if (target.contentBlocks) {
                    const blocks = [...target.contentBlocks];
                    // Find the LAST thought block (supports multiple thinking phases)
                    let thoughtIndex = -1;
                    for (let i = blocks.length - 1; i >= 0; i--) {
                        if (blocks[i].type === 'thought') { thoughtIndex = i; break; }
                    }
                    if (thoughtIndex >= 0) {
                        const tb = blocks[thoughtIndex] as Extract<ContentBlock, { type: 'thought' }>;
                        blocks[thoughtIndex] = { ...tb, isComplete: true };
                        target.contentBlocks = blocks;
                    }
                }
                messages[lastIndex] = target;
                return messages;
            }),
        ),

    // thinking_delta 收尾时附带 seconds/tokens 元信息（"Thought for Ns · N tokens"）。
    setThoughtMeta: (meta, sessionId) =>
        set((state) =>
            mutateMessages(state, sessionId, (messages) => {
                const lastIndex = messages.length - 1;
                const last = messages[lastIndex];
                if (!(last && last.role === 'assistant')) return messages;

                const target = { ...last };
                if (target.contentBlocks) {
                    const blocks = [...target.contentBlocks];
                    let thoughtIndex = -1;
                    for (let i = blocks.length - 1; i >= 0; i--) {
                        if (blocks[i].type === 'thought') { thoughtIndex = i; break; }
                    }
                    if (thoughtIndex >= 0) {
                        const tb = blocks[thoughtIndex] as Extract<ContentBlock, { type: 'thought' }>;
                        blocks[thoughtIndex] = { ...tb, ...meta };
                        target.contentBlocks = blocks;
                    }
                }
                messages[lastIndex] = target;
                return messages;
            }),
        ),

    addToolCall: (toolCall, sessionId) =>
        set((state) =>
            mutateMessages(state, sessionId, (messages) => {
                const { target, index } = getOrCreateLastAssistant(messages);

                const normalizedToolCall: ToolCall = {
                    ...toolCall,
                    name: normalizeToolName(toolCall.name),
                };

                const existing = target.toolCalls?.find((tc) => tc.id === normalizedToolCall.id);
                if (existing) {
                    target.toolCalls = target.toolCalls!.map((tc) =>
                        tc.id === normalizedToolCall.id ? { ...tc, ...normalizedToolCall } : tc
                    );
                } else {
                    target.toolCalls = [...(target.toolCalls || []), normalizedToolCall];
                    appendContentBlock(target, { type: 'tools', toolCallIds: [normalizedToolCall.id] });
                }

                messages[index] = target;
                return messages;
            }),
        ),

    updateToolCall: (id, updates, sessionId) =>
        set((state) =>
            mutateMessages(state, sessionId, (messages) => {
                // Try to find the tool call in existing messages (reverse search)
                for (let i = messages.length - 1; i >= 0; i--) {
                    const message = messages[i];
                    if (message.role !== 'assistant' || !message.toolCalls?.length) continue;
                    const idx = message.toolCalls.findIndex((tc) => tc.id === id);
                    if (idx === -1) continue;

                    const newToolCalls = [...message.toolCalls];
                    const normalizedUpdates: Partial<ToolCall> = {
                        ...updates,
                        ...(typeof updates.name === 'string' ? { name: normalizeToolName(updates.name) } : null),
                    };
                    newToolCalls[idx] = { ...newToolCalls[idx], ...normalizedUpdates };
                    messages[i] = { ...message, toolCalls: newToolCalls };
                    return messages;
                }

                // Tool call not found — create/append to last assistant message
                const { target, index } = getOrCreateLastAssistant(messages);
                target.toolCalls = [
                    ...(target.toolCalls || []),
                    {
                        id,
                        name:
                            typeof updates.name === 'string' && updates.name
                                ? normalizeToolName(updates.name)
                                : 'Tool',
                        status: updates.status ?? 'running',
                        input: updates.input,
                        result: updates.result,
                        error: updates.error,
                    },
                ];
                messages[index] = target;
                return messages;
            }),
        ),

    confirmTool: (toolCallId, confirmed, options, sessionId) => {
        // Tool call ids are unique only within a session: resolve the approval
        // under (session, tool call) so a same-id prompt in another session
        // never lends its nonce or gets dequeued.
        const approvalSessionId = sessionId ?? get().currentSessionId ?? undefined;
        const approval = findApproval(get().pendingApprovals, toolCallId, approvalSessionId);
        const confirmationId = approval?.confirmationId;
        const generation = approval?.generation;
        const targetSessionId = sessionId ?? approval?.sessionId;
        set((state) =>
            mutateMessages(state, targetSessionId, (messages) => {
                for (let i = 0; i < messages.length; i++) {
                    const msg = messages[i];
                    if (msg.toolCalls) {
                        const tcIdx = msg.toolCalls.findIndex(t => t.id === toolCallId);
                        if (tcIdx !== -1) {
                            const newToolCalls = [...msg.toolCalls];
                            const updatedTc = { ...newToolCalls[tcIdx] };
                            updatedTc.status = confirmed ? 'running' : 'failed';
                            delete updatedTc.confirmationType;
                            // plan 卡决议后 AssistantMessage 渲染 .plan-archived 摘要行，
                            // 需保留 confirmationData（planSummary/planMeta）。
                            if (updatedTc.name !== 'ExitPlanMode') {
                                delete updatedTc.confirmationData;
                            }
                            newToolCalls[tcIdx] = updatedTc;
                            messages[i] = { ...msg, toolCalls: newToolCalls };
                            break;
                        }
                    }
                }
                return messages;
            }),
        );

        // Remove from approval queue
        get().dequeueApproval(toolCallId, targetSessionId);

        postMessage({
            type: 'confirmTool',
            toolCallId,
            confirmed,
            options,
            ...(targetSessionId ? { sessionId: targetSessionId } : {}),
            // The instance the prompt came from: the host refuses the answer
            // if that instance has since been replaced.
            ...(generation !== undefined ? { generation } : {}),
            ...(confirmationId ? { confirmationId } : {}),
        });
    },

    answerQuestion: (toolCallId, answer, sessionId) => {
        const approvalSessionId = sessionId ?? get().currentSessionId ?? undefined;
        const approval = findApproval(get().pendingApprovals, toolCallId, approvalSessionId);
        // The prompt belongs to the session the user is looking at when no
        // explicit owner is known (e.g. the composer's free-form answer mode).
        const targetSessionId = sessionId ?? approval?.sessionId ?? approvalSessionId;
        const generation = approval?.generation;
        const confirmationId = approval?.confirmationId;
        // 工具应答不是新的用户输入；仅更新工具状态并回传宿主，不追加普通用户消息。
        set((state) =>
            mutateMessages(state, targetSessionId, (messages) => {
                for (let i = 0; i < messages.length; i++) {
                    const msg = messages[i];
                    if (msg.toolCalls) {
                        const tcIdx = msg.toolCalls.findIndex(t => t.id === toolCallId);
                        if (tcIdx !== -1) {
                            const newToolCalls = [...msg.toolCalls];
                            const updatedTc = { ...newToolCalls[tcIdx] };
                            updatedTc.status = 'running';
                            delete updatedTc.confirmationType;
                            delete updatedTc.confirmationData;
                            newToolCalls[tcIdx] = updatedTc;
                            messages[i] = { ...msg, toolCalls: newToolCalls };
                            break;
                        }
                    }
                }
                return messages;
            }),
        );

        // Remove from approval queue
        get().dequeueApproval(toolCallId, targetSessionId);

        postMessage({
            type: 'answerQuestion',
            toolCallId,
            answer,
            ...(targetSessionId ? { sessionId: targetSessionId } : {}),
            ...(generation !== undefined ? { generation } : {}),
            ...(confirmationId ? { confirmationId } : {}),
        });
    },

    enqueueApproval: (approval) => {
        set((state) => {
            // Deduplicate by (session, tool call); a replayed prompt with a new
            // host nonce replaces the queued one so the answer echoes the
            // current nonce. Same id in another session is a different approval.
            const idx = state.pendingApprovals.findIndex((a) =>
                a.toolCallId === approval.toolCallId && a.sessionId === approval.sessionId);
            if (idx !== -1) {
                if (state.pendingApprovals[idx].confirmationId === approval.confirmationId) return {};
                const next = [...state.pendingApprovals];
                next[idx] = approval;
                return { pendingApprovals: next };
            }
            return { pendingApprovals: [...state.pendingApprovals, approval] };
        });
    },

    dequeueApproval: (toolCallId, sessionId) => {
        set((state) => ({
            pendingApprovals: state.pendingApprovals.filter((a) =>
                !(a.toolCallId === toolCallId && (sessionId === undefined || a.sessionId === sessionId))),
        }));
    },
});
