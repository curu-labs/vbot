/**
 * 渲染助手消息流 —— 基于 `projectWorkflowItems` 工作流视图投影组织展示：
 * 1. 连续的思考与工具调用跨轮归并为同一 `ProcessSegment`（不再被短思考或 <3 阈值打碎）；
 * 2. 流式执行期展示「实时汇总行 + 尾部最新 2 步活跃视窗（Live Tail）」，旧步骤自动上卷归档；
 * 3. 展开态直接展示去套娃单层扁平时间线（长探测序列支持 +N 中间步骤折叠）；
 * 4. 仅在对客可见正文（text）、阻塞确认工具（awaiting_confirmation）或后台子代理处切段。
 */
import { memo, useMemo, useState, type ReactNode } from 'react';
import type { ChatMessage, ToolCall } from '../../types';
import { MarkdownContent } from '../../components/MarkdownContent';
import { ThinkingBlock } from '../../components/ThinkingBlock';
import { AgentCard, AgentsBatchGroup, BackgroundAgentLine, type AgentRunInfo } from '../tool/AgentCard';
import { ToolLine } from '../tool/ToolLine';
import { ErrorLine, ResultLine } from '../../components/ResultLine';
import { ThinkingIndicator } from '../../components/thinking-indicator';
import { Message, MessageContent } from '../../components/message';
import { PlanArchivedLine, legacyBlocks } from '../../utils/assistantBlocks';
import {
  LIVE_TAIL_COUNT,
  PROCESS_OVERFLOW_THRESHOLD,
  isProcessEntryActive,
  projectWorkflowItems,
  type ProcessEntry,
  type ProcessSegmentItem,
  type WorkflowItem,
} from '../../utils/workflowProjection';
import { RegenerateMessageButton } from '../../components/RegenerateMessageButton';
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { useStore } from '../../store/useStore';
import { ChevronRightIcon } from 'lucide-react';

export { legacyBlocks };

function renderTimelineEntry(entry: ProcessEntry): ReactNode {
  if (entry.kind === 'thought') {
    return (
      <ThinkingBlock
        key={entry.key}
        inline
        text={entry.content}
        isComplete={entry.isComplete}
        seconds={entry.seconds}
        tokens={entry.tokens}
      />
    );
  }
  if (entry.kind === 'tool') {
    return (
      <ToolLine
        key={entry.key}
        tool={entry.tool}
        defaultOpen={entry.tool.open}
        deescalateError={entry.isSupersededFailure}
      />
    );
  }
  if (entry.items.length >= 2) {
    return <AgentsBatchGroup key={entry.key} items={entry.items} />;
  }
  const only = entry.items[0];
  return <AgentCard key={entry.key} run={only.run} tools={only.tools} />;
}

function renderInlineStandaloneEntry(entry: ProcessEntry): ReactNode {
  if (entry.kind === 'thought') {
    return (
      <ThinkingBlock
        key={entry.key}
        text={entry.content}
        isComplete={entry.isComplete}
        seconds={entry.seconds}
        tokens={entry.tokens}
      />
    );
  }
  return renderTimelineEntry(entry);
}

/** 工作流过程段容器：流式期提供「实时汇总头 + 尾部活跃视窗」，完成期定格为单行摘要，展开为单层时间线 */
function ProcessSegmentGroup({ segment }: { segment: ProcessSegmentItem }) {
  const { t, language } = useI18n();
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const [showAllSteps, setShowAllSteps] = useState(false);

  const open = userOpen ?? false;
  const { entries, isActive, stats } = segment;
  const spanSec = Math.round(stats.totalSeconds);

  const { titleText, metaText } = useMemo(() => {
    if (isActive) {
      let meta = '';
      if (stats.completedSteps > 0) {
        meta = spanSec > 0
          ? t('Agent.ProcessRunningMetaStepsDuration', { count: stats.completedSteps, seconds: spanSec })
          : t('Agent.ProcessRunningMetaSteps', { count: stats.completedSteps });
      } else if (spanSec > 0) {
        meta = `${spanSec}s`;
      }
      return { titleText: t('Agent.ProcessRunning'), metaText: meta };
    }

    let label: string;
    if (stats.agentRuns.length > 0) {
      const nonAgentTools = Math.max(0, stats.toolSteps - stats.agentRuns.length);
      const allToolCalls = nonAgentTools + stats.childToolsCount;
      label = spanSec > 0
        ? t('Agent.ProcessSummaryAgentsDuration', spanSec, stats.agentRuns.length, allToolCalls)
        : t('Agent.ProcessSummaryAgents', stats.agentRuns.length, allToolCalls);
      return { titleText: label, metaText: '' };
    }

    if (stats.toolSteps === 0 && spanSec === 0) {
      return { titleText: t('Agent.ProcessSummaryThoughtOnly'), metaText: '' };
    }

    label = spanSec > 0
      ? t('Agent.ProcessSummaryDuration', spanSec, stats.totalSteps)
      : t('Agent.ProcessSummarySteps', stats.totalSteps);

    const parts: string[] = [];
    if (stats.toolSteps >= 3) {
      if (stats.readCount > 0) parts.push(t('Agent.ProcessBreakdownRead', { count: stats.readCount }));
      if (stats.commandCount > 0) parts.push(t('Agent.ProcessBreakdownCommand', { count: stats.commandCount }));
      if (stats.editCount > 0) parts.push(t('Agent.ProcessBreakdownEdit', { count: stats.editCount }));
    }
    const sep = language === 'zh-CN' ? '，' : ', ';
    return { titleText: label, metaText: parts.join(sep) };
  }, [isActive, stats, spanSec, t, language]);

  const tailEntries = isActive && !open ? entries.slice(-LIVE_TAIL_COUNT) : [];
  const rolledUpCount = isActive && !open ? Math.max(0, entries.length - tailEntries.length) : 0;

  // 展开态长探测序列：保留前 2 步与最后 3 步，中间已完成步骤折叠为 +N 按钮
  const headKeep = 2;
  const tailKeep = 3;
  const middleEntries = open && entries.length >= PROCESS_OVERFLOW_THRESHOLD
    ? entries.slice(headKeep, entries.length - tailKeep)
    : [];
  const canFoldMiddle =
    open &&
    !showAllSteps &&
    middleEntries.length > 0 &&
    middleEntries.every(
      (e) =>
        !isProcessEntryActive(e) &&
        !(e.kind === 'tool' && e.tool.status === 'failed' && !e.isSupersededFailure),
    );

  return (
    <div
      data-slot="turn-process"
      data-open={open ? 'true' : undefined}
      data-active={isActive ? 'true' : undefined}
      className="group/turn-process mb-2 [&_[data-slot=tool]]:mb-0.5"
    >
      <button
        type="button"
        data-slot="turn-process-trigger"
        aria-expanded={open}
        className="-ml-1.5 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-1.5 py-0.5 text-left text-xs font-normal text-muted-foreground select-none transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:outline-none"
        onClick={() => setUserOpen(!open)}
      >
        <span
          data-slot="turn-process-dot"
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            isActive ? 'bg-primary animate-pulse' : 'bg-muted-foreground/45',
          )}
        />
        <span className={cn('truncate', isActive && 'font-medium text-secondary-foreground')}>
          {titleText}
        </span>
        {metaText && (
          <span className="min-w-0 shrink truncate text-muted-foreground/80 tabular-nums">
            · {metaText}
          </span>
        )}
        <span
          aria-hidden="true"
          className="ml-0.5 flex size-3.5 shrink-0 items-center justify-center opacity-65 transition-transform duration-150 ease-out-vc group-data-[open=true]/turn-process:rotate-90"
        >
          <ChevronRightIcon size={12} />
        </span>
      </button>

      {isActive && !open && tailEntries.length > 0 && (
        <div
          data-slot="turn-process-tail"
          className="mt-1 mb-1.5 ml-[3px] flex flex-col gap-0.5 border-l border-border pl-3"
        >
          {rolledUpCount > 0 && (
            <button
              type="button"
              data-slot="turn-process-rolled-hint"
              className="-ml-1.5 w-fit max-w-full cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0.5 text-left text-2xs text-muted-foreground/65 transition-colors hover:bg-accent/50 hover:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:outline-none"
              onClick={() => setUserOpen(true)}
            >
              {t('Agent.ProcessRolledUpHint', { count: rolledUpCount })}
            </button>
          )}
          {tailEntries.map((entry) => renderTimelineEntry(entry))}
        </div>
      )}

      {open && (
        <div
          data-slot="turn-process-body"
          data-open="true"
          className="mt-1 mb-2.5 ml-[3px] flex min-w-0 flex-col gap-0.5 border-l border-border pl-3 pt-0.5"
        >
          {canFoldMiddle ? (
            <>
              {entries.slice(0, headKeep).map((entry) => renderTimelineEntry(entry))}
              <button
                type="button"
                data-slot="turn-process-overflow"
                className="-ml-1.5 inline-flex w-fit max-w-full cursor-pointer items-center gap-1 rounded-lg border-0 bg-transparent px-1.5 py-0.5 text-left text-xs text-muted-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:outline-none"
                onClick={() => setShowAllSteps(true)}
              >
                <span>⋯</span>
                <span className="truncate">
                  {t('Agent.ProcessOverflowSteps', { count: middleEntries.length })}
                </span>
                <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center opacity-65">
                  <ChevronRightIcon size={12} />
                </span>
              </button>
              {entries.slice(entries.length - tailKeep).map((entry) => renderTimelineEntry(entry))}
            </>
          ) : (
            entries.map((entry) => renderTimelineEntry(entry))
          )}
        </div>
      )}
    </div>
  );
}

function AssistantMessageImpl({
  msg,
  agentRunByToolId,
  childToolCalls,
  regenerateUserMessage,
}: {
  msg: ChatMessage;
  agentRunByToolId: Map<string, AgentRunInfo>;
  childToolCalls: Map<string, ToolCall[]>;
  regenerateUserMessage?: ChatMessage;
}) {
  const { t } = useI18n();
  const thinkingEnabled = useStore((state) => state.thinkingEnabled);
  const blocks = msg.contentBlocks?.length ? msg.contentBlocks : legacyBlocks(msg);
  // id → toolCall 一次建表：逐个 find 在工具多的消息上是 O(T²)
  const toolById = useMemo(() => {
    const map = new Map<string, ToolCall>();
    for (const tc of msg.toolCalls ?? []) map.set(tc.id, tc);
    return map;
  }, [msg.toolCalls]);

  const workflowItems = useMemo(
    () =>
      projectWorkflowItems(blocks, toolById, agentRunByToolId, childToolCalls, {
        isComplete: msg.isComplete,
        hasError: Boolean(msg.error),
        showThinking: thinkingEnabled,
      }),
    [blocks, thinkingEnabled, toolById, agentRunByToolId, childToolCalls, msg.isComplete, msg.error],
  );
  const isWaiting = !msg.isComplete && !msg.error && (
    blocks.length === 0 || (!thinkingEnabled &&
      workflowItems.every((item) => item.kind === 'text' && !item.content.trim()) &&
      blocks.some((block) => block.type === 'thought'))
  );
  // 已结束且只有思考：隐藏后不能留下空白消息，给出可恢复的提示
  const onlyHiddenThinking = !thinkingEnabled && !isWaiting && !msg.error &&
    workflowItems.every((item) => item.kind === 'text' && !item.content.trim()) &&
    blocks.some((block) => block.type === 'thought' && block.content.trim());

  const renderWorkflowItem = (item: WorkflowItem): ReactNode => {
    switch (item.kind) {
      case 'process':
        if (item.shouldGroup) {
          return <ProcessSegmentGroup key={item.key} segment={item} />;
        }
        return (
          <div key={item.key} data-slot="process-inline">
            {item.entries.map((entry) => renderInlineStandaloneEntry(entry))}
          </div>
        );
      case 'text':
        return (
          <MarkdownContent
            key={item.key}
            className="vc-chat-markdown"
            content={item.content}
            isComplete={item.isComplete}
          />
        );
      case 'plan_archived':
        return <PlanArchivedLine key={item.key} tool={item.tool} />;
      case 'background_agent':
        return (
          <BackgroundAgentLine
            key={item.key}
            tool={item.tool}
            run={item.run}
            toolCount={item.toolCount}
          />
        );
      case 'surfaced_tool':
        return (
          <div key={item.key} data-slot="surfaced-confirmation-tool">
            <ToolLine tool={item.tool} defaultOpen={item.tool.open} />
          </div>
        );
      case 'session_status':
        return item.status === 'interrupted'
          ? <ResultLine key={item.key} text="✗ Interrupted · [Request interrupted by user for tool use]" />
          : null;
      default:
        return null;
    }
  };

  return (
    <Message
      data-slot="assistant-message"
      className="pt-1 pb-3 [&>[data-slot=message-content]>[data-slot=markdown]:not(:last-child)]:mb-3"
    >
      <MessageContent className="gap-0 wrap-anywhere">
        {isWaiting && (
          <ThinkingIndicator words={[t('Agent.Thinking'), t('Agent.ProcessSummaryThoughtOnly')]} />
        )}
        {workflowItems.map(renderWorkflowItem)}
        {onlyHiddenThinking && (
          <div data-slot="thinking-hidden" className="mb-2 text-xs text-muted-foreground">
            {t('Agent.ThinkingHiddenOnly')}
          </div>
        )}
        {msg.error && <ErrorLine error={msg.error} />}
        {regenerateUserMessage && <RegenerateMessageButton userMessage={regenerateUserMessage} />}
      </MessageContent>
    </Message>
  );
}

/** 流式 flush 只替换最后一条消息对象；其余行 props 引用不变，memo 直接跳过 */
export const AssistantMessage = memo(AssistantMessageImpl);
