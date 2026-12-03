/**
 * CompactSuggestion —— 上下文 >95% 时的压缩建议条（composer 上方）。
 *
 * 复用 V1 CompactSuggestion 的 dismiss-per-session 逻辑（ref 记录已建议过的
 * 会话，切换会话后重置）；Yes 走 postMessage send /compact，✕ 本会话不再出现。
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';

export function CompactSuggestion() {
  const { t } = useI18n();
  const contextDetail = useStore((s) => s.contextDetail);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const isLoading = useStore((s) => s.isLoading);
  const isCompacting = useStore((s) => s.isCompacting);
  const [dismissed, setDismissed] = useState(false);
  const suggestedSessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (currentSessionId !== suggestedSessionRef.current) {
      setDismissed(false);
    }
  }, [currentSessionId]);

  const ctxPct = contextDetail
    ? Math.min((contextDetail.usedTokens / (contextDetail.contextWindow || 200_000)) * 100, 100)
    : 0;

  if (ctxPct <= 95 || dismissed) return null;
  if (suggestedSessionRef.current === currentSessionId) return null;

  const handleCompact = () => {
    const state = useStore.getState();
    if (state.isLoading || state.isCompacting) return;
    state.setCompacting(true);
    state.setLoading(true);
    postMessage({ type: 'send', content: '/compact' });
  };

  const handleDismiss = () => {
    suggestedSessionRef.current = currentSessionId;
    setDismissed(true);
  };

  return (
    <div
      data-slot="compact-suggestion"
      className="mx-3 mb-1 flex shrink-0 items-center gap-2 rounded-3xl border border-border bg-[color-mix(in_srgb,var(--vc-warning)_12%,var(--vc-secondary))] px-2.5 py-1.5 text-xs text-foreground shadow-card"
    >
      <span data-slot="compact-suggestion-icon" className="text-warning">⚠</span>
      <span data-slot="compact-suggestion-text" className="flex-1">
        {t('CompactSuggestion.Message', { percent: String(Math.round(ctxPct)) })}
      </span>
      <button
        type="button"
        data-slot="compact-suggestion-action"
        className="cursor-pointer rounded-xl border-0 bg-warning px-2.5 py-0.5 text-xs font-semibold text-background disabled:cursor-not-allowed disabled:opacity-50"
        onClick={handleCompact}
        disabled={isLoading || isCompacting}
        aria-busy={isCompacting}
      >
        {isCompacting ? t('ContextUsage.Compacting') : t('ContextUsage.CompactContext')}
      </button>
      <button
        type="button"
        data-slot="compact-suggestion-dismiss"
        className="cursor-pointer border-0 bg-transparent p-0.5 text-xs text-muted-foreground hover:text-foreground"
        onClick={handleDismiss}
        aria-label={t('Common.Close')}
      >
        ✕
      </button>
    </div>
  );
}
