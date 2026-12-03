/**
 * EmptyCue —— 次级面板与抽屉的静默空状态（L3 视觉层级）。
 *
 * 设计原则：全幅主舞台（EmptyState）使用动态 AsciiOcean；侧栏、抽屉、台账等次级区域
 * 使用静止的海平线背鳍微标（swimming={false}）配简短说明，既延续海洋极客识别，又避免多处画布争抢注意力。
 * SVG 内部无文本节点，保证容器 `textContent` 与纯文案完全一致。
 */
import type { HTMLAttributes } from 'react';
import { cn } from '../lib/utils';
import { FinGlyph } from './thinking-indicator/FinGlyph';

export interface EmptyCueProps extends HTMLAttributes<HTMLDivElement> {
  'data-slot'?: string;
  glyphClassName?: string;
}

export function EmptyCue({
  children,
  className,
  glyphClassName,
  ...props
}: EmptyCueProps) {
  return (
    <div
      {...props}
      className={cn(
        'flex flex-col items-center justify-center gap-1.5 text-center text-muted-foreground',
        className,
      )}
    >
      <FinGlyph
        swimming={false}
        className={cn('text-muted-foreground/65', glyphClassName)}
      />
      <span>{children}</span>
    </div>
  );
}

export default EmptyCue;
