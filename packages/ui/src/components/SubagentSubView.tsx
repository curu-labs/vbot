/**
 * SubagentSubView —— Codex 式 100% 全幅子代理与自定义 Agents 页面（← 返回主对话）。
 *
 * 彻底替代旧版 280px 悬浮气泡 TaskPop 与半截右侧抽屉：
 * - 无半透明黑幕、无左侧残字切条、无卡片套卡片；
 * - 顶栏提供「← 返回主对话」与「停止该代理」，多后台子代理以横向胶囊切换；
 * - 主体复用与主消息流一致的无框 ToolLine + MarkdownContent 阅读流；
 * - 底部提供同款圆角输入栏向当前选中子代理投递补充指令。
 */
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store/useStore';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { MarkdownContent } from './MarkdownContent';
import { ErrorLine } from './ResultLine';
import { ToolLine, elapsedSeconds } from '../chat/tool';
import { filterBackgroundSubagentRuns } from '../utils/subagentView';
import type { ToolCall } from '../types';
import { ArrowUp } from 'lucide-react';

export interface SubagentSubViewProps {
  selectedRunId: string | null;
  onSelectRun: (runId: string | null) => void;
  onBack: () => void;
  childToolCalls: Map<string, ToolCall[]>;
}

const EMPTY_TOOLS: ToolCall[] = [];

export function SubagentSubView({
  selectedRunId,
  onSelectRun,
  onBack,
  childToolCalls,
}: SubagentSubViewProps) {
  const { t } = useI18n();
  const subagentRuns = useStore((s) => s.subagentRuns);
  const messages = useStore((s) => s.messages);
  const isLoading = useStore((s) => s.isLoading);
  const agentDefinitions = useStore((s) => s.agentDefinitions);
  const [draft, setDraft] = useState('');
  const [now, setNow] = useState(Date.now());
  const [activeMode, setActiveMode] = useState<'runs' | 'defs'>('runs');

  useEffect(() => {
    postMessage({ type: 'getAgentDefinitions' });
  }, []);

  const backgroundRuns = useMemo(
    () => filterBackgroundSubagentRuns(subagentRuns, messages, isLoading),
    [subagentRuns, messages, isLoading],
  );

  // 展示当前全部子代理（同时兼容前台并发子代理与后台异步子代理）
  const displayRuns = subagentRuns;

  const hasAnyRuns = displayRuns.length > 0;
  const allBackground = hasAnyRuns && backgroundRuns.length === displayRuns.length;
  const effectiveMode = !hasAnyRuns && agentDefinitions.length > 0 ? 'defs' : activeMode;

  const currentRun = useMemo(() => {
    if (displayRuns.length === 0) return undefined;
    if (selectedRunId) {
      const hit = displayRuns.find((r) => r.id === selectedRunId);
      if (hit) return hit;
    }
    return displayRuns.find((r) => r.status === 'running') ?? displayRuns[displayRuns.length - 1];
  }, [displayRuns, selectedRunId]);

  const hasRunning = displayRuns.some((r) => r.status === 'running');
  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasRunning]);

  const currentTools = currentRun ? (childToolCalls.get(currentRun.id) ?? EMPTY_TOOLS) : EMPTY_TOOLS;
  const currentPrompt = typeof (currentRun?.input as { prompt?: unknown } | undefined)?.prompt === 'string'
    ? ((currentRun?.input as { prompt: string }).prompt)
    : '';

  const handleSend = () => {
    const message = draft.trim();
    if (!message || !currentRun) return;
    postMessage({ type: 'sendMessageToSubagent', to: currentRun.id, message });
    setDraft('');
  };

  const handleStop = () => {
    if (!currentRun) return;
    postMessage({ type: 'stopSubagent', taskId: currentRun.id });
  };

  return (
    <div
      data-slot="subagent-subview"
      className="flex h-full w-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
    >
      {/* Top Breadcrumb Bar (Codex-style `← 返回主对话`) */}
      <div
        data-slot="subagent-subview-header"
        className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3"
      >
        <button
          type="button"
          data-slot="subagent-back-btn"
          className="-ml-1.5 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 py-1 font-sans text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          onClick={onBack}
        >
          <span aria-hidden="true">←</span>
          <span>{t('TaskPop.BackToMainChat')}</span>
        </button>
        <span className="text-xs text-muted-foreground/50 select-none">/</span>
        <div className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {hasAnyRuns
            ? allBackground
              ? t('TaskPop.BackgroundSubagentsTitle', { count: displayRuns.length })
              : hasRunning
                ? t('TaskPop.ActiveSubagentsTitle', { count: displayRuns.length })
                : t('TaskPop.SubagentsTitle', { count: displayRuns.length })
            : t('TaskPop.Agents')}
        </div>
        {effectiveMode === 'runs' && currentRun?.status === 'running' && (
          <button
            type="button"
            data-slot="subagent-stop-btn"
            className="shrink-0 cursor-pointer rounded-lg border border-border bg-secondary px-2.5 py-1 font-sans text-xs text-muted-foreground transition-colors hover:border-destructive/45 hover:bg-destructive-subtle hover:text-destructive"
            onClick={handleStop}
          >
            {t('TaskPop.StopThisAgent')}
          </button>
        )}
      </div>

      {/* Horizontal Pill Switcher (Multiple Runs + Optional Custom Agent Definitions) */}
      {(displayRuns.length > 1 || (hasAnyRuns && agentDefinitions.length > 0)) && (
        <div
          data-slot="subagent-subview-pills"
          className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-4 pt-2.5 pb-1 [scrollbar-width:none]"
        >
          {displayRuns.map((run) => {
            const isSelected = effectiveMode === 'runs' && currentRun?.id === run.id;
            const dotClass =
              run.status === 'running'
                ? 'bg-primary animate-pulse'
                : run.status === 'failed'
                  ? 'bg-destructive'
                  : 'bg-success';
            return (
              <button
                key={run.id}
                type="button"
                data-slot="subagent-pill"
                data-active={isSelected ? 'true' : undefined}
                className={cn(
                  'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 font-sans text-xs whitespace-nowrap transition-colors',
                  isSelected
                    ? 'border-border bg-secondary font-medium text-foreground'
                    : 'border-border bg-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                )}
                onClick={() => {
                  setActiveMode('runs');
                  onSelectRun(run.id);
                }}
              >
                <span className={cn('size-1.5 shrink-0 rounded-full', dotClass)} />
                <span className="max-w-[200px] truncate">{run.title || run.subagentType || run.id}</span>
              </button>
            );
          })}
          {agentDefinitions.length > 0 && (
            <button
              type="button"
              data-slot="subagent-defs-pill"
              data-active={effectiveMode === 'defs' ? 'true' : undefined}
              className={cn(
                'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 font-sans text-xs whitespace-nowrap transition-colors',
                effectiveMode === 'defs'
                  ? 'border-border bg-secondary font-medium text-foreground'
                  : 'border-border bg-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
              onClick={() => setActiveMode('defs')}
            >
              <span>{t('TaskPop.CustomAgentsTab', { count: agentDefinitions.length })}</span>
            </button>
          )}
        </div>
      )}

      {/* Main Borderless Reading Stream */}
      <div
        data-slot="subagent-subview-body"
        className="flex-1 min-h-0 overflow-y-auto px-4 py-3 [scrollbar-width:thin]"
      >
        {effectiveMode === 'runs' && currentRun ? (
          <div className="mx-auto flex w-full max-w-[820px] flex-col">
            <div
              data-slot="subagent-prompt-box"
              className="mb-3 rounded-xl border border-border bg-secondary px-3 py-2 text-xs leading-[1.55]"
            >
              <div className="flex items-center gap-2 font-mono text-2xs text-muted-foreground tabular-nums">
                <span>{currentRun.subagentType ?? 'Agent'}</span>
                <span>·</span>
                <span>
                  {currentRun.status === 'running'
                    ? t('Agent.BackgroundRunning')
                    : currentRun.status === 'failed'
                      ? t('Agent.AgentFailed')
                      : t('Agent.AgentDone')}
                </span>
                <span>·</span>
                <span>{currentTools.length} tools</span>
                <span>·</span>
                <span>{elapsedSeconds(currentRun, now)}s</span>
              </div>
              <div className="mt-1 font-medium text-foreground">
                {currentRun.title}
              </div>
              {currentPrompt && currentPrompt !== currentRun.title && (
                <div className="mt-1 line-clamp-3 whitespace-pre-wrap text-secondary-foreground">
                  {currentPrompt}
                </div>
              )}
            </div>

            {currentTools.map((tool) => (
              <ToolLine key={tool.id} tool={tool} defaultOpen={tool.open} />
            ))}

            {currentRun.error && (
              <ErrorLine error={{ code: 'UNKNOWN_ERROR', message: currentRun.error, recoverable: true }} />
            )}

            {currentRun.result != null && (
              <div data-slot="subagent-final-output" className="mt-2">
                <MarkdownContent
                  className="vc-chat-markdown"
                  content={typeof currentRun.result === 'string' ? currentRun.result : JSON.stringify(currentRun.result, null, 2)}
                  isComplete
                />
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-[820px] flex-col gap-2">
            {agentDefinitions.length === 0 ? (
              <div data-slot="task-empty" className="py-8 text-center text-xs text-muted-foreground">
                {t('TaskPop.NoAgents')}
              </div>
            ) : (
              agentDefinitions.map((def) => (
                <div
                  key={def.agentType}
                  data-slot="agent-def-row"
                  className="rounded-xl border border-border bg-secondary px-3 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="size-1.5 shrink-0 rounded-full bg-success" />
                    <span className="font-medium text-foreground">{def.name ?? def.agentType}</span>
                    {def.model && (
                      <span className="ml-auto rounded-md border border-border px-1.5 py-px font-mono text-2xs text-muted-foreground">
                        {def.model}
                      </span>
                    )}
                  </div>
                  {def.description && (
                    <div className="mt-1 pl-3.5 text-secondary-foreground">{def.description}</div>
                  )}
                  {def.tools && def.tools.length > 0 && (
                    <div className="mt-1 pl-3.5 font-mono text-2xs text-muted-foreground">
                      {def.tools.join(', ')}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Bottom Follow-Up Composer for Active Background Subagent */}
      {effectiveMode === 'runs' && currentRun?.status === 'running' && (
        <div
          data-slot="subagent-subview-composer"
          className="mx-auto w-full max-w-[844px] shrink-0 px-3 pt-1 pb-3"
        >
          <div className="rounded-[20px] border border-border bg-secondary p-1">
            <div className="rounded-[16px] bg-muted px-3 pt-2.5 pb-2">
              <input
                type="text"
                data-slot="subagent-followup-input"
                className="w-full border-0 bg-transparent font-sans text-sm text-foreground outline-none placeholder:text-muted-foreground"
                placeholder={t('TaskPop.FollowUpPlaceholder')}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSend();
                  }
                }}
              />
              <div className="mt-2 flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {t('TaskPop.DeliverToSubagentHint', { name: currentRun.title || currentRun.subagentType || 'Agent' })}
                </span>
                <button
                  type="button"
                  data-slot="subagent-followup-send"
                  className={cn(
                    'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 transition-colors [&_svg]:size-3',
                    draft.trim()
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-accent text-muted-foreground opacity-55',
                  )}
                  disabled={!draft.trim()}
                  onClick={handleSend}
                >
                  <ArrowUp size={12} />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
