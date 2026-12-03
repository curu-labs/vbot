/**
 * Subagent 时间线行与并发组（v3 零外框单行架构）：
 *
 * - 前台子代理（AgentCard）：默认单行时间线项（状态点 + 标题 + 最新 1 条动作微摘要 + 耗时/工具数），
 *   悬停可快速点「停止」；点击该行原位展开工具流、补充指令输入框及最终输出。
 * - 并发子代理组（AgentsBatchGroup）：连续 ≥2 个子代理聚合展示汇总头，超过 4 个时默认展示前 3 行
 *   并折叠剩余项（保持子节点挂载以维护消息流 DOM 顺序契约）。
 * - 后台子代理（BackgroundAgentLine）：消息流内保留单行锚点，点击切入 100% 全幅子代理视图。
 */
import { useEffect, useState } from 'react';
import type { ToolCall } from '../../types';
import { MarkdownContent } from '../../components/MarkdownContent';
import { useI18n } from '../../i18n/I18nProvider';
import { postMessage } from '../../bridge';
import { cn } from '../../lib/utils';
import { openSubagentView } from '../../utils/subagentView';
import { ToolLine, toolLineSummary } from './ToolLine';
import { Sparkle } from 'lucide-react';

export interface AgentRunInfo {
  id: string;
  /** 启动该 run 的父级 Agent tool_use id（服务端发出时用于精确绑定）。 */
  toolUseId?: string;
  title?: string;
  subagentType?: string;
  status: 'running' | 'completed' | 'failed';
  input?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  startedAt?: number;
  completedAt?: number;
  /** 来源徽标（built-in / project） */
  source?: string;
  /** 所用模型 */
  model?: string;
}

/** 结果原文的默认显示上限（字符）；超长结果整段送 markdown 解析会卡住 webview。 */
export const AGENT_RESULT_DISPLAY_LIMIT = 50_000;

/** 原位展开时默认先露出的最近工具数；点击 +N 展开全部。 */
export const AGENT_PREVIEW_TOOL_COUNT = 3;

/** 并发子代理超过 4 个时默认直接展示前 3 个（对齐 Claude Code cLe = 3）。 */
export const AGENT_BATCH_VISIBLE_COUNT = 3;

/** 子代理结果原文：超过上限先截断显示，按钮展开全部。 */
function AgentOutput({ text }: { text: string }) {
  const { t } = useI18n();
  const [full, setFull] = useState(false);
  const truncated = !full && text.length > AGENT_RESULT_DISPLAY_LIMIT;
  return (
    <div
      data-slot="agent-output"
      className="relative mt-1.5 mb-2 max-h-[320px] min-w-0 max-w-full overflow-y-auto border-l border-border pl-3 font-sans text-sm leading-[1.65] text-foreground"
    >
      <MarkdownContent
        className="vc-chat-markdown"
        content={truncated ? text.slice(0, AGENT_RESULT_DISPLAY_LIMIT) : text}
      />
      {truncated && (
        <button
          type="button"
          data-slot="agent-output-more"
          className="mt-1 block cursor-pointer border-0 bg-transparent p-0 font-inherit text-primary"
          onClick={(event) => { event.stopPropagation(); setFull(true); }}
        >
          {t('Agent.ShowFullOutput', { count: text.length })}
        </button>
      )}
    </div>
  );
}

/** Agent/Task 工具调用是否以后台方式启动。 */
export function isBackgroundAgentCall(tool: Pick<ToolCall, 'input'>): boolean {
  return (tool.input as { run_in_background?: unknown } | undefined)?.run_in_background === true;
}

export function elapsedSeconds(run: AgentRunInfo, now: number): number {
  const t0 = run.startedAt ?? now;
  const t1 = run.status === 'running' ? now : (run.completedAt ?? now);
  return Math.max(0, Math.floor((t1 - t0) / 1000));
}

export function AgentCard({ run, tools }: { run: AgentRunInfo; tools: ToolCall[] }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [showAllTools, setShowAllTools] = useState(false);
  const [showOutput, setShowOutput] = useState(false);
  const [followUpDraft, setFollowUpDraft] = useState('');
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (run.status !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.status]);

  const running = run.status === 'running';
  const failed = run.status === 'failed';
  const dotStatus = running ? 'running' : failed ? 'failed' : 'done';
  const latestTool = tools.length > 0 ? tools[tools.length - 1] : undefined;
  const latestSummary = latestTool
    ? (toolLineSummary(latestTool) || latestTool.name)
    : (!running ? (failed ? t('Agent.AgentFailed') : t('Agent.AgentDone')) : '');

  const shownTools = showAllTools ? tools : tools.slice(-AGENT_PREVIEW_TOOL_COUNT);
  const hiddenToolCount = showAllTools ? 0 : Math.max(0, tools.length - shownTools.length);

  const sendFollowUp = () => {
    const message = followUpDraft.trim();
    if (!message) return;
    postMessage({ type: 'sendMessageToSubagent', to: run.id, message });
    setFollowUpDraft('');
  };

  const stopRun = () => {
    postMessage({ type: 'stopSubagent', taskId: run.id });
  };

  return (
    <div
      data-slot="agent-card"
      data-status={run.status}
      data-open={expanded ? 'true' : undefined}
      data-expanded={expanded ? 'true' : undefined}
      className="group/agent mb-1 min-w-0"
    >
      <div
        data-slot="agent-head"
        className="group/agent-head -ml-1.5 flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs select-none transition-colors duration-150 hover:bg-accent/60"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((prev) => !prev);
          }
        }}
      >
        <span
          data-slot="agent-dot"
          data-status={dotStatus}
          className="size-1.5 shrink-0 rounded-full bg-muted-foreground opacity-55 data-[status=done]:bg-success data-[status=done]:opacity-100 data-[status=failed]:bg-destructive data-[status=failed]:opacity-100 data-[status=running]:animate-pulse data-[status=running]:bg-primary data-[status=running]:opacity-100"
        />
        <span data-slot="agent-name" className="shrink-0 font-medium text-secondary-foreground">
          {run.subagentType ?? 'Agent'}
        </span>
        {run.source && (
          <span
            data-slot="agent-type"
            className="shrink-0 rounded-full border border-primary/35 px-1.5 font-mono text-2xs font-semibold text-primary"
          >
            {run.source}
          </span>
        )}
        {run.title && (
          <span
            data-slot="agent-desc"
            className={cn(
              'max-w-[52%] shrink-0 truncate',
              running ? 'text-foreground' : 'text-secondary-foreground',
            )}
            title={run.title}
          >
            {run.title}
          </span>
        )}
        {!expanded && latestSummary && (
          <span
            data-slot="agent-live-step"
            className="min-w-0 flex-1 truncate text-muted-foreground"
            title={latestSummary}
          >
            · {latestSummary}
          </span>
        )}
        {expanded && <span className="min-w-0 flex-1" />}
        {run.model && (
          <span data-slot="agent-model" className="shrink-0 font-mono text-2xs text-muted-foreground">
            {run.model}
          </span>
        )}
        {running && !expanded && (
          <button
            type="button"
            data-slot="agent-stop-inline"
            className="hidden shrink-0 cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0.5 text-2xs text-muted-foreground transition-colors group-hover/agent-head:inline-flex hover:bg-destructive-subtle hover:text-destructive"
            onClick={(e) => {
              e.stopPropagation();
              stopRun();
            }}
          >
            {t('TaskPop.Stop')}
          </button>
        )}
        <span
          data-slot="agent-status"
          className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
        >
          {tools.length} tools · {elapsedSeconds(run, now)}s
        </span>
        <span
          data-slot="agent-chev"
          data-open={expanded ? 'true' : undefined}
          className="shrink-0 text-[9px] text-muted-foreground opacity-0 transition-[opacity,transform] duration-150 ease-out-vc group-hover/agent-head:opacity-80 data-[open=true]:rotate-90 data-[open=true]:opacity-85"
        >
          ▸
        </span>
      </div>

      <div
        data-slot="agent-body"
        className="grid grid-rows-[0fr] overflow-hidden transition-[grid-template-rows] duration-200 ease-out-vc group-data-[open=true]/agent:mt-0.5 group-data-[open=true]/agent:mb-2 group-data-[open=true]/agent:grid-rows-[1fr]"
      >
        <div
          data-slot="agent-body-inner"
          className="ml-1 min-h-0 overflow-hidden border-l border-border pl-3 [&_[data-slot=tool]]:mb-0.5"
        >
          {expanded && hiddenToolCount > 0 && (
            <button
              type="button"
              data-slot="agent-more"
              className="mb-0.5 block cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0.5 font-sans text-xs text-muted-foreground hover:bg-accent/60 hover:text-secondary-foreground"
              onClick={() => setShowAllTools(true)}
            >
              {t('Agent.MoreToolCalls', { count: hiddenToolCount })}
            </button>
          )}
          {expanded && shownTools.map((tool) => (
            <ToolLine key={tool.id} tool={tool} defaultOpen={tool.open} />
          ))}
          {expanded && running && (
            <div
              data-slot="agent-inline-controls"
              className="mt-1.5 flex items-center gap-1.5 pr-1"
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="text"
                data-slot="agent-inline-input"
                className="min-w-0 flex-1 rounded-lg border border-border bg-secondary px-2 py-1 font-sans text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/65"
                placeholder={t('Agent.FollowUpInlinePlaceholder')}
                value={followUpDraft}
                onChange={(e) => setFollowUpDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    sendFollowUp();
                  }
                }}
              />
              <button
                type="button"
                data-slot="agent-inline-send"
                className="cursor-pointer rounded-lg border border-border bg-secondary px-2 py-1 font-sans text-xs text-secondary-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-45"
                disabled={!followUpDraft.trim()}
                onClick={sendFollowUp}
              >
                {t('TaskPop.Send')}
              </button>
              <button
                type="button"
                data-slot="agent-inline-subview"
                className="cursor-pointer rounded-lg border border-border bg-secondary px-2 py-1 font-sans text-xs text-secondary-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => openSubagentView(run.id)}
              >
                {t('Agent.InspectInSubView')}
              </button>
              <button
                type="button"
                data-slot="agent-inline-stop"
                className="cursor-pointer rounded-lg border border-border bg-secondary px-2 py-1 font-sans text-xs text-muted-foreground transition-colors hover:border-destructive/45 hover:bg-destructive-subtle hover:text-destructive"
                onClick={stopRun}
              >
                {t('TaskPop.Stop')}
              </button>
            </div>
          )}
          {!running && run.result != null && (
            <div data-slot="agent-result" className="py-0.5 font-sans text-xs text-muted-foreground">
              <div
                data-slot="agent-done"
                className="group/done flex cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 hover:bg-accent/50 hover:text-secondary-foreground"
                onClick={() => setShowOutput((prev) => !prev)}
              >
                <span>
                  ⎿ {failed ? t('Agent.AgentFailed') : t('Agent.AgentDone')} ({t('Agent.ToolCount', { count: tools.length })} · {elapsedSeconds(run, now)}s)
                </span>
                <span
                  data-slot="agent-done-toggle"
                  className="ml-auto text-2xs text-secondary-foreground opacity-80 group-hover/done:opacity-100"
                >
                  {showOutput ? t('Agent.HideOutput') : t('Agent.ShowOutput')}
                </span>
              </div>
              {showOutput && (
                <AgentOutput text={typeof run.result === 'string' ? run.result : JSON.stringify(run.result)} />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * 连续 ≥2 个前台子代理的并发聚合组：
 * 展示轻量汇总头；当数量 > 4 时默认展示前 3 行，剩余项收入可展开的 CSS Grid 容器中（保持 DOM 挂载顺序）。
 */
export function AgentsBatchGroup({
  items,
}: {
  items: Array<{ run: AgentRunInfo; tools: ToolCall[] }>;
}) {
  const { t } = useI18n();
  const [showOverflow, setShowOverflow] = useState(false);

  const runningCount = items.filter(({ run }) => run.status === 'running').length;
  const doneCount = items.length - runningCount;
  const types = new Set(items.map(({ run }) => run.subagentType || 'Agent'));
  const singleType = types.size === 1 ? [...types][0] : null;

  const headText = runningCount > 0
    ? (singleType
      ? t('Agent.BatchRunningTyped', { count: items.length, type: singleType })
      : t('Agent.BatchRunningMixed', { count: items.length }))
    : t('Agent.BatchAllDone', { count: items.length });

  const shouldFoldOverflow = items.length > AGENT_BATCH_VISIBLE_COUNT + 1 && !showOverflow;
  const visibleItems = items.length > AGENT_BATCH_VISIBLE_COUNT + 1
    ? items.slice(0, AGENT_BATCH_VISIBLE_COUNT)
    : items;
  const overflowItems = items.length > AGENT_BATCH_VISIBLE_COUNT + 1
    ? items.slice(AGENT_BATCH_VISIBLE_COUNT)
    : [];
  const overflowTools = overflowItems.reduce((sum, item) => sum + item.tools.length, 0);

  return (
    <div data-slot="agent-batch" className="my-1.5 flex flex-col">
      <div
        data-slot="agent-batch-head"
        className="mb-0.5 flex items-center gap-1.5 px-0.5 py-0.5 text-xs text-muted-foreground select-none"
      >
        <Sparkle className='text-primary size-3' />
        <span>{headText}</span>
        {runningCount > 0 && doneCount > 0 && (
          <span className="ml-auto font-mono text-2xs text-muted-foreground/75 tabular-nums">
            {t('Agent.BatchDoneSummary', { done: doneCount, running: runningCount })}
          </span>
        )}
      </div>

      {visibleItems.map(({ run, tools }) => (
        <AgentCard key={run.id} run={run} tools={tools} />
      ))}

      {overflowItems.length > 0 && (
        <>
          {shouldFoldOverflow && (
            <button
              type="button"
              data-slot="agent-batch-overflow"
              className="-ml-1.5 flex w-full cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-1.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
              onClick={() => setShowOverflow(true)}
            >
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  overflowItems.some((x) => x.run.status === 'running')
                    ? 'animate-pulse bg-primary'
                    : 'bg-success',
                )}
              />
              <span className="flex-1 truncate">
                {t('Agent.MoreAgentsOverflow', { count: overflowItems.length })}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {overflowTools} tools ▸
              </span>
            </button>
          )}
          <div
            data-slot="agent-batch-overflow-body"
            data-open={!shouldFoldOverflow ? 'true' : undefined}
            className="grid grid-rows-[0fr] overflow-hidden data-[open=true]:grid-rows-[1fr]"
          >
            <div className="min-h-0 overflow-hidden">
              {overflowItems.map(({ run, tools }) => (
                <AgentCard key={run.id} run={run} tools={tools} />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * 后台 agent 在消息流中的单行锚点：点击切入 100% 全幅子代理视图（SubagentSubView）。
 */
export function BackgroundAgentLine({
  tool,
  run,
  toolCount = 0,
}: {
  tool: ToolCall;
  run?: AgentRunInfo;
  toolCount?: number;
}) {
  const { t } = useI18n();
  const description = (tool.input as { description?: unknown } | undefined)?.description;
  const title = run?.title ?? (typeof description === 'string' ? description : '');
  const status = run?.status;
  const dot = status === 'running' ? 'running' : status === 'failed' ? 'failed' : status === 'completed' ? 'done' : 'idle';
  const label = status === 'running'
    ? t('Agent.BackgroundRunning')
    : status === 'failed'
      ? t('Agent.BackgroundFailed')
      : status === 'completed'
        ? t('Agent.BackgroundDone')
        : t('Agent.Backgrounded');

  const handleOpen = () => {
    openSubagentView(run?.id);
  };

  return (
    <div
      data-slot="agent-bg-line"
      data-status={dot}
      className="-ml-1.5 mb-1 flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs select-none transition-colors hover:bg-accent/60"
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpen();
        }
      }}
    >
      <span
        data-slot="agent-dot"
        data-status={dot}
        className="size-1.5 shrink-0 rounded-full bg-muted-foreground opacity-50 data-[status=done]:bg-success data-[status=done]:opacity-100 data-[status=failed]:bg-destructive data-[status=failed]:opacity-100 data-[status=running]:animate-pulse data-[status=running]:bg-primary data-[status=running]:opacity-100"
      />
      <span data-slot="agent-name" className="shrink-0 font-medium text-secondary-foreground">
        {run?.subagentType ?? 'Agent'}
      </span>
      <span data-slot="agent-desc" className="min-w-0 flex-1 truncate text-foreground">
        {title}
      </span>
      <span data-slot="agent-status" className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
        {toolCount > 0 ? `${toolCount} tools · ` : ''}{label} · {t('Agent.InspectInSubView')}
      </span>
    </div>
  );
}
