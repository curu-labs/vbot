/**
 * 工作状态行（背鳍 + Working… + esc 提示 + 计时 + 输入 token 数，#working）。
 *
 * 背鳍与消息流的 ThinkingIndicator 接力，同一时刻只有一处在游：
 * - 消息流有在游的背鳍（回复尚未出字）→ 这里静止；
 * - 正在输出正文 → 静止（正文增长本身就是进度）；
 * - 其余时段（调用工具、思考、等下一段回复）→ 这里游，填补消息流没有动效的空档。
 */
import { useEffect, useState } from 'react';
import { useStore } from '../store/useStore';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { FinGlyph, useFinLeadVisible } from './thinking-indicator';
import { TodoWidget, hasActiveTodos } from './TodoWidget';
import { formatTokens } from '../utils/tokenFormat';
import type { ChatMessage } from '../types';

/** 末条未完成的助手消息正在输出正文（末块是非空 text）。 */
function isStreamingText(messages: ChatMessage[]): boolean {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant' || last.isComplete) return false;
  const blocks = last.contentBlocks;
  if (blocks?.length) {
    const tail = blocks[blocks.length - 1];
    return tail.type === 'text' && tail.content.length > 0;
  }
  // 无 contentBlocks 的旧消息：有正文且还没有工具调用
  return !!last.content && !(last.toolCalls?.length);
}

/** 本回合 token：取最近一条带 usage 的 assistant 消息（后端 token_usage 回填前为 null） */
function selectTurnUsage(messages: ChatMessage[]): ChatMessage['usage'] | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.usage) return m.usage;
  }
  return null;
}

export function WorkingIndicator({ active, reconnectAttempt }: { active: boolean; reconnectAttempt?: number }) {
  const { t } = useI18n();
  // 只订阅必要的派生值：usage/tasks 对象随更新浅拷贝保留引用、streaming 是布尔，
  // 流式 flush 不改变它们时不重渲染
  const turnUsage = useStore((s) => selectTurnUsage(s.messages));
  const streamingText = useStore((s) => isStreamingText(s.messages));
  const tasks = useStore((s) => s.tasks);
  const leadVisible = useFinLeadVisible();
  // 计时基准必须在 active 由 false→true 时重置：该组件常驻挂载（仅靠 return null
  // 隐藏），若只在 mount 时取一次 Date.now()，显示的是"面板挂载至今"，面板开久了
  // 新起一轮会直接显示几百秒。
  const [start, setStart] = useState(() => Date.now());
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!active) return;
    const startedAt = Date.now();
    setStart(startedAt);
    setNow(startedAt);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  if (!active) return null;
  const s = Math.floor((now - start) / 1000);
  const swimming = !leadVisible && !streamingText;
  const hasTokens = !!turnUsage && (turnUsage.inputTokens > 0 || turnUsage.outputTokens > 0);
  const showActiveTodo = reconnectAttempt == null && hasActiveTodos(tasks);
  return (
    <div
      id="working"
      data-slot="working-indicator"
      className="flex min-w-0 w-full shrink-0 items-center gap-2 text-xs whitespace-nowrap select-none"
    >
      <FinGlyph className="self-center text-muted-foreground" swimming={swimming} />
      {showActiveTodo ? (
        <div className="flex min-w-0 flex-1 items-center overflow-hidden">
          <TodoWidget tasks={tasks} variant="working" />
        </div>
      ) : (
        <span
          id="gerund"
          data-slot="working-label"
          className="font-semibold text-secondary-foreground"
        >
          {reconnectAttempt != null ? t('V2.Working.Reconnecting') : t('V2.Working.Label')}
        </span>
      )}
      <span
        id="work-meta"
        data-slot="working-meta"
        className={cn(
          'text-right text-xs text-muted-foreground tabular-nums',
          showActiveTodo ? 'ml-auto shrink-0' : 'flex-1 truncate',
        )}
      >
        {reconnectAttempt != null
          ? t('V2.Working.Attempt', reconnectAttempt)
          : (
            <>
              <span>{t('V2.Working.Seconds', s)}</span>
              {hasTokens && (
                <>
                  <span data-slot="working-sep" className="mx-1.5 opacity-60" aria-hidden="true">·</span>
                  <span>{t('V2.Working.Tokens', formatTokens(turnUsage.inputTokens), formatTokens(turnUsage.outputTokens))}</span>
                </>
              )}
              <span data-slot="working-sep" className="mx-1.5 opacity-60" aria-hidden="true">·</span>
              <span data-slot="working-esc">
                <kbd className="mr-1 inline-block rounded-sm border border-b-2 border-border px-1 font-inherit leading-[14px] text-secondary-foreground">
                  Esc
                </kbd>
                {t('V2.Working.Interrupt')}
              </span>
            </>
          )}
      </span>
    </div>
  );
}
