/**
 * TaskPop —— Composer 底栏内联运行中子代理指示胶囊（0 纵向高度堆叠，无悬浮遮罩气泡）。
 *
 * 架构职责收敛（对齐 subagent-stream-polish-preview.html v3）：
 * - `store.tasks`（TodoWrite 待办清单）归唯一组件 `TodoWidget` 渲染，绝不混入此处；
 * - 只要存在任意运行中的子代理（`subagentRuns` 中 `status === 'running'`，涵盖前台并发 Explore/Agent 与后台代理），
 *   即在 Composer 底栏模型选择器左侧显示克制安静的中性脉冲胶囊（纯后台显示 `● N 后台`，其余显示 `● N 代理`）；
 * - 点击胶囊或通过 `/agents` 触发 `open=true` 时，派发 `vcoder:open-subagent-view` 切入 100% 全幅无框子代理视图。
 */
import { useEffect, useMemo } from 'react';
import { useStore } from '../store/useStore';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { filterBackgroundSubagentRuns, openSubagentView } from '../utils/subagentView';

interface TaskPopProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function TaskPop({ open, onOpenChange }: TaskPopProps) {
  const { t } = useI18n();
  const subagentRuns = useStore((s) => s.subagentRuns);
  const messages = useStore((s) => s.messages);
  const isLoading = useStore((s) => s.isLoading);

  const runningRuns = useMemo(
    () => subagentRuns.filter((run) => run.status === 'running'),
    [subagentRuns],
  );

  const runningBgRuns = useMemo(
    () =>
      filterBackgroundSubagentRuns(subagentRuns, messages, isLoading).filter(
        (run) => run.status === 'running',
      ),
    [subagentRuns, messages, isLoading],
  );

  const runningCount = runningRuns.length;
  const allBackground = runningCount > 0 && runningBgRuns.length === runningCount;
  const chipLabel = allBackground
    ? t('TaskPop.BgFootChip', { count: runningCount })
    : t('TaskPop.RunningFootChip', { count: runningCount });
  const ariaTitle = allBackground ? t('TaskPop.BackgroundTasks') : t('TaskPop.RunningAgents');

  // 当 `/agents` 或外部事件将 open 置为 true 时，立即路由到 100% 全幅子视图并复位局部开关，永不弹出悬浮遮挡框
  useEffect(() => {
    if (!open) return;
    openSubagentView(runningRuns[0]?.id);
    onOpenChange(false);
  }, [open, onOpenChange, runningRuns]);

  return (
    <button
      type="button"
      id="tasks-pill"
      data-slot="popover-trigger"
      data-visible={runningCount > 0 ? 'true' : undefined}
      data-active={runningCount > 0 ? 'true' : undefined}
      aria-expanded="false"
      aria-label={`${ariaTitle}: ${runningCount}`}
      title={ariaTitle}
      className={cn(
        'relative shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border-0 bg-transparent px-2 py-1.5 font-sans text-sm text-secondary-foreground outline-none transition-all duration-150 hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground @max-[380px]:gap-1 @max-[380px]:px-1.5 @max-[320px]:px-[5px]',
        runningCount > 0 ? 'flex' : 'hidden',
      )}
      onClick={() => openSubagentView(runningRuns[0]?.id)}
    >
      <span
        data-slot="tasks-pill-icon"
        className="size-[7px] shrink-0 animate-pulse rounded-full bg-primary"
      />
      <span id="tasks-pill-n" data-slot="tasks-pill-count" className="whitespace-nowrap tabular-nums">
        {chipLabel}
      </span>
    </button>
  );
}
