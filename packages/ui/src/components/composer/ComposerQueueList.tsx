/**
 * ComposerQueueList —— 内嵌在 Composer 外壳内部上方的待发消息队列槽。
 *
 * 设计要点：
 * 1. 常驻于 Composer 壳层内部（工作区状态行下方、输入框上方），0 外部悬浮堆叠条，不随对话流滚走；
 * 2. 按数量分级渐进折叠：
 *    - 1–2 条：直接展示紧凑单行列表，零额外表头负担；
 *    - ≥ 3 条：默认收起为 32px 单行摘要条（显示队列计数 + 队首预览 + 剩余条数 + 清空），
 *      点击展开限高滚动列表（max-h-[148px]，约 4.5 行），避免在侧边栏挤压上方对话区；
 * 3. 全部操作按钮均采用精致 SVG 线性图标（followUp / editSquare / arrowUp / arrowDown / close / check / trash），
 *    完整打通服务端队列的编辑（queueUpdate）、调序（queueReorder）、移除（queueRemove）与清空（queueClear）。
 */
import { useEffect, useRef, useState } from 'react';
import type { QueueItemView } from '@vcoder/shared';
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { shallow } from '../../store/createStore';
import { useStore } from '../../store/useStore';
import { stripEditorContext } from '../../utils/sanitizeTitle';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  CornerDownLeft,
  CornerDownRight,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';

const COLLAPSE_THRESHOLD = 3;

function displayTextOf(raw: string): string {
  const stripped = stripEditorContext(raw);
  return stripped || raw;
}

const ACTION_BTN_CLS =
  'inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-muted-foreground outline-none transition-colors duration-120 hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground';

export function ComposerQueueList() {
  const { t } = useI18n();
  const {
    queuedMessages,
    isLoading,
    removeQueuedMessage,
    steerQueuedMessage,
    updateQueuedMessage,
    moveQueuedMessage,
    clearQueue,
  } = useStore(
    (s) => ({
      queuedMessages: s.queuedMessages,
      isLoading: s.isLoading,
      removeQueuedMessage: s.removeQueuedMessage,
      steerQueuedMessage: s.steerQueuedMessage,
      updateQueuedMessage: s.updateQueuedMessage,
      moveQueuedMessage: s.moveQueuedMessage,
      clearQueue: s.clearQueue,
    }),
    shallow,
  );

  const [expanded, setExpanded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  // 当队列缩减回 ≤ 2 条时重置展开开关，下次再次涨到 ≥ 3 条时默认回到紧凑收起态
  useEffect(() => {
    if (queuedMessages.length < COLLAPSE_THRESHOLD) {
      setExpanded(false);
    }
  }, [queuedMessages.length]);

  // 若正在编辑的行已被服务端消费或移除，自动退出编辑态
  useEffect(() => {
    if (editingId && !queuedMessages.some((m) => m.id === editingId)) {
      setEditingId(null);
      setEditDraft('');
    }
  }, [editingId, queuedMessages]);

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      const len = editInputRef.current.value.length;
      editInputRef.current.setSelectionRange(len, len);
    }
  }, [editingId]);

  if (queuedMessages.length === 0) return null;

  const isCollapsible = queuedMessages.length >= COLLAPSE_THRESHOLD;
  const showFullList = !isCollapsible || expanded || editingId !== null;
  const editableCount = queuedMessages.filter((m) => m.editable).length;

  const startEdit = (item: QueueItemView) => {
    if (!item.editable) return;
    setEditingId(item.id);
    setEditDraft(displayTextOf(item.text));
  };

  const commitEdit = (id: string) => {
    const next = editDraft.trim();
    const orig = queuedMessages.find((m) => m.id === id);
    if (next && orig && next !== displayTextOf(orig.text)) {
      updateQueuedMessage(id, next);
    }
    setEditingId(null);
    setEditDraft('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft('');
  };

  const moveUp = (index: number) => {
    if (index <= 0) return;
    const item = queuedMessages[index];
    const prev = queuedMessages[index - 1];
    if (item && prev) moveQueuedMessage(item.id, prev.id);
  };

  const moveDown = (index: number) => {
    if (index < 0 || index >= queuedMessages.length - 1) return;
    const item = queuedMessages[index];
    const afterNext = queuedMessages[index + 2];
    if (item) moveQueuedMessage(item.id, afterNext?.id);
  };

  const headItem = queuedMessages[0]!;
  const headText = displayTextOf(headItem.text).replace(/\s+/g, ' ').trim();

  return (
    <div
      data-slot="composer-queue"
      role="region"
      aria-label={t('Queue.RegionLabel')}
      className="mx-1.5 mb-1.5 overflow-hidden rounded-[14px] border border-border bg-background/55 animate-rise-in"
    >
      {isCollapsible && (
        <div
          data-slot="composer-queue-header"
          className={cn(
            'flex h-8 items-center gap-2 px-2.5 text-xs select-none',
            showFullList && 'border-b border-border/75',
          )}
        >
          <button
            type="button"
            data-slot="composer-queue-toggle"
            aria-expanded={showFullList}
            aria-label={showFullList ? t('Queue.Collapse') : t('Queue.Expand')}
            onClick={() => setExpanded((prev) => !prev)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left font-sans text-xs text-secondary-foreground outline-none hover:text-foreground"
          >
            <span
              className={cn(
                'inline-flex shrink-0 text-muted-foreground transition-transform duration-150',
                showFullList && 'rotate-90',
              )}
            >
              <ChevronRight size={12} aria-hidden="true" />
            </span>
            <span className="shrink-0 font-medium text-secondary-foreground">
              {t('Queue.RegionLabel')}
            </span>
            <span
              data-slot="composer-queue-count"
              className="inline-flex h-[16px] min-w-[16px] shrink-0 items-center justify-center rounded-full bg-primary/16 px-1 font-mono text-2xs font-semibold text-primary tabular-nums"
            >
              {queuedMessages.length}
            </span>
            {!showFullList && (
              <span
                data-slot="composer-queue-preview"
                className="ml-0.5 min-w-0 flex-1 truncate text-muted-foreground"
                title={headText}
              >
                {headText}
              </span>
            )}
          </button>

          {!showFullList && queuedMessages.length > 1 && (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {t('Queue.MoreCount', { count: queuedMessages.length - 1 })}
            </span>
          )}

          {editableCount > 1 && (
            <button
              type="button"
              data-slot="composer-queue-clear"
              onClick={clearQueue}
              title={t('Queue.ClearAll')}
              aria-label={t('Queue.ClearAll')}
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-transparent px-1.5 font-sans text-2xs text-muted-foreground outline-none transition-colors duration-120 hover:bg-destructive/12 hover:text-destructive"
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>{t('V2.CtxPop.Clear')}</span>
            </button>
          )}
        </div>
      )}

      {showFullList && (
        <div
          data-slot="composer-queue-list"
          className="flex max-h-[148px] flex-col divide-y divide-border/50 overflow-y-auto"
        >
          {queuedMessages.map((item, idx) => {
            const isEditing = editingId === item.id;
            const cleanText = displayTextOf(item.text);
            const singleLineText = cleanText.replace(/\s+/g, ' ').trim();
            return (
              <div
                key={item.id}
                data-slot="queued-message"
                data-queue-id={item.id}
                className="group/qrow flex min-h-8 items-center gap-2 px-2.5 py-1 text-sm text-foreground transition-colors duration-120 hover:bg-accent/55"
                onDoubleClick={() => startEdit(item)}
              >
                <span className="inline-flex shrink-0 text-muted-foreground">
                  <CornerDownRight size={14} aria-hidden="true" />
                </span>

                {isEditing ? (
                  <input
                    ref={editInputRef}
                    type="text"
                    data-slot="queued-message-input"
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        commitEdit(item.id);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelEdit();
                      }
                    }}
                    className="h-6 min-w-0 flex-1 rounded-md border border-primary/70 bg-background px-2 font-sans text-sm text-foreground outline-none"
                  />
                ) : (
                  <span
                    data-slot="queued-message-text"
                    className="min-w-0 flex-1 truncate text-foreground"
                    title={cleanText}
                  >
                    {singleLineText}
                  </span>
                )}

                {!isEditing &&
                  item.editable &&
                  isLoading &&
                  !singleLineText.startsWith('/') &&
                  item.priority !== 'now' && (
                    <button
                      type="button"
                      data-slot="queued-message-steer"
                      onClick={() => steerQueuedMessage(item.id)}
                      title={t('Queue.SteerHint')}
                      aria-label={`${t('Queue.Steer')}: ${singleLineText}`}
                      className="inline-flex h-[21px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border border-border bg-secondary px-[7px] font-sans text-2xs font-medium text-secondary-foreground outline-none transition-colors duration-120 hover:bg-muted hover:text-foreground focus-visible:text-foreground"
                    >
                      <CornerDownLeft size={11} aria-hidden="true" />
                      <span>{t('Queue.Steer')}</span>
                    </button>
                  )}

                {item.editable && (
                  <span
                    data-slot="queued-message-actions"
                    className={cn(
                      'inline-flex shrink-0 items-center gap-0.5 transition-opacity duration-120',
                      !isEditing && 'opacity-70 group-hover/qrow:opacity-100',
                    )}
                  >
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          data-slot="queued-message-save"
                          className={cn(ACTION_BTN_CLS, 'text-mode-plan hover:text-mode-plan')}
                          onClick={() => commitEdit(item.id)}
                          title={t('Queue.EditSave')}
                          aria-label={t('Queue.EditSave')}
                        >
                          <Check size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-slot="queued-message-cancel"
                          className={ACTION_BTN_CLS}
                          onClick={cancelEdit}
                          title={t('Queue.EditCancel')}
                          aria-label={t('Queue.EditCancel')}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          data-slot="queued-message-edit"
                          className={ACTION_BTN_CLS}
                          onClick={() => startEdit(item)}
                          title={t('Queue.Edit')}
                          aria-label={t('Queue.Edit')}
                        >
                          <SquarePen size={13} aria-hidden="true" />
                        </button>
                        {queuedMessages.length > 1 && idx > 0 && (
                          <button
                            type="button"
                            data-slot="queued-message-up"
                            className={ACTION_BTN_CLS}
                            onClick={() => moveUp(idx)}
                            title={t('Queue.MoveUp')}
                            aria-label={t('Queue.MoveUp')}
                          >
                            <ArrowUp size={13} aria-hidden="true" />
                          </button>
                        )}
                        {queuedMessages.length > 1 && idx < queuedMessages.length - 1 && (
                          <button
                            type="button"
                            data-slot="queued-message-down"
                            className={ACTION_BTN_CLS}
                            onClick={() => moveDown(idx)}
                            title={t('Queue.MoveDown')}
                            aria-label={t('Queue.MoveDown')}
                          >
                            <ArrowDown size={13} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          data-slot="queued-message-remove"
                          className={cn(ACTION_BTN_CLS, 'hover:bg-destructive/12 hover:text-destructive')}
                          onClick={() => removeQueuedMessage(item.id)}
                          title={t('Queue.Remove')}
                          aria-label={t('Queue.Remove')}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
