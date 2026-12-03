/**
 * TodoWidget —— 融合于 Composer 顶栏状态行的轻量实时待办触发器 + 向上悬浮 Popover 清单。
 *
 * 设计要点：
 * 1. 零外部悬浮黑框、0px 新增高度：
 *    - 运行态（`variant="working"`）：融合在 `WorkingIndicator` 内，直接以 `activeForm`（回退 `title`）播报当前步骤 + 迷你进度胶囊 `done/total`；
 *    - 空闲半途态（`variant="idle"`）：在工作区顶栏右侧安静展示 `待办 done/total` 迷你胶囊；
 *    - 与下方 Composer 内嵌的「用户待发消息队列」彻底物理/语义解耦，同屏零冲突；
 * 2. 点击触发器向上弹出毛玻璃 Popover（不推挤任何布局高度），三态视觉清晰解耦：
 *    - 已完成：柔和绿勾 + 弱化删除线文字；
 *    - 进行中：唯一主色脉冲环 + 高亮强调文字；
 *    - 未开始：弱灰空心圆 + 次级文字；
 * 3. 全部完成后自动收起并卸载，不残留僵尸 `4/4` 横条。
 */
import { memo, useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { Circle, CircleCheck, CircleDotDashed, SquareX, type LucideIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface TodoItem {
  id: string;
  title: string;
  status: string;
  activeForm?: string;
}

const ITEM_ICON: Record<string, LucideIcon> = {
  pending: Circle,
  in_progress: CircleDotDashed,
  completed: CircleCheck,
  failed: SquareX,
  cancelled: SquareX,
};

const STATUS_KEY: Record<string, string> = {
  in_progress: 'doing',
  completed: 'done',
  failed: 'failed',
  cancelled: 'failed',
};

export function hasActiveTodos(tasks: TodoItem[]): boolean {
  return tasks.length > 0 && tasks.some((t) => t.status !== 'completed');
}

export const TodoWidget = memo(function TodoWidget({
  tasks,
  variant = 'working',
}: {
  tasks: TodoItem[];
  variant?: 'working' | 'idle';
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const allCompleted = tasks.length > 0 && tasks.every((task) => task.status === 'completed');

  useEffect(() => {
    if (allCompleted || tasks.length === 0) setOpen(false);
  }, [allCompleted, tasks.length]);

  if (tasks.length === 0 || allCompleted) return null;

  const total = tasks.length;
  const done = tasks.filter((item) => item.status === 'completed').length;
  const pct = Math.round((done / total) * 100);
  const currentTask =
    tasks.find((item) => item.status === 'in_progress') ??
    tasks.find((item) => item.status === 'pending') ??
    tasks[tasks.length - 1]!;
  const stepLabel =
    currentTask.status === 'in_progress' && currentTask.activeForm
      ? currentTask.activeForm
      : currentTask.title;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        id="todo-head"
        data-slot="todo-head"
        data-variant={variant}
        aria-label={`${t('V2.Todo.ProgressTitle')}: ${done}/${total}`}
        title={t('V2.Todo.InspectHint')}
        className={cn(
          'group/todo inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-1.5 py-0.5 text-left font-sans text-xs text-secondary-foreground outline-none transition-colors duration-150 select-none hover:bg-accent/75 hover:text-foreground data-[popup-open]:bg-accent/75 data-[popup-open]:text-foreground focus-visible:ring-1 focus-visible:ring-ring/45',
          variant === 'working' ? '-ml-1 max-w-full flex-initial' : 'ml-auto shrink-0',
        )}
      >
        {variant === 'working' && (
          <span
            data-slot="todo-active-label"
            className="min-w-0 truncate font-medium text-secondary-foreground transition-colors group-hover/todo:text-foreground"
          >
            {stepLabel}
          </span>
        )}
        <span
          data-slot="todo-pill"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted px-1.5 py-px font-mono text-2xs font-medium text-secondary-foreground tabular-nums"
        >
          <span
            aria-hidden="true"
            className="h-[3px] w-[22px] shrink-0 overflow-hidden rounded-full bg-foreground/14"
          >
            <span
              className="block h-full rounded-full bg-success transition-[width] duration-200"
              style={{ width: `${pct}%` }}
            />
          </span>
          <span id="todo-count" data-slot="todo-count">
            {variant === 'idle' ? `${t('V2.Todo.Todos')} ${done}/${total}` : `${done}/${total}`}
          </span>
        </span>
      </PopoverTrigger>

      <PopoverContent
        id="todo-widget"
        data-slot="todo-widget"
        data-open={open ? 'true' : undefined}
        className="w-[min(340px,calc(100vw-24px))] overflow-hidden rounded-2xl border border-border bg-popover p-0 text-popover-foreground shadow-pop backdrop-blur-[24px] backdrop-saturate-140"
        side="top"
        align={variant === 'idle' ? 'end' : 'start'}
        sideOffset={8}
      >
        <div
          data-slot="todo-pop-header"
          className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-2 text-xs"
        >
          <span className="font-semibold text-foreground">
            {t('V2.Todo.ProgressTitle')}
          </span>
          <span className="inline-flex items-center gap-2 font-mono text-xs text-muted-foreground tabular-nums">
            <span
              aria-hidden="true"
              className="h-1 w-12 overflow-hidden rounded-full bg-foreground/12"
            >
              <span
                className="block h-full rounded-full bg-success transition-[width] duration-200"
                style={{ width: `${pct}%` }}
              />
            </span>
            <span>{done}/{total}</span>
          </span>
        </div>

        <div
          id="todo-body"
          data-slot="todo-body"
          className="max-h-[184px] overflow-y-auto px-3 py-2 [scrollbar-width:thin]"
        >
          <div id="todo-widget-list" data-slot="todo-list" className="m-0 flex flex-col gap-1">
            {tasks.map((task) => {
              const statusKey = STATUS_KEY[task.status] ?? 'pending';
              const StatusIcon = ITEM_ICON[task.status] ?? Circle;
              return (
                <div
                  key={task.id}
                  data-slot="todo-item"
                  data-status={statusKey}
                  className="flex items-start gap-2 py-0.5 text-sm leading-[1.45]"
                >
                  <span
                    data-slot="todo-item-box"
                    className={cn(
                      'mt-[2px] inline-flex shrink-0 [&_svg]:size-[13.5px]',
                      statusKey === 'done' && 'text-success',
                      statusKey === 'doing' && 'animate-pulse text-primary',
                      statusKey === 'pending' && 'text-muted-foreground/60',
                      statusKey === 'failed' && 'text-destructive/85',
                    )}
                  >
                    <StatusIcon size={14} aria-hidden="true" />
                  </span>
                  <span
                    data-slot="todo-item-label"
                    className={cn(
                      'min-w-0 flex-1 break-words',
                      statusKey === 'done' &&
                        'text-muted-foreground line-through decoration-muted-foreground/45',
                      statusKey === 'doing' && 'font-medium text-foreground',
                      (statusKey === 'pending' || statusKey === 'failed') && 'text-muted-foreground',
                    )}
                  >
                    {task.title}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
});
