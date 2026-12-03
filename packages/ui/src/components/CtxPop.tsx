/**
 * CtxPop —— 用量按钮触发的上下文窗口纯状态遥测浮层（#ctx-pop）。
 *
 * 对齐 Codex / Cursor 只读仪表盘定位：
 * - 头部：窗口标题 + 醒目总占比百分比 + 已用/窗口总容量 + 当前模型简称
 * - 分段条：[data-slot="ctx-bar"] 仅渲染真实占用分段 + 右侧斜纹压缩预留带，底槽自然代表可用空间（绝不把 Free space 涂成实心灰条）
 * - 明细表：[data-slot="ctx-legend"] 双列等宽对齐本地化分类名、tokens 与百分比
 * - 遥测格：[data-slot="ctx-telemetry"] 2×2 展示缓存命中率、对话轮次/累计费用、自动压缩点、单次输出上限
 * - 底栏：[data-slot="ctx-foot"] 常态轻量提示 `/compact`；仅在 >80% 高水位时提供行内快速压缩链接（移除易误触的大号胶囊按钮）
 */
import type { ComponentProps } from 'react';
import type { ContextDetailUpdate } from '@vcoder/shared';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { useStore } from '../store/useStore';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

interface CtxPopProps {
  detail: ContextDetailUpdate | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  fallbackAnchor?: ComponentProps<typeof PopoverContent>['anchor'];
  finalFocus?: ComponentProps<typeof PopoverContent>['finalFocus'];
  onCompact?: () => void;
  onClear?: () => void;
}

type CategoryRole = 'used' | 'buffer' | 'free';

function classifyCategory(name: string): { role: CategoryRole; color?: string } {
  const n = name.trim().toLowerCase();
  if (n === 'free space') return { role: 'free' };
  if (n === 'autocompact buffer' || n === 'compact buffer') return { role: 'buffer' };
  if (n === 'cache_read' || n.includes('cache')) return { role: 'used', color: 'var(--vc-mode-plan)' };
  if (/(system|tools)/.test(n)) return { role: 'used', color: 'var(--vc-warning)' };
  if (/(input|message|summary)/.test(n)) return { role: 'used', color: 'var(--vc-primary)' };
  if (/(output)/.test(n)) return { role: 'used', color: 'var(--vc-color-violet)' };
  if (/(mcp|file|memory|skill|agent)/.test(n)) return { role: 'used', color: 'var(--vc-success)' };
  return { role: 'used', color: 'var(--vc-primary)' };
}

function localizeCategoryName(
  name: string,
  hasCacheSplit: boolean,
  t: (key: string, ...args: Array<string | number>) => string,
): string {
  switch (name) {
    case 'cache_read': return t('V2.CtxPop.CatCacheRead');
    case 'input': return hasCacheSplit ? t('V2.CtxPop.CatUncachedInput') : t('V2.CtxPop.CatInput');
    case 'output': return t('V2.CtxPop.CatOutput');
    case 'summary': return t('V2.CtxPop.CatSummary');
    case 'System prompt': return t('ContextUsage.CategorySystemPrompt');
    case 'System tools': return t('ContextUsage.CategorySystemTools');
    case 'Custom agents': return t('ContextUsage.CategoryCustomAgents');
    case 'Memory files': return t('ContextUsage.CategoryMemoryFiles');
    case 'Skills': return t('ContextUsage.CategorySkills');
    case 'Messages': return t('ContextUsage.CategoryMessages');
    case 'Autocompact buffer':
    case 'Compact buffer': return t('V2.CtxPop.CatBuffer');
    case 'Free space': return t('V2.CtxPop.CatFree');
    default: return name;
  }
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) {
    const m = Math.round((n / 1_000_000) * 10) / 10;
    return `${m}M`;
  }
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) {
    const k = Math.round((n / 1000) * 10) / 10;
    return `${k}k`;
  }
  return String(n);
}

function fmtPct(pct: number, tokens: number): string {
  if (tokens <= 0) return '0%';
  if (pct > 0 && pct < 0.1) return '<0.1%';
  if (pct === 0) return '<0.1%';
  return `${Math.round(pct * 10) / 10}%`;
}

function shortModel(model: string): string {
  if (!model) return '';
  return model.replace(/-\d{8}$/, '').replace(/\[1m\]$/i, ' · 1M');
}

export function CtxPop({ detail, open, onOpenChange, onOpenChangeComplete, fallbackAnchor, finalFocus, onCompact }: CtxPopProps) {
  const { t } = useI18n();
  const isLoading = useStore((s) => s.isLoading);
  const isCompacting = useStore((s) => s.isCompacting);
  const totalCost = useStore((s) => s.costDetail?.totalCost ?? 0);
  const currency = useStore((s) => s.costDetail?.currency ?? 'USD');
  const userTurnCount = useStore((s) =>
    s.messages.reduce((count, m) => count + (m.role === 'user' ? 1 : 0), 0),
  );

  const compactBusy = isLoading || isCompacting;
  const total = detail?.usedTokens ?? 0;
  const windowSize = detail?.contextWindow || 200_000;
  const ctxPct = Math.min((total / windowSize) * 100, 100);
  const level = ctxPct > 95 ? 'danger' : ctxPct > 80 ? 'warn' : 'normal';
  const headerPctText = total > 0 && ctxPct < 0.1
    ? '<0.1%'
    : ctxPct < 10 && Math.round(ctxPct * 10) % 10 !== 0
      ? `${(Math.round(ctxPct * 10) / 10).toFixed(1)}%`
      : `${Math.round(ctxPct)}%`;

  const handleCompact = () => {
    const state = useStore.getState();
    if (state.isLoading || state.isCompacting) return;
    state.setCompacting(true);
    state.setLoading(true);
    onCompact?.();
    postMessage({ type: 'compactContext' });
  };

  const hasCacheSplit = detail?.categories.some((c) => c.name === 'cache_read') ?? false;
  const enrichedCategories = detail?.categories.map((c) => ({
    ...c,
    ...classifyCategory(c.name),
    label: localizeCategoryName(c.name, hasCacheSplit, t),
  })) ?? [];
  const usedSegments = enrichedCategories.filter((c) => c.role === 'used' && c.tokens > 0);
  const bufferSegment = enrichedCategories.find((c) => c.role === 'buffer' && c.tokens > 0);

  // 计算缓存命中率：优先使用服务端显式上报的 cacheReadTokens 或分类中的 cache_read
  const cacheReadTokens = detail?.cacheReadTokens
    ?? detail?.categories.find((c) => c.name === 'cache_read')?.tokens;
  const outputTokens = detail?.categories.find((c) => c.name === 'output')?.tokens ?? 0;
  const promptTokens = Math.max(0, total - outputTokens);
  const cacheHitRate = cacheReadTokens !== undefined && promptTokens > 0
    ? `${Math.min(100, Math.round((cacheReadTokens / promptTokens) * 1000) / 10)}%`
    : '—';

  const autoCompactTokens = detail?.autoCompactThreshold
    ?? (bufferSegment ? Math.max(0, windowSize - bufferSegment.tokens) : undefined);

  const costSymbol = currency === 'CNY' || currency === 'RMB' ? '¥' : '$';
  const costOrTurns = totalCost > 0
    ? {
        key: t('V2.CtxPop.StatCost'),
        val: `${costSymbol}${totalCost < 0.01 ? totalCost.toFixed(4) : totalCost.toFixed(2)}`,
      }
    : {
        key: t('V2.CtxPop.StatTurns'),
        val: t('V2.CtxPop.StatTurnsVal', userTurnCount),
      };

  return (
    <Popover open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      {detail && <PopoverTrigger
        id="ctx-btn"
        data-level={level}
        className={cn(
          'relative flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border-0 bg-transparent px-2 py-1.5 font-sans text-sm text-secondary-foreground outline-none transition-all duration-150 hover:bg-accent hover:text-foreground data-[popup-open]:bg-accent data-[popup-open]:text-foreground @max-[380px]:gap-[3px] @max-[380px]:px-1.5 @max-[320px]:gap-0 @max-[320px]:px-[5px]',
          level === 'danger'
            ? '[--ctx-color:var(--vc-destructive)]'
            : level === 'warn'
              ? '[--ctx-color:var(--vc-warning)]'
              : '[--ctx-color:var(--vc-primary)]',
        )}
        title={t('Workbench.Context')}
        aria-label={`${t('Workbench.Context')}: ${Math.round(ctxPct)}%`}
        aria-controls="ctx-pop"
        onClick={() => postMessage({ type: 'refreshContext' })}
      >
        <span
          id="ctx-ring"
          data-slot="ctx-ring"
          aria-hidden="true"
          className="size-3.5 shrink-0 rounded-full bg-[conic-gradient(var(--ctx-color,var(--vc-primary))_var(--ctx-pct,42%),var(--vc-accent)_0)] transition-[background] duration-400 [mask:radial-gradient(circle,transparent_4.5px,#000_5px)]"
          style={{ ['--ctx-pct' as string]: `${Math.round(ctxPct)}%` }}
        />
        <span
          id="ctx-label"
          data-slot="ctx-label"
          className={cn(
            'tabular-nums @max-[320px]:hidden',
            level === 'danger' ? 'text-destructive' : level === 'warn' ? 'text-warning' : '',
          )}
        >
          {Math.round(ctxPct)}%
        </span>
      </PopoverTrigger>}
      <PopoverContent
        id="ctx-pop"
        aria-label={t('V2.CtxPop.Title')}
        data-slot="popover-surface"
        className="w-[284px] rounded-2xl border border-border bg-popover px-3.5 py-3 text-popover-foreground shadow-pop backdrop-blur-[28px] backdrop-saturate-140"
        side="top"
        align="end"
        sideOffset={8}
        anchor={detail ? undefined : fallbackAnchor}
        finalFocus={finalFocus}
      >
        {!detail ? (
          <>
            <span data-slot="ctx-title" className="text-[12.5px] font-semibold text-foreground">
              {t('V2.CtxPop.Title')}
            </span>
            <div data-slot="ctx-empty" className="py-1 text-center text-xs text-muted-foreground">
              {t('V2.CtxPop.NoUsage')}
            </div>
          </>
        ) : <>
        <div className="flex items-baseline justify-between gap-2">
          <span data-slot="ctx-title" className="text-[12.5px] font-semibold text-foreground">
            {t('V2.CtxPop.Title')}
          </span>
          <span
            data-slot="ctx-pct"
            data-level={level}
            className={cn(
              'font-mono text-[13px] font-semibold tabular-nums',
              level === 'danger'
                ? 'text-destructive'
                : level === 'warn'
                  ? 'text-warning'
                  : 'text-foreground',
            )}
          >
            {headerPctText}
          </span>
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-xs text-muted-foreground tabular-nums">
          <span id="ctx-total" data-slot="ctx-total">
            {t('V2.CtxPop.TotalTokens', fmtTokens(total), fmtTokens(windowSize))} tokens
          </span>
          {detail.model && (
            <span data-slot="ctx-model" className="max-w-[128px] truncate text-right">
              {shortModel(detail.model)}
            </span>
          )}
        </div>

        <div
          data-slot="ctx-bar"
          className="my-2.5 flex h-[7px] gap-px overflow-hidden rounded-full bg-foreground/[0.08]"
        >
          {usedSegments.map((c, i) => (
            <span
              key={`${c.name}-${i}`}
              data-slot="ctx-bar-segment"
              data-category={c.name}
              className="block h-full min-w-[2px] transition-[width] duration-400 ease-out-vc"
              style={{ width: `${c.percentage}%`, background: c.color }}
            />
          ))}
          {bufferSegment && (
            <>
              <span className="min-w-0 flex-1 bg-transparent" aria-hidden="true" />
              <span
                data-slot="ctx-bar-buffer"
                className="block h-full min-w-[2px] bg-[repeating-linear-gradient(-45deg,color-mix(in_srgb,var(--vc-foreground)_22%,transparent)_0_2px,color-mix(in_srgb,var(--vc-foreground)_6%,transparent)_2px_4px)]"
                style={{ width: `${bufferSegment.percentage}%` }}
              />
            </>
          )}
        </div>

        <div data-slot="ctx-legend" className="flex flex-col gap-[5px] text-xs">
          {enrichedCategories.length === 0 ? (
            <div data-slot="ctx-empty" className="py-1 text-center text-xs text-muted-foreground">
              {t('V2.CtxPop.NoUsage')}
            </div>
          ) : (
            enrichedCategories.map((c, i) => {
              const isMutedRow = c.role === 'free' || c.role === 'buffer';
              return (
                <div
                  key={`${c.name}-${i}`}
                  data-slot="ctx-legend-row"
                  data-role={c.role}
                  className="flex items-center justify-between gap-2 leading-[1.35]"
                >
                  <span
                    className={cn(
                      'inline-flex min-w-0 items-center gap-[7px]',
                      isMutedRow ? 'text-muted-foreground' : 'text-secondary-foreground',
                    )}
                  >
                    <i
                      aria-hidden="true"
                      className={cn(
                        'inline-block size-[7px] shrink-0 rounded-xs',
                        c.role === 'free' && 'border border-foreground/28 bg-transparent',
                        c.role === 'buffer' && 'bg-foreground/26',
                      )}
                      style={c.role === 'used' ? { background: c.color } : undefined}
                    />
                    <span className="truncate">{c.label}</span>
                  </span>
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-baseline gap-1.5 font-mono text-xs tabular-nums',
                      isMutedRow ? 'text-muted-foreground' : 'text-foreground',
                    )}
                  >
                    <span>{fmtTokens(c.tokens)}</span>
                    <span className="min-w-[36px] text-right text-2xs text-muted-foreground">
                      {fmtPct(c.percentage, c.tokens)}
                    </span>
                  </span>
                </div>
              );
            })
          )}
        </div>

        <div
          data-slot="ctx-telemetry"
          className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/80 pt-2.5 text-xs"
        >
          <div className="flex items-baseline justify-between gap-1.5">
            <span className="text-muted-foreground">{t('V2.CtxPop.StatCacheHit')}</span>
            <span
              data-slot="ctx-cache-rate"
              className={cn(
                'font-mono tabular-nums',
                cacheHitRate !== '—' && cacheReadTokens && cacheReadTokens > 0
                  ? 'text-mode-plan'
                  : 'text-secondary-foreground',
              )}
            >
              {cacheHitRate}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-1.5">
            <span className="text-muted-foreground">{costOrTurns.key}</span>
            <span className="font-mono text-secondary-foreground tabular-nums">
              {costOrTurns.val}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-1.5">
            <span className="text-muted-foreground">{t('V2.CtxPop.StatAutoCompact')}</span>
            <span className="font-mono text-secondary-foreground tabular-nums">
              {autoCompactTokens ? fmtTokens(autoCompactTokens) : '—'}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-1.5">
            <span className="text-muted-foreground">{t('V2.CtxPop.StatOutputLimit')}</span>
            <span className="font-mono text-secondary-foreground tabular-nums">
              {detail.lastOutputTokenLimit !== undefined ? fmtTokens(detail.lastOutputTokenLimit) : '—'}
            </span>
          </div>
        </div>

        <div
          data-slot="ctx-foot"
          className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-2xs text-muted-foreground"
        >
          {level === 'normal' && !isCompacting ? (
            <>
              <span>{t('V2.CtxPop.FootAutoHint')}</span>
              <span>
                {t('V2.CtxPop.FootManualHint')}{' '}
                <code className="font-mono text-secondary-foreground">/compact</code>
              </span>
            </>
          ) : (
            <>
              <span className={cn(level === 'danger' ? 'text-destructive' : 'text-warning')}>
                {t('V2.CtxPop.FootNearLimit')}
              </span>
              <button
                type="button"
                data-slot="ctx-compact-link"
                className={cn(
                  'cursor-pointer border-0 bg-transparent p-0 font-sans text-2xs font-medium transition-opacity hover:underline disabled:cursor-not-allowed disabled:opacity-50',
                  level === 'danger' ? 'text-destructive' : 'text-warning',
                )}
                onClick={handleCompact}
                disabled={compactBusy}
                aria-busy={isCompacting}
              >
                {isCompacting ? t('ContextUsage.Compacting') : `${t('V2.CtxPop.CompactNow')} →`}
              </button>
            </>
          )}
        </div>
        </>}
      </PopoverContent>
    </Popover>
  );
}
