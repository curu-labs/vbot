/**
 * PlanCard —— Plan 审批富卡（[data-slot="plan-card"]）。
 *
 * - 头部带：与权限卡同一 h-8 点阵带；图标 + 标题 + meta（优先消费契约原文 planMeta，回退步骤计算）+ 编辑器打开 + 展开/收起
 * - 内嵌壳：正文：MarkdownContent 渲染 plan markdown（长计划限高内滚）
 * - 脚注：可选反馈输入（非空时 Accept 走 answerQuestion 通道，把反馈作为
 *   reason 回传）+ Accept / No, keep planning（走 confirmTool）
 * - 决议后的归档摘要行由 AssistantMessage 按 ExitPlanMode 工具调用渲染
 */
import { useMemo, useState } from 'react';
import type { PendingApproval } from '../types';
import { useStore } from '../store/useStore';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { postMessage } from '../bridge';
import { MarkdownContent } from '../components/MarkdownContent';
import { ChevronRight, FileIcon, SquareChartGantt } from 'lucide-react';

/** 头部带图标按钮：24px 方形，与队列槽行内按钮同尺寸。 */
const PLAN_HEAD_BTN_CLASS =
  'inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-muted-foreground outline-hidden transition-colors duration-150 ease-out-vc hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5';

/** 脚注动作按钮。 */
const PLAN_BTN_CLASS =
  'shrink-0 cursor-pointer rounded-xl border border-border bg-muted px-3 py-1.5 font-sans text-sm font-medium text-foreground outline-hidden transition-colors duration-150 ease-out-vc hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring';

function stepCount(markdown: string): number {
  const lines = markdown.split('\n');
  let steps = 0;
  for (const line of lines) {
    const t = line.trim();
    if (/^\d+[.、．]/.test(t) || /^[-*]\s+/.test(t)) steps++;
  }
  return steps;
}

export function PlanCard({ approval }: { approval: PendingApproval }) {
  const { t } = useI18n();
  const confirmTool = useStore((s) => s.confirmTool);
  const answerQuestion = useStore((s) => s.answerQuestion);
  const messages = useStore((s) => s.messages);
  const [expanded, setExpanded] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);

  // 计划正文：优先取消息里该 toolCall 的 confirmationData.planSummary
  // （runtime 在 permission_request 时把 plan markdown 放进 details），
  // 回退到 approval.summary。
  // 两项都来自同一个 toolCall：按 messages 引用缓存，避免每次渲染全量扫描
  const { markdown, planMeta } = useMemo(() => {
    let planSummary: string | undefined;
    let meta: string | undefined;
    for (const msg of messages) {
      const tc = msg.toolCalls?.find((c) => c.id === approval.toolCallId);
      const data = tc?.confirmationData as { planSummary?: string; planMeta?: string } | undefined;
      if (!planSummary && data?.planSummary) planSummary = data.planSummary;
      if (!meta && data?.planMeta) meta = data.planMeta;
      if (planSummary && meta) break;
    }
    return {
      markdown: planSummary || approval.summary || approval.command || '',
      planMeta: meta,
    };
  }, [messages, approval.toolCallId, approval.summary, approval.command]);
  const steps = stepCount(markdown);
  const metaLabel = planMeta ?? (steps > 0 ? t('PermissionCard.PlanSteps', steps) : '');

  const accept = () => {
    const trimmed = feedback.trim();
    if (trimmed) {
      // 反馈非空：走 answerQuestion 通道（reason=反馈，即 approve + 说明）
      answerQuestion(approval.toolCallId, trimmed, approval.sessionId);
    } else {
      confirmTool(approval.toolCallId, true, undefined, approval.sessionId);
    }
  };

  const keepPlanning = () => {
    confirmTool(approval.toolCallId, false, undefined, approval.sessionId);
  };

  return (
    <div
      data-slot="plan-card"
      data-expanded={expanded ? 'true' : undefined}
      className="mx-3 mb-3 overflow-hidden rounded-3xl border border-border bg-secondary shadow-card animate-rise-in data-[flash]:animate-vc-flash motion-reduce:animate-none"
    >
      {/* 头部带：与权限卡、composer-workspace 同高同点阵；右侧 meta 弱化，操作按钮 size-6 */}
      <div
        data-slot="plan-head"
        className="flex h-8 min-w-0 items-center gap-2.5 pr-2 pl-4 text-xs font-medium text-muted-foreground dot-grid"
      >
        <span data-slot="plan-icon" className="flex shrink-0 text-primary [&_svg]:size-3.5">
          <SquareChartGantt aria-hidden="true" />
        </span>
        <span className="shrink-0 whitespace-nowrap">{t('PermissionCard.PlanTitle')}</span>
        {metaLabel && (
          <span
            data-slot="plan-meta"
            className="ml-auto min-w-0 truncate font-mono text-xs font-normal text-muted-foreground"
            title={metaLabel}
          >
            {metaLabel}
          </span>
        )}
        <button
          type="button"
          data-slot="plan-open"
          className={cn(PLAN_HEAD_BTN_CLASS, !metaLabel && 'ml-auto')}
          title={t('Agent.OpenInEditor')}
          aria-label={t('Agent.OpenInEditor')}
          onClick={() => { if (markdown) postMessage({ type: 'openPlanDoc', content: markdown }); }}
        >
          <FileIcon aria-hidden="true" />
        </button>
        <button
          type="button"
          data-slot="plan-expand"
          aria-expanded={expanded}
          className={cn(PLAN_HEAD_BTN_CLASS, '[&_svg]:transition-transform [&_svg]:duration-200 [&_svg]:ease-out-vc', expanded && '[&_svg]:rotate-90')}
          title={expanded ? t('Common.Collapse') : t('Common.Expand')}
          aria-label={expanded ? t('Common.Collapse') : t('Common.Expand')}
          onClick={() => setExpanded((v) => !v)}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>

      {/* 内嵌壳：外 24px − 内缩 8px = 内 16px，同心圆角 */}
      <div
        data-slot="plan-shell"
        className="mx-2 mb-2 overflow-hidden rounded-2xl border border-border bg-background"
      >
        <div
          data-slot="plan-body"
          className={cn(
            'overflow-y-auto px-3 py-2.5 text-sm leading-relaxed text-secondary-foreground',
            !expanded && 'max-h-45',
          )}
        >
          {markdown ? (
            <MarkdownContent content={markdown} />
          ) : (
            <div data-slot="plan-empty" className="text-muted-foreground">
              {t('PermissionCard.PlanEmpty')}
            </div>
          )}
        </div>
        <div
          data-slot="plan-foot"
          className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-2"
        >
          <span data-slot="plan-question" className="mr-auto min-w-0 text-sm text-secondary-foreground">
            {t('PermissionCard.PlanQuestion')}
          </span>
          <button
            type="button"
            data-slot="plan-feedback-toggle"
            data-act="feedback"
            className={PLAN_BTN_CLASS}
            onClick={() => setShowFeedback((v) => !v)}
            title={t('PermissionCard.PlanFeedbackToggle')}
          >
            {t('PermissionCard.PlanFeedbackToggle')}
          </button>
          <button
            type="button"
            data-slot="plan-keep"
            data-act="keep"
            className={PLAN_BTN_CLASS}
            onClick={keepPlanning}
          >
            {t('PermissionCard.PlanKeepPlanning')}
          </button>
          <button
            type="button"
            data-slot="plan-accept"
            data-act="accept"
            className={cn(PLAN_BTN_CLASS, 'border-transparent bg-primary text-primary-foreground hover:bg-primary hover:brightness-110')}
            onClick={accept}
          >
            {t('PermissionCard.PlanAccept')}
          </button>
        </div>
        {showFeedback && (
          <div data-slot="plan-feedback" className="px-3 pb-3">
            <textarea
              data-slot="plan-feedback-input"
              className="box-border w-full resize-y rounded-xl border border-border bg-secondary px-2.5 py-2 font-sans text-sm text-foreground outline-hidden focus:border-ring"
              rows={2}
              placeholder={t('PermissionCard.PlanFeedbackPlaceholder')}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
