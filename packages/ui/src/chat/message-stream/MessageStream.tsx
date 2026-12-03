/**
 * 消息流（MessageStream）。
 * 按 contentBlocks 时间序渲染（text/thought/tools 交错），保证"结论跟在工具后"。
 * 无 contentBlocks 的旧消息回退为 thought → content → tools。
 * 管线工具：Agent/Task 在其工具调用位置内联渲染 AgentCard（保持时间序），
 * TaskOutput 是拉取结果的内部调用，不渲染。
 */
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type React from 'react';
import type { ChatMessage, ToolCall } from '../../types';
import { useStore } from '../../store/useStore';
import { useI18n } from '../../i18n/I18nProvider';
import { AgentCard, type AgentRunInfo } from '../tool/AgentCard';
import { ResultLine } from '../../components/ResultLine';
import {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
  useMessageScroller,
  useMessageScrollerVisibility,
} from '../../components/message-scroller';
import { UserMessage } from './UserMessage';
import { AssistantMessage } from './AssistantMessage';
import { TurnNav, type TurnNavEntry } from './TurnNav';
import { StickyUserMessage } from './StickyUserMessage';
import { matchAgentRuns } from '../../utils/matchAgentRuns';
import { getRegenerationTarget } from '../../store/slices/helpers';
import { canLoadEarlierHistory } from '../../store/slices/historySlice';
import { useStableMap } from '../../hooks/useStableMap';

/** 距顶部多少像素内向上滚动时自动加载更早的历史消息。 */
const LOAD_EARLIER_THRESHOLD_PX = 80;
const EMPTY_TOOLS: ToolCall[] = [];


export function MessageStreamInner({
  messages,
  subagentRuns,
  childToolCalls: childToolCallsProp,
}: {
  messages: ChatMessage[];
  subagentRuns: AgentRunInfo[];
  childToolCalls: Map<string, ToolCall[]>;
}) {
  // 按字段精确订阅：整 store 订阅会让 Composer 按键也重渲染整条消息流
  const currentSessionId = useStore((s) => s.currentSessionId);
  const isLoading = useStore((s) => s.isLoading);
  // 历史分页：已加载部分之前还有更早的消息（布尔 selector，不随消息流式更新重渲染）
  const canLoadEarlier = useStore(canLoadEarlierHistory);
  const loadingEarlier = useStore((s) => (s.currentSessionId ? s.sessionStates.get(s.currentSessionId)?.historyLoadingBefore === true : false));
  const loadEarlierHistory = useStore((s) => s.loadEarlierHistory);
  // 派生 Map 每次 flush 都重建：内容未变时沿用旧引用，行组件 memo 才能生效
  const childToolCalls = useStableMap(childToolCallsProp);
  const { t } = useI18n();
  const regenerationTarget = useMemo(() => getRegenerationTarget(messages), [messages]);

  // Agent/Task 工具调用 → run 的配对
  const agentRunByToolId = useStableMap(
    useMemo(() => matchAgentRuns(messages, subagentRuns), [messages, subagentRuns]),
  );
  // 未被内联认领、仍在运行的前台 run 在消息流尾部兜底显示（后台 run 由全幅子视图承接，不在流尾重复堆叠）。
  const trailingRuns = useMemo(() => {
    const inline = new Set([...agentRunByToolId.values()].map((r) => r.id));
    return subagentRuns.filter((r) => {
      if (r.status !== 'running' || inline.has(r.id)) return false;
      const isBg = (r.input as { run_in_background?: unknown } | undefined)?.run_in_background === true;
      return !isBg;
    });
  }, [subagentRuns, agentRunByToolId]);

  // 滚动处理
  const { currentAnchorId } = useMessageScrollerVisibility();
  const { scrollToEnd, scrollToMessage } = useMessageScroller();
  const selectTurn = useCallback((id: string) => {
    scrollToMessage(id, {
      align: "start",
      behavior: "smooth",
    });
  }, [scrollToMessage]);

  const lastScrollTopRef = useRef(0);
  const handleViewportScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const scrollingUp = el.scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    if (scrollingUp && canLoadEarlier && !loadingEarlier && el.scrollTop < LOAD_EARLIER_THRESHOLD_PX) {
      loadEarlierHistory();
    }
  }, [canLoadEarlier, loadingEarlier, loadEarlierHistory]);

  // 会话是独立阅读上下文：切换会话后从底部开始并恢复跟随（忽略新建会话首包 null -> id 迁移）。
  const prevSessionIdRef = useRef(currentSessionId);
  useLayoutEffect(() => {
    const prev = prevSessionIdRef.current;
    if (prev === currentSessionId) return;
    prevSessionIdRef.current = currentSessionId;
    lastScrollTopRef.current = 0;
    if (prev === null && useStore.getState().isLoading) return;
    scrollToEnd({ behavior: 'auto' });
  }, [currentSessionId, scrollToEnd]);

  const navTurns = useMemo(() => {
    const out: TurnNavEntry[] = [];
    for (const m of messages) {
      if (m.role === 'user') out.push({ message: m, reply: '' });
      else if (m.role === 'assistant' && out.length && !out[out.length - 1].reply && m.content?.trim()) {
        out[out.length - 1].reply = m.content.trim().slice(0, 200);
      }
    }
    return out;
  }, [messages]);

  const streamRef = useRef<HTMLDivElement>(null);
  const stickyMessage = useMemo(
    () => (currentAnchorId ? messages.find((m) => m.id === currentAnchorId && m.role === 'user') : undefined),
    [messages, currentAnchorId],
  );

  return (
    <div ref={streamRef} data-slot="chat-stream" className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <MessageScroller>
        <MessageScrollerViewport
          aria-label={t('V2.Stream.ConversationMessages')}
          onScroll={handleViewportScroll}
        >
          {/* 放在 Content 之外，避免被滚动组件计为首个列表项而无法识别顶部插入 */}
          {canLoadEarlier && (
            <div
              data-slot="stream-load-earlier-row"
              className="mb-2 flex justify-center"
            >
              <button
                type="button"
                data-slot="stream-load-earlier"
                className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-0.5 text-xs text-primary hover:enabled:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-default disabled:text-muted-foreground"
                onClick={() => { loadEarlierHistory(); }}
                disabled={loadingEarlier}
                aria-busy={loadingEarlier}
              >
                {t(loadingEarlier ? 'V2.Stream.LoadingEarlier' : 'V2.Stream.LoadEarlier')}
              </button>
            </div>
          )}
          <MessageScrollerContent
            aria-label={t('V2.Stream.ConversationMessages')}
            aria-live="polite"
            aria-atomic="false"
            aria-busy={isLoading}
          >
            {messages.map((m) => {
              if (m.role === 'user') {
                return (
                  <MessageScrollerItem key={m.id} messageId={m.id} scrollAnchor>
                    <UserMessage msg={m} sessionId={currentSessionId ?? ''} />
                  </MessageScrollerItem>
                );
              }
              if (m.role === 'system') {
                return (
                  <MessageScrollerItem key={m.id} messageId={m.id}>
                    <ResultLine text={m.content} />
                  </MessageScrollerItem>
                );
              }
              return (
                <MessageScrollerItem key={m.id} messageId={m.id}>
                  <AssistantMessage
                    msg={m}
                    agentRunByToolId={agentRunByToolId}
                    childToolCalls={childToolCalls}
                    regenerateUserMessage={m.id === regenerationTarget?.assistantMessageId ? regenerationTarget.userMessage : undefined}
                  />
                </MessageScrollerItem>
              );
            })}
            {trailingRuns.map((run) => (
              <MessageScrollerItem key={run.id} messageId={run.id}>
                <AgentCard run={run} tools={childToolCalls.get(run.id) ?? EMPTY_TOOLS} />
              </MessageScrollerItem>
            ))}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton
          className="inset-s-auto right-0 rounded-full"
          title={t('V2.Stream.ScrollToBottom')}
          aria-label={t('V2.Stream.ScrollToBottom')}
        />
        {/* 按会话重建：避免淡出缓存（shown）把上一个会话的提问带到新会话 */}
        <StickyUserMessage
          key={currentSessionId ?? ''}
          containerRef={streamRef}
          message={stickyMessage}
          onSelect={selectTurn}
        />
      </MessageScroller>
      <div data-slot="turn-nav-wrapper">
        <TurnNav
          turns={navTurns}
          currentMessageId={currentAnchorId}
          onSelectMessage={selectTurn}
        />
      </div>
    </div>
  );
}

export function MessageStream(props: {
  messages: ChatMessage[];
  subagentRuns: AgentRunInfo[];
  childToolCalls: Map<string, ToolCall[]>;
}) {
  return (
    <MessageScrollerProvider autoScroll>
      <MessageStreamInner {...props} />
    </MessageScrollerProvider>
  )
}