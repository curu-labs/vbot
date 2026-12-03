/**
 * 吸顶用户消息（StickyUserMessage）。
 * 当前阅读轮次的用户消息原件滚出视口顶部后，在消息流顶部以浮层显示其文本；
 * 原件可见时隐藏。长文本截断为 2 行，点击跳回原消息。
 * 浮层不参与列表布局，不影响滚动锚点与历史分页。
 */
import { memo, useCallback, useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { ChatMessage } from '../../types';
import { useI18n } from '../../i18n/I18nProvider';
import { useStore } from '../../store/useStore';
import { cn } from 'cn';
import { Message, MessageContent } from '../../components/message';
import { Bubble, BubbleContent } from '../../components/bubble';

interface StickyUserMessageProps {
  /** 消息流容器，用于查找 viewport 与原消息节点 */
  containerRef: RefObject<HTMLElement | null>;
  message: ChatMessage | undefined;
  onSelect: (id: string) => void;
}

/** 原件底部越过 viewport 顶部这么多像素后才显示，避免边缘抖动 */
const REVEAL_OFFSET_PX = 8;

function StickyUserMessageImpl({ containerRef, message, onSelect }: StickyUserMessageProps) {
  const { t } = useI18n();
  const messageId = message?.id;
  // 记录判定结果所属的消息 id：轮次切换后旧结果立即失效，不会先套用到新消息上
  const [pastId, setPastId] = useState<string | null>(null);
  // 与原消息列的水平位置对齐（viewport 有 padding 与滚动条 gutter）
  const [inset, setInset] = useState<{ left: number; right: number } | null>(null);
  // 与 UserMessage 同一数据源：原消息处于编辑态时不显示浮层
  const editing = useStore((s) => messageId !== undefined && s.editingMessageId === messageId);

  // 显隐交给 IntersectionObserver（合成阶段异步计算，滚动时无 JS 开销）；
  // 水平对齐只随尺寸变化，由 ResizeObserver 更新。
  useEffect(() => {
    const container = containerRef.current;
    const viewport = container?.querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]');
    const item = messageId
      ? viewport?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)
      : null;
    if (!container || !viewport || !item || !messageId) return;

    const io = new IntersectionObserver(
      (entries) => {
        // 同一帧内可能批量投递多条（按时间先后），以最新一条为准
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const rootTop = entry.rootBounds?.top ?? viewport.getBoundingClientRect().top;
        const past = !entry.isIntersecting && entry.boundingClientRect.bottom <= rootTop;
        setPastId((prev) => (past ? messageId : prev === messageId ? null : prev));
      },
      // 顶部外扩，原件底部越过 viewport 顶部 REVEAL_OFFSET_PX 后才判定离开
      { root: viewport, rootMargin: `${REVEAL_OFFSET_PX}px 0px 0px 0px` },
    );
    io.observe(item);

    // 浮层与 viewport 同处 MessageScroller（relative）内，以其为包含块计算水平偏移
    const containingBlock = viewport.parentElement ?? container;
    const measure = () => {
      const c = containingBlock.getBoundingClientRect();
      const r = item.getBoundingClientRect();
      const left = Math.round(r.left - c.left);
      const right = Math.round(c.right - r.right);
      setInset((prev) => (prev?.left === left && prev.right === right ? prev : { left, right }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    // 滚动条出现/消失时 viewport 外框可能不变，内容区与原件宽度才会变化
    ro.observe(viewport);
    const content = viewport.querySelector('[data-slot="message-scroller-content"]');
    if (content) ro.observe(content);
    ro.observe(item);

    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, [containerRef, messageId]);

  const visible = messageId !== undefined && pastId === messageId && !editing;
  // 淡出期间保持最后一次显示的内容，避免退场动画中闪现下一轮消息
  const [shown, setShown] = useState(message);
  if (visible && shown !== message) setShown(message);
  const display = visible ? message : shown;

  const jump = useCallback(() => {
    if (messageId) onSelect(messageId);
  }, [messageId, onSelect]);

  // 仅展示文本：附件在原消息中查看，纯附件消息不吸顶
  if (!display?.content?.trim()) return null;

  return (
    <div
      data-slot="sticky-user-message"
      data-visible={visible ? 'true' : 'false'}
      inert={!visible}
      style={inset ? { paddingLeft: inset.left, paddingRight: inset.right } : undefined}
      className={cn(
        'absolute inset-x-0 top-0 z-10 bg-background pt-2 pb-1 transition-[opacity,translate] duration-150',
        'after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-linear-to-b after:from-background after:to-transparent',
        visible ? 'translate-y-0 opacity-100' : 'pointer-events-none -translate-y-2 opacity-0',
      )}
    >
      <Message align="end" className="flex-col text-base data-[align=end]:flex-col">
        <MessageContent className="gap-0">
          <Bubble variant="muted" align="end" className="max-w-[95%]">
            <BubbleContent
              render={<button type="button" />}
              title={t('V2.Stream.JumpToPrompt')}
              onClick={jump}
              className="cursor-pointer rounded-2xl border-border px-3.5 text-base wrap-anywhere"
            >
              <span className="line-clamp-2">
                {display.content}
              </span>
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    </div>
  );
}

export const StickyUserMessage = memo(StickyUserMessageImpl);
