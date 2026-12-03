/** thinking 折叠块（.thinking）：可选 seconds/tokens 元信息；支持过程时间线内的紧凑单行摘要态 */
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import { ChevronRightIcon } from 'lucide-react';

const INLINE_PREVIEW_MAX_CHARS = 76;

export function ThinkingBlock({ text, isComplete, seconds, tokens, flat, inline }: {
  text: string;
  isComplete?: boolean;
  /** 思考耗时（秒，契约字段；后端未发则省略） */
  seconds?: number;
  /** 思考 token 数（契约字段；后端未发则省略） */
  tokens?: string;
  /** 聚合折叠块内平铺展示：正体次级文本，不再嵌套二次折叠开关 */
  flat?: boolean;
  /** 过程段单层时间线内的紧凑行：首行微摘要直出，多行长推理按需点击展开 */
  inline?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // 展开且内容溢出时挂 data-scrollable（底部渐隐）；等 max-height 过渡（0.24s）完成再判定
  useEffect(() => {
    if (flat || inline) return;
    const root = rootRef.current;
    const content = contentRef.current;
    if (!root || !content) return;
    if (!open) {
      delete root.dataset.scrollable;
      return;
    }
    const timer = setTimeout(() => {
      if (content.scrollHeight > content.clientHeight) root.dataset.scrollable = 'true';
      else delete root.dataset.scrollable;
    }, 260);
    return () => clearTimeout(timer);
  }, [open, flat, inline]);

  const label = isComplete
    ? (seconds != null ? t('Agent.ThoughtFor', seconds) : t('Agent.Thought'))
    : t('Agent.Thinking');

  if (inline) {
    const trimmed = text.trim();
    if (!trimmed && isComplete) return null;
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const firstLine = lines[0] ?? '';
    const hasMore = lines.length > 1 || firstLine.length > INLINE_PREVIEW_MAX_CHARS;
    const preview = firstLine.length > INLINE_PREVIEW_MAX_CHARS
      ? `${firstLine.slice(0, INLINE_PREVIEW_MAX_CHARS)}…`
      : firstLine;

    if (!hasMore) {
      return (
        <div
          data-slot="thinking"
          data-inline="true"
          className="-ml-1.5 flex max-w-full items-center gap-1.5 px-1.5 py-0.5 text-xs text-muted-foreground/80"
        >
          <span className="shrink-0">{label}</span>
          {preview && (
            <span className="min-w-0 truncate text-muted-foreground">
              · {preview}
            </span>
          )}
        </div>
      );
    }

    return (
      <div
        data-slot="thinking"
        data-inline="true"
        data-open={open ? 'true' : undefined}
        className="group/thinking mb-0.5"
      >
        <button
          type="button"
          data-slot="thinking-inline-trigger"
          aria-expanded={open}
          className="-ml-1.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-lg border-0 bg-transparent px-1.5 py-0.5 text-left text-xs text-muted-foreground/85 select-none transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:outline-none"
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className="shrink-0">{label}</span>
          {preview && (
            <span className="min-w-0 truncate text-muted-foreground">
              · {preview}
            </span>
          )}
          <span
            aria-hidden="true"
            className="ml-0.5 flex size-3.5 shrink-0 items-center justify-center opacity-65 transition-transform duration-150 group-data-[open=true]/thinking:rotate-90"
          >
            <ChevronRightIcon size={12} />
          </span>
        </button>
        {open && (
          <div
            data-slot="thinking-content-inner"
            className="mt-1 mb-1.5 ml-[7px] border-l border-dashed border-border pl-3 text-xs leading-[1.6] whitespace-pre-wrap text-muted-foreground"
          >
            {trimmed}
          </div>
        )}
      </div>
    );
  }

  if (flat) {
    if (!text.trim()) return null;
    return (
      <div
        data-slot="thinking"
        data-flat="true"
        className="mb-2.5 text-sm leading-[1.65] whitespace-pre-wrap text-secondary-foreground"
      >
        {text}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-slot="thinking"
      data-open={open ? 'true' : undefined}
      className="group/thinking mb-1.5"
    >
      <div
        data-slot="thinking-toggle"
        className="-ml-1.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-lg px-1.5 py-0.5 text-xs text-muted-foreground select-none transition-colors duration-150 hover:bg-accent/60 hover:text-secondary-foreground"
        onClick={() => setOpen(!open)}
      >
        <span>{label}</span>
        {tokens != null && (
          <span data-slot="thinking-token-count" className="font-mono text-2xs opacity-80">
            {t('Agent.TokenCount', tokens)}
          </span>
        )}
        <span
          data-slot="thinking-chev"
          className="flex size-3.5 shrink-0 items-center justify-center opacity-65 transition-transform duration-150 ease-out-vc group-data-[open=true]/thinking:rotate-90"
        >
          <ChevronRightIcon size={12} />
        </span>
      </div>
      <div
        ref={contentRef}
        data-slot="thinking-content"
        className="max-h-0 overflow-hidden transition-[max-height] duration-240 ease-out-vc group-data-[open=true]/thinking:max-h-[320px] group-data-[open=true]/thinking:overflow-y-auto group-data-[scrollable]/thinking:[mask-image:linear-gradient(to_bottom,#000_72%,transparent)] group-data-[scrollable]/thinking:[-webkit-mask-image:linear-gradient(to_bottom,#000_72%,transparent)]"
      >
        <div
          data-slot="thinking-content-inner"
          className="mt-1 ml-[7px] border-l border-border pl-4 text-sm leading-[1.65] whitespace-pre-wrap text-secondary-foreground"
        >
          {text}
        </div>
      </div>
    </div>
  );
}
