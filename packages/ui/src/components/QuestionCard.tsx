/**
 * QuestionCard —— AskUserQuestion 交互卡，对齐 CLI 的
 * AskUserQuestionPermissionRequest：一次只展示一个问题 + 顶部标签导航 + 末尾
 * 提交复核页，而不是把所有问题堆在一张长卡里。
 *
 * 结构（对齐 cli QuestionNavigationBar / QuestionView / SubmitQuestionsView）：
 *   ← [☑ 任务类型][☐ 技术栈][✓ 提交] →
 *   问题文本
 *   1. 选项…  n+1. 其他（展开自定义输入）
 *   提示行：数字键选择 · Tab/←→ 切换 · Esc 跳过
 * 单问题且单选时隐藏提交页与箭头，选中即提交（CLI 的 hideSubmitTab 行为）。
 *
 * 答案以 { 问题: 答案 } JSON 经 store.answerQuestion 回传；跳过回传空串。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PendingApproval } from '../types';
import { useStore } from '../store/useStore';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { normalizeQuestionSource, type NormalizedQuestion } from '../utils/questionUtils';
import {
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleDot,
  MessageSquareText,
  Square,
  SquareCheck,
  TriangleAlert,
} from 'lucide-react';

const OTHER = '__other__';

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  const tag = el?.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || el?.isContentEditable === true;
}

const QUESTION_OPT_BASE =
  'group/qopt flex cursor-pointer items-start gap-[7px] rounded-xl border-0 px-1.5 py-[3px] text-left font-sans text-sm leading-normal transition-colors hover:bg-accent hover:text-primary disabled:cursor-not-allowed disabled:opacity-45 animate-rise-in';

export function QuestionCard({ approval }: { approval: PendingApproval }) {
  const { t } = useI18n();
  const answerQuestion = useStore((s) => s.answerQuestion);
  const questions = useMemo(() => normalizeQuestionSource(approval), [approval]);

  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [customText, setCustomText] = useState<Record<number, string>>({});
  const [customOpen, setCustomOpen] = useState<Record<number, boolean>>({});
  const customRef = useRef<HTMLTextAreaElement | null>(null);

  // 单问题 + 单选：无需复核页，选中即提交（cli hideSubmitTab）。
  const hideSubmitTab = questions.length === 1 && !questions[0]?.multiSelect;
  const maxIndex = hideSubmitTab ? Math.max(questions.length - 1, 0) : questions.length;
  const inSubmitView = !hideSubmitTab && index === questions.length;
  const current: NormalizedQuestion | undefined = inSubmitView ? undefined : questions[index];

  const valueFor = useCallback((i: number): string => {
    const question = questions[i];
    if (!question) return '';
    const custom = (customText[i] ?? '').trim();
    if (question.options.length === 0) return custom;
    const labels = (picked[i] ?? []).filter((value) => value !== OTHER);
    const parts = custom ? [...labels, custom] : labels;
    return parts.join(', ');
  }, [customText, picked, questions]);

  const answers = useMemo(() => {
    const result: Record<string, string> = {};
    for (const [i, question] of questions.entries()) {
      const value = valueFor(i);
      if (value) result[question.question] = value;
    }
    return result;
  }, [questions, valueFor]);

  const allAnswered = questions.length > 0 && questions.every((_, i) => valueFor(i).length > 0);

  const submit = useCallback((override?: Record<string, string>) => {
    const payload = override ?? answers;
    if (Object.keys(payload).length === 0) return;
    answerQuestion(approval.toolCallId, JSON.stringify(payload), approval.sessionId);
  }, [answerQuestion, answers, approval.toolCallId, approval.sessionId]);

  const skip = useCallback(() => {
    answerQuestion(approval.toolCallId, '', approval.sessionId);
  }, [answerQuestion, approval.toolCallId, approval.sessionId]);

  const advance = useCallback(() => {
    setIndex((prev) => Math.min(prev + 1, maxIndex));
  }, [maxIndex]);

  /** 单问题单选：确认即提交；否则前进到下一题 / 复核页。 */
  const commit = useCallback((i: number, value: string) => {
    if (hideSubmitTab) {
      const question = questions[i];
      if (question) submit({ ...answers, [question.question]: value });
      return;
    }
    advance();
  }, [advance, answers, hideSubmitTab, questions, submit]);

  const selectOption = useCallback((optionIndex: number) => {
    if (!current) return;
    const isOther = optionIndex === current.options.length;
    if (isOther) {
      setCustomOpen((prev) => ({ ...prev, [index]: true }));
      // 展开后聚焦，用户可以直接打字。
      setTimeout(() => customRef.current?.focus(), 0);
      return;
    }
    const option = current.options[optionIndex];
    if (!option) return;

    if (current.multiSelect) {
      setPicked((prev) => {
        const list = prev[index] ?? [];
        return {
          ...prev,
          [index]: list.includes(option.value)
            ? list.filter((value) => value !== option.value)
            : [...list, option.value],
        };
      });
      return;
    }
    setPicked((prev) => ({ ...prev, [index]: [option.value] }));
    const custom = (customText[index] ?? '').trim();
    commit(index, custom ? `${option.value}, ${custom}` : option.value);
  }, [commit, current, customText, index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const typing = isTypingTarget(e.target);

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        // 自定义输入展开时，Esc 先收起输入，再按一次才跳过整个提问。
        if (typing && customOpen[index]) {
          setCustomOpen((prev) => ({ ...prev, [index]: false }));
          return;
        }
        skip();
        return;
      }

      if (typing) return;

      if (e.key === 'Enter') {
        e.preventDefault();
        if (inSubmitView) {
          if (allAnswered) submit();
          return;
        }
        if (valueFor(index)) commit(index, valueFor(index));
        return;
      }
      if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
        if (questions.length === 1 && hideSubmitTab) return;
        e.preventDefault();
        setIndex((prev) => Math.min(prev + 1, maxIndex));
        return;
      }
      if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) {
        if (questions.length === 1 && hideSubmitTab) return;
        e.preventDefault();
        setIndex((prev) => Math.max(prev - 1, 0));
        return;
      }
      if (!current) return;
      const n = parseInt(e.key, 10);
      // n === options.length + 1 是「其他」（自定义输入）。
      if (n >= 1 && n <= current.options.length + 1) {
        e.preventDefault();
        selectOption(n - 1);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [allAnswered, commit, current, customOpen, hideSubmitTab, inSubmitView, index, maxIndex, questions.length, selectOption, skip, submit, valueFor]);

  if (questions.length === 0) return null;

  const hint = hideSubmitTab
    ? t('V2.PermCard.QuestionHintSingle')
    : t('V2.PermCard.QuestionHintMulti');

  return (
    <div
      data-slot="question-card"
      className="mx-3 mb-3 overflow-hidden rounded-3xl border border-border bg-secondary p-0 shadow-card animate-rise-in data-[flash]:animate-vc-flash motion-reduce:animate-none"
    >
      {/* 头部带：对话气泡图标（询问语义）+ 点阵纹理，与权限卡、composer-workspace 同一语言 */}
      <div
        data-slot="question-head"
        className="flex h-8 items-center gap-2.5 px-4 text-xs font-medium text-muted-foreground dot-grid"
      >
        <span data-slot="question-icon" className="flex shrink-0 text-primary [&_svg]:size-3.5">
          <MessageSquareText aria-hidden="true" />
        </span>
        {t('Agent.QuestionTitle')}
      </div>

      {/* 内容区：与权限卡一致，直接置于卡片底色上，不再包内嵌白框 */}
      <div
        data-slot="question-shell"
        className="px-3 pt-1 pb-2"
      >
        {/* 标签导航（对齐 cli QuestionNavigationBar）：单题单选时只留标签，不显示箭头与提交页。 */}
        <div
          data-slot="question-nav"
          className="-mx-3 mb-3 flex items-center gap-0.5 overflow-x-auto border-b border-border px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="tablist"
        >
          {!hideSubmitTab && (
            <button
              type="button"
              data-slot="question-nav-arrow"
              className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0.5 text-muted-foreground disabled:cursor-default disabled:opacity-30 [&_svg]:size-3.5"
              disabled={index === 0}
              aria-label={t('Common.Previous')}
              onClick={() => setIndex((prev) => Math.max(prev - 1, 0))}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
          )}
          {questions.map((question, i) => {
            const isActive = i === index;
            const isAnswered = Boolean(valueFor(i));
            return (
              <button
                key={`${question.question}-${i}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-slot="question-tab"
                data-active={isActive ? 'true' : undefined}
                data-answered={isAnswered ? 'true' : undefined}
                className={cn(
                  'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border-0 px-[7px] py-[3px] font-sans text-sm whitespace-nowrap transition-colors animate-rise-in',
                  isActive
                    ? 'bg-primary font-medium text-primary-foreground'
                    : 'bg-transparent text-foreground hover:bg-accent',
                )}
                style={{ ['--row-i' as string]: Math.min(i, 12) }}
                onClick={() => setIndex(i)}
              >
                <span
                  data-slot="question-tab-box"
                  className={cn(
                    'inline-flex items-center text-2xs [&_svg]:size-2.5',
                    isAnswered && !isActive && 'text-primary',
                  )}
                >
                  {isAnswered ? <Check size={10} aria-hidden="true" /> : <Square size={10} aria-hidden="true" />}
                </span>
                <span data-slot="question-tab-label">{question.header || `Q${i + 1}`}</span>
              </button>
            );
          })}
          {!hideSubmitTab && (
            <button
              type="button"
              role="tab"
              aria-selected={inSubmitView}
              data-slot="question-tab"
              data-submit-tab="true"
              data-active={inSubmitView ? 'true' : undefined}
              className={cn(
                'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border-0 px-[7px] py-[3px] font-sans text-sm whitespace-nowrap transition-colors animate-rise-in',
                inSubmitView
                  ? 'bg-primary font-medium text-primary-foreground'
                  : 'bg-transparent text-foreground hover:bg-accent',
              )}
              style={{ ['--row-i' as string]: Math.min(questions.length, 12) }}
              onClick={() => setIndex(questions.length)}
            >
              <span data-slot="question-tab-box" className="inline-flex items-center text-2xs opacity-70 [&_svg]:size-2.5">
                <Check size={10} aria-hidden="true" />
              </span>
              <span data-slot="question-tab-label">{t('V2.PermCard.QuestionSubmitTab')}</span>
            </button>
          )}
          {!hideSubmitTab && (
            <button
              type="button"
              data-slot="question-nav-arrow"
              className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0.5 text-muted-foreground disabled:cursor-default disabled:opacity-30 [&_svg]:size-3.5"
              disabled={index === maxIndex}
              aria-label={t('Common.Next')}
              onClick={() => setIndex((prev) => Math.min(prev + 1, maxIndex))}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        {current && (
          <div data-slot="question-item" className="mb-3">
            {/* 题干为主、题型为辅：题型以弱化小标签附在题干后，不再单独占一行 */}
            <div data-slot="question-item-meta" className="mb-1.5 flex items-start gap-2">
              <div data-slot="question-prompt" className="min-w-0 text-sm font-medium text-foreground">
                {current.question}
              </div>
              <span
                data-slot="question-chip"
                className="shrink-0 rounded-md border border-border px-1.5 text-2xs text-muted-foreground"
              >
                <span data-slot="question-mode">
                  {current.multiSelect ? t('Agent.QuestionMultiSelect') : t('Agent.QuestionSingleSelect')}
                </span>
              </span>
            </div>

            <div
              data-slot="question-opts"
              className="flex flex-col gap-px"
              role={current.multiSelect ? 'group' : 'radiogroup'}
              aria-label={current.question}
            >
              {current.options.map((option, optionIndex) => {
                const isSelected = (picked[index] ?? []).includes(option.value);
                const PtrIcon = current.multiSelect
                  ? isSelected ? SquareCheck : Square
                  : isSelected ? CircleDot : Circle;
                return (
                  <button
                    key={`${option.value}-${optionIndex}`}
                    type="button"
                    data-slot="question-opt"
                    data-selected={isSelected ? 'true' : undefined}
                    className={cn(
                      QUESTION_OPT_BASE,
                      isSelected ? 'bg-accent text-primary' : 'bg-transparent text-secondary-foreground',
                    )}
                    role={current.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={isSelected}
                    style={{ ['--row-i' as string]: Math.min(optionIndex, 12) }}
                    onClick={() => selectOption(optionIndex)}
                  >
                    <span
                      data-slot="question-opt-ptr"
                      className={cn(
                        'mt-0.5 inline-flex shrink-0 items-center [&_svg]:size-3 group-hover/qopt:text-primary',
                        isSelected ? 'text-primary' : 'text-muted-foreground',
                      )}
                    >
                      <PtrIcon size={12} aria-hidden="true" />
                    </span>
                    <span
                      data-slot="question-opt-idx"
                      className={cn(
                        'shrink-0 font-mono text-xs group-hover/qopt:text-primary',
                        isSelected ? 'text-primary' : 'text-muted-foreground',
                      )}
                    >
                      {optionIndex + 1}.
                    </span>
                    <span data-slot="question-opt-copy" className="flex flex-col gap-px">
                      <span data-slot="question-opt-label" className="font-medium">{option.label}</span>
                      {option.description && (
                        <span data-slot="question-opt-desc" className="text-xs leading-normal text-muted-foreground">
                          {option.description}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
              {(() => {
                const otherSelected = Boolean(customOpen[index]);
                const OtherIcon = current.multiSelect
                  ? otherSelected ? SquareCheck : Square
                  : otherSelected ? CircleDot : Circle;
                return (
                  <button
                    type="button"
                    data-slot="question-opt"
                    data-other="true"
                    data-selected={otherSelected ? 'true' : undefined}
                    className={cn(
                      QUESTION_OPT_BASE,
                      otherSelected ? 'bg-accent text-primary' : 'bg-transparent text-secondary-foreground',
                    )}
                    style={{ ['--row-i' as string]: Math.min(current.options.length, 12) }}
                    onClick={() => selectOption(current.options.length)}
                  >
                    <span
                      data-slot="question-opt-ptr"
                      className={cn(
                        'mt-0.5 inline-flex shrink-0 items-center [&_svg]:size-3 group-hover/qopt:text-primary',
                        otherSelected ? 'text-primary' : 'text-muted-foreground',
                      )}
                    >
                      <OtherIcon size={12} aria-hidden="true" />
                    </span>
                    <span
                      data-slot="question-opt-idx"
                      className={cn(
                        'shrink-0 font-mono text-xs group-hover/qopt:text-primary',
                        otherSelected ? 'text-primary' : 'text-muted-foreground',
                      )}
                    >
                      {current.options.length + 1}.
                    </span>
                    <span data-slot="question-opt-copy" className="flex flex-col gap-px">
                      <span data-slot="question-opt-label" className="font-medium text-muted-foreground">
                        {t('Agent.QuestionOther')}
                      </span>
                    </span>
                  </button>
                );
              })()}
            </div>

            {(customOpen[index] || current.options.length === 0) && (
              <textarea
                ref={customRef}
                data-slot="question-textarea"
                className="mt-1 box-border w-full resize-y rounded-xl border border-border bg-background px-2 py-1.5 font-sans text-sm leading-[1.6] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                rows={current.options.length === 0 ? 3 : 2}
                placeholder={t('Agent.QuestionPlaceholder')}
                value={customText[index] ?? ''}
                onChange={(e) => setCustomText((prev) => ({ ...prev, [index]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    const value = valueFor(index);
                    if (value) commit(index, value);
                  }
                }}
              />
            )}
          </div>
        )}

        {inSubmitView && (
          <div data-slot="question-review" className="mb-3">
            {!allAnswered && (
              <div
                data-slot="question-review-warn"
                className="mb-2 flex items-center gap-[5px] text-xs text-warning [&_svg]:size-3.5"
              >
                <TriangleAlert size={14} aria-hidden="true" /> {t('V2.PermCard.QuestionUnanswered')}
              </div>
            )}
            <ul data-slot="question-review-list" className="m-0 mb-3 list-none p-0">
              {questions.map((question, i) => {
                const ans = valueFor(i);
                return (
                  <li key={`${question.question}-${i}`} className="mb-2 flex flex-col gap-px">
                    <span data-slot="question-review-q" className="text-sm text-secondary-foreground">
                      {question.question}
                    </span>
                    <span
                      data-slot="question-review-a"
                      data-empty={ans ? undefined : 'true'}
                      className={cn('text-sm', ans ? 'text-primary' : 'text-muted-foreground')}
                    >
                      {ans || t('V2.PermCard.QuestionNoAnswer')}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div data-slot="question-prompt" className="mb-1 text-sm text-foreground">
              {t('V2.PermCard.QuestionReviewTitle')}
            </div>
            <div data-slot="question-opts" className="flex flex-col gap-px">
              <button
                type="button"
                data-slot="question-opt"
                data-act="submit"
                className={cn(QUESTION_OPT_BASE, 'bg-transparent text-secondary-foreground')}
                disabled={!allAnswered}
                style={{ ['--row-i' as string]: 0 }}
                onClick={() => submit()}
              >
                <span data-slot="question-opt-ptr" className="mt-0.5 inline-flex shrink-0 items-center text-muted-foreground group-hover/qopt:text-primary [&_svg]:size-3">
                  <ChevronRight size={12} aria-hidden="true" />
                </span>
                <span data-slot="question-opt-idx" className="shrink-0 font-mono text-xs text-muted-foreground group-hover/qopt:text-primary">
                  1.
                </span>
                <span data-slot="question-opt-label" className="font-medium">
                  {t('V2.PermCard.QuestionSubmitAnswers')}
                </span>
              </button>
              <button
                type="button"
                data-slot="question-opt"
                data-act="skip"
                className={cn(QUESTION_OPT_BASE, 'bg-transparent text-secondary-foreground')}
                style={{ ['--row-i' as string]: 1 }}
                onClick={skip}
              >
                <span data-slot="question-opt-ptr" className="mt-0.5 inline-flex shrink-0 items-center text-muted-foreground group-hover/qopt:text-primary [&_svg]:size-3">
                  <ChevronRight size={12} aria-hidden="true" />
                </span>
                <span data-slot="question-opt-idx" className="shrink-0 font-mono text-xs text-muted-foreground group-hover/qopt:text-primary">
                  2.
                </span>
                <span data-slot="question-opt-label" className="font-medium">
                  {t('Agent.Cancel')}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* 底部动作行：提示居左、按钮居右（对齐 composer-foot 的左右分布） */}
        <div data-slot="question-foot" className="mt-2 flex items-center gap-2">
          <span data-slot="question-note" className="m-0 min-w-0 flex-1 text-2xs leading-snug text-pretty text-muted-foreground">
            {hint}
          </span>
          {!inSubmitView && (
            <div data-slot="question-actions" className="flex shrink-0 items-center justify-end gap-1">
              <button
                type="button"
                data-slot="question-skip-btn"
                data-variant="ghost"
                className="inline-flex cursor-pointer items-center gap-[5px] rounded-xl border border-border bg-muted px-3 py-1.5 font-sans text-sm font-medium text-foreground transition-all duration-150 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
                onClick={skip}
              >
                {t('Agent.QuestionSkip')}
              </button>
              <button
                type="button"
                data-slot="question-submit-btn"
                data-variant="primary"
                className="inline-flex cursor-pointer items-center gap-[5px] rounded-xl border border-transparent bg-primary px-3 py-1.5 font-sans text-sm font-medium text-primary-foreground transition-all duration-150 hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45 [&_svg]:size-3"
                disabled={!valueFor(index)}
                onClick={() => commit(index, valueFor(index))}
              >
                <ArrowUp size={12} aria-hidden="true" />
                <span>{hideSubmitTab ? t('Agent.QuestionSubmit') : t('Common.Next')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
